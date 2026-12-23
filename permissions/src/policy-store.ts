import { formatPermissionScopeId, type Perm } from '@pluxel/services/permissions'
import type { Sqlite } from '@pluxel/services/sqlite'
import { and, asc, eq, gt, inArray, isNull, lte, or, sql, type SQL } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import type { ActionSlot } from './catalog.ts'
import { MAX_OWNER_ROWS } from './compiler.ts'
import {
	ALL_PERMISSIONS_DEFINITION,
	BASE_ROLE_ID,
	type PermissionOwner,
	type PermissionPolicySubject,
} from './contracts.ts'
import {
	permissionGrants,
	permissionMemberships,
	permissionRoleParents,
	permissionRoles,
	policyState,
	type PermissionsDatabase,
} from './database.ts'
import { compareText, InvalidPolicy } from './input.ts'

type Handle = Sqlite.Handle<typeof PermissionsDatabase>
type Database = Parameters<Parameters<Handle['run']>[0]>[0]
type Statement = BatchItem<'sqlite'>
type WriterState = { readonly revision: number; readonly writerEpoch: number }
type FullState = WriterState & { readonly nextRoleId: number }

const G = permissionGrants
const M = permissionMemberships
const R = permissionRoles
const RP = permissionRoleParents
// Leave headroom for fences, filters, and SQLite's implicit LIMIT binding on D1.
const BINDINGS_PER_CHUNK = 90

export type StoredRole = typeof R.$inferSelect
export type StoredRoleParent = typeof RP.$inferSelect
export type StoredGrant = typeof G.$inferSelect
export type StoredMembership = typeof M.$inferSelect
export type StoredScope = Pick<
	StoredGrant,
	'selectorJson' | 'selectorHash' | 'primaryScopeKey' | 'primaryScopeVal'
>
type GrantKey = Pick<
	StoredGrant,
	'ownerKind' | 'ownerId' | 'definitionKey' | 'pattern' | 'selectorHash'
>
type MembershipKey = Pick<StoredMembership, 'subjectKey' | 'roleId' | 'selectorHash'>

export type StoredChange =
	| {
			readonly kind: 'set-grant'
			readonly index?: number
			readonly row: Omit<StoredGrant, 'grantId'>
	  }
	| {
			readonly kind: 'update-grant'
			readonly index?: number
			readonly grantId: number
			readonly definitionKey?: string
			readonly pattern?: string
			readonly scope?: StoredScope
			readonly effect?: Perm.ActionEffect
			readonly expiresAt?: number | null
			readonly allowInactive?: boolean
	  }
	| { readonly kind: 'revoke-grant'; readonly index?: number; readonly grantId: number }
	| { readonly kind: 'revoke-grant-by-key'; readonly index?: number; readonly row: GrantKey }
	| {
			readonly kind: 'set-membership'
			readonly index?: number
			readonly row: Omit<StoredMembership, 'membershipId'>
	  }
	| {
			readonly kind: 'update-membership'
			readonly index?: number
			readonly membershipId: number
			readonly scope?: StoredScope
			readonly expiresAt?: number | null
	  }
	| { readonly kind: 'revoke-membership'; readonly index?: number; readonly membershipId: number }
	| {
			readonly kind: 'revoke-membership-by-key'
			readonly index?: number
			readonly row: MembershipKey
	  }

export interface StoredBatch {
	readonly roleInserts: readonly StoredRole[]
	readonly roleUpdates: readonly StoredRole[]
	readonly roleDeletes: readonly number[]
	readonly parentDeletes: readonly number[]
	readonly parentInserts: readonly StoredRoleParent[]
	readonly changes: readonly StoredChange[]
	readonly validatePattern?: (definitionKey: string, pattern: string, field: string) => void
}

export type StoredOwner = Pick<StoredGrant, 'ownerKind' | 'ownerId'>
export interface OwnerFacts {
	readonly grants: readonly StoredGrant[]
	readonly memberships: readonly StoredMembership[]
}
type ReadPage<T> = { readonly revision: number; readonly rows: T[] }
interface ReadOptions {
	readonly now: number
	readonly context?: readonly Perm.ScopeResource[]
	readonly action?: Pick<ActionSlot, 'definitionKey' | 'patterns'>
	readonly actions?: readonly Pick<ActionSlot, 'definitionKey' | 'patterns'>[]
	readonly raw?: boolean
}
interface GrantQuery {
	readonly owner?: StoredOwner | undefined
	readonly definitionKey?: string | undefined
	readonly effect?: StoredGrant['effect'] | undefined
	readonly patternPrefix?: string | undefined
	readonly resource?: Perm.ScopeResource | undefined
	readonly after: number
	readonly limit: number
}
interface MembershipQuery {
	readonly subjectKey?: string | undefined
	readonly roleId?: number | undefined
	readonly resource?: Perm.ScopeResource | undefined
	readonly after: number
	readonly limit: number
}

export interface StoredEdit {
	readonly revision: number
	readonly affected: ReadonlySet<OwnerKey>
}

export function storedOwner(owner: PermissionOwner): StoredOwner {
	return {
		ownerKind: owner.kind,
		ownerId: owner.kind === 'role' ? String(owner.roleId) : owner.subjectKey,
	}
}

export type OwnerKey = string | number

export function ownerKey(owner: StoredOwner): OwnerKey {
	return owner.ownerKind === 'role' ? Number(owner.ownerId) : owner.ownerId
}

export function subjectOwner(subjectKey: string): StoredOwner {
	return { ownerKind: 'subject', ownerId: subjectKey }
}

export function roleOwner(roleId: number): StoredOwner {
	return { ownerKind: 'role', ownerId: String(roleId) }
}

export class StorageRevisionConflict extends Error {
	override readonly name = 'StorageRevisionConflict'
	readonly code = 'revision_conflict'
	readonly currentRevision: number

	constructor(currentRevision: number) {
		super('Permissions policy revision changed')
		this.currentRevision = currentRevision
	}
}

export class StorageCommitUnknown extends Error {
	override readonly name = 'StorageCommitUnknown'
	readonly code = 'commit_unknown'

	constructor(cause: unknown) {
		super('Permissions policy commit could not be confirmed', { cause })
	}
}

export class PolicyStore {
	private readonly handle: Handle
	#writerEpoch: number | undefined

	constructor(handle: Handle) {
		this.handle = handle
	}

	/** Startup and recovery both fence any delayed writes from the previous writer. */
	async activate(): Promise<{
		revision: number
		nextRoleId: number
		roles: StoredRole[]
		roleParents: StoredRoleParent[]
	}> {
		this.#writerEpoch = undefined
		return this.handle.run(async (db) => {
			const [state, roles, roleParents] = await db.batch([
				db
					.update(policyState)
					.set({ writerEpoch: sql`${policyState.writerEpoch} + 1` })
					.where(eq(policyState.id, 1))
					.returning(fullStateFields()),
				db.select().from(R).orderBy(asc(R.roleId)),
				db.select().from(RP).orderBy(asc(RP.childRoleId), asc(RP.parentRoleId)),
			])
			const active = readFullState(state)
			if (!roles.some(({ roleId }) => roleId === BASE_ROLE_ID))
				throw new Error('Permissions database is missing its base role')
			this.#writerEpoch = active.writerEpoch
			return { revision: active.revision, nextRoleId: active.nextRoleId, roles, roleParents }
		})
	}

	readOwners(owners: readonly StoredOwner[], options: ReadOptions): Promise<ReadPage<OwnerFacts>> {
		return this.handle.run(async (db) => {
			const statements: Statement[] = []
			const sources = owners.map((owner) => {
				const grants = grantReads(db, owner, options)
				const members =
					owner.ownerKind === 'subject' ? membershipReads(db, owner.ownerId, options) : []
				const start = statements.length + 1
				statements.push(...grants, ...members)
				return {
					start,
					memberships: start + grants.length,
					end: start + grants.length + members.length,
				}
			})
			const result = await db.batch([selectState(db), ...statements])
			return {
				revision: this.readRevision(result[0]),
				rows: sources.map(({ start, memberships, end }) => ({
					grants: result.slice(start, memberships).flat() as StoredGrant[],
					memberships: result.slice(memberships, end).flat() as StoredMembership[],
				})),
			}
		})
	}

	listGrants(input: GrantQuery): Promise<ReadPage<StoredGrant>> {
		return this.handle.run(async (db) => {
			const [state, rows] = await db.batch([selectState(db), grantPage(db, input)])
			return { revision: this.readRevision(state), rows }
		})
	}

	listMemberships(input: MembershipQuery): Promise<ReadPage<StoredMembership>> {
		return this.handle.run(async (db) => {
			const [state, rows] = await db.batch([selectState(db), membershipPage(db, input)])
			return { revision: this.readRevision(state), rows }
		})
	}

	listByScope(
		resource: Perm.ScopeResource,
		after: { kind: 'grant' | 'membership'; id: number },
		limit: number,
	) {
		return this.handle.run(async (db) => {
			const grantQuery = grantPage(db, { resource, after: after.id, limit })
			const memberQuery = membershipPage(db, {
				resource,
				after: after.kind === 'membership' ? after.id : 0,
				limit,
			})
			if (after.kind === 'membership') {
				const [state, memberships] = await db.batch([selectState(db), memberQuery])
				return { revision: this.readRevision(state), grants: [], memberships }
			}
			const [state, grants, memberships] = await db.batch([
				selectState(db),
				grantQuery,
				memberQuery,
			])
			return { revision: this.readRevision(state), grants, memberships }
		})
	}

	readRoleCounts(): Promise<{
		revision: number
		grantCounts: ReadonlyMap<number, number>
		memberCounts: ReadonlyMap<number, number>
	}> {
		return this.handle.run(async (db) => {
			const [state, grantRows, memberRows] = await db.batch([
				selectState(db),
				db
					.select({ ownerId: G.ownerId, count: sql<number>`count(*)` })
					.from(G)
					.where(eq(G.ownerKind, 'role'))
					.groupBy(G.ownerId),
				db
					.select({ roleId: M.roleId, count: sql<number>`count(distinct ${M.subjectKey})` })
					.from(M)
					.groupBy(M.roleId),
			])
			const grantCounts = new Map<number, number>()
			for (const row of grantRows) grantCounts.set(Number(row.ownerId), Number(row.count))
			const memberCounts = new Map<number, number>()
			for (const row of memberRows) memberCounts.set(row.roleId, Number(row.count))
			return { revision: this.readRevision(state), grantCounts, memberCounts }
		})
	}

	listPolicySubjectKeys(input: {
		readonly query?: string
		readonly roleId?: number
		readonly after?: string
		readonly limit: number
	}): Promise<{ readonly revision: number; readonly subjectKeys: readonly string[] }> {
		const { query, roleId, after, limit } = input
		const queryLower = query?.toLowerCase()
		return this.handle.run(async (db) => {
			if (roleId === BASE_ROLE_ID) {
				const [state] = await db.batch([selectState(db)])
				return { revision: this.readRevision(state), subjectKeys: [] }
			}
			if (roleId !== undefined) {
				const [state, rows] = await db.batch([
					selectState(db),
					db
						.selectDistinct({ subjectKey: M.subjectKey })
						.from(M)
						.where(
							and(
								eq(M.roleId, roleId),
								after !== undefined ? gt(M.subjectKey, after) : undefined,
								queryLower !== undefined
									? sql`instr(lower(${M.subjectKey}), ${queryLower}) > 0`
									: undefined,
							),
						)
						.orderBy(asc(M.subjectKey))
						.limit(limit),
				])
				return {
					revision: this.readRevision(state),
					subjectKeys: rows.map((row) => row.subjectKey),
				}
			}
			const [state, grantSubjects, memberSubjects] = await db.batch([
				selectState(db),
				db
					.selectDistinct({ subjectKey: G.ownerId })
					.from(G)
					.where(
						and(
							eq(G.ownerKind, 'subject'),
							after !== undefined ? gt(G.ownerId, after) : undefined,
							queryLower !== undefined
								? sql`instr(lower(${G.ownerId}), ${queryLower}) > 0`
								: undefined,
						),
					)
					.orderBy(asc(G.ownerId))
					.limit(limit),
				db
					.selectDistinct({ subjectKey: M.subjectKey })
					.from(M)
					.where(
						and(
							after !== undefined ? gt(M.subjectKey, after) : undefined,
							queryLower !== undefined
								? sql`instr(lower(${M.subjectKey}), ${queryLower}) > 0`
								: undefined,
						),
					)
					.orderBy(asc(M.subjectKey))
					.limit(limit),
			])
			const merged = new Set<string>()
			for (const row of grantSubjects) merged.add(row.subjectKey)
			for (const row of memberSubjects) merged.add(row.subjectKey)
			const subjectKeys = [...merged].sort(compareText).slice(0, limit)
			return { revision: this.readRevision(state), subjectKeys }
		})
	}

	readPolicySubjectSummaries(
		subjectKeys: readonly string[],
	): Promise<{ readonly revision: number; readonly items: readonly PermissionPolicySubject[] }> {
		return this.handle.run(async (db) => {
			if (subjectKeys.length === 0) {
				const [state] = await db.batch([selectState(db)])
				return { revision: this.readRevision(state), items: [] }
			}
			const keyChunks = chunks(subjectKeys, BINDINGS_PER_CHUNK)
			const grantQueries = keyChunks.map((part) =>
				db
					.select({ subjectKey: G.ownerId, count: sql<number>`count(*)` })
					.from(G)
					.where(and(eq(G.ownerKind, 'subject'), inArray(G.ownerId, part)))
					.groupBy(G.ownerId),
			)
			const memberQueries = keyChunks.map((part) =>
				db
					.selectDistinct({ subjectKey: M.subjectKey, roleId: M.roleId })
					.from(M)
					.where(inArray(M.subjectKey, part))
					.orderBy(asc(M.subjectKey), asc(M.roleId)),
			)
			const result = await db.batch([selectState(db), ...grantQueries, ...memberQueries])
			const revision = this.readRevision(result[0] as WriterState[])
			const grantCounts = new Map<string, number>()
			const grantRows = result.slice(1, 1 + grantQueries.length).flat() as {
				subjectKey: string
				count: number
			}[]
			for (const row of grantRows) grantCounts.set(row.subjectKey, Number(row.count))
			const rolesBySubject = new Map<string, number[]>()
			const memberRows = result.slice(1 + grantQueries.length).flat() as {
				subjectKey: string
				roleId: number
			}[]
			for (const row of memberRows) {
				let list = rolesBySubject.get(row.subjectKey)
				if (!list) rolesBySubject.set(row.subjectKey, (list = []))
				list.push(row.roleId)
			}
			return {
				revision,
				items: subjectKeys.map((subjectKey) => ({
					subjectKey,
					grantCount: grantCounts.get(subjectKey) ?? 0,
					roleIds: rolesBySubject.get(subjectKey) ?? [],
				})),
			}
		})
	}

	readOwnerPolicyRows(
		owner: StoredOwner,
		limit: number,
	): Promise<{
		readonly revision: number
		readonly directGrants: readonly StoredGrant[]
		readonly memberships: readonly StoredMembership[]
	}> {
		return this.handle.run(async (db) => {
			const [state, directGrants, memberships] = await db.batch([
				selectState(db),
				db.select().from(G).where(isOwner(owner)).orderBy(asc(G.grantId)).limit(limit),
				owner.ownerKind === 'role'
					? db
							.select()
							.from(M)
							.where(eq(M.roleId, Number(owner.ownerId)))
							.orderBy(asc(M.membershipId))
							.limit(limit)
					: db
							.select()
							.from(M)
							.where(eq(M.subjectKey, owner.ownerId))
							.orderBy(asc(M.membershipId))
							.limit(limit),
			])
			return { revision: this.readRevision(state), directGrants, memberships }
		})
	}

	readRolesGrants(
		roleIds: readonly number[],
		limit: number,
	): Promise<{ readonly revision: number; readonly grants: readonly StoredGrant[] }> {
		return this.handle.run(async (db) => {
			if (roleIds.length === 0) {
				const [state] = await db.batch([selectState(db)])
				return { revision: this.readRevision(state), grants: [] }
			}
			const idStrings = roleIds.map(String)
			const queries = chunks(idStrings, BINDINGS_PER_CHUNK).map((part) =>
				db
					.select()
					.from(G)
					.where(and(eq(G.ownerKind, 'role'), inArray(G.ownerId, part)))
					.orderBy(asc(G.grantId))
					.limit(limit),
			)
			const result = await db.batch([selectState(db), ...queries])
			const revision = this.readRevision(result[0] as WriterState[])
			const grants = (result.slice(1).flat() as StoredGrant[])
				.sort((a, b) => a.grantId - b.grantId)
				.slice(0, limit)
			return { revision, grants }
		})
	}

	applyChanges(batch: StoredBatch, revision: number): Promise<StoredEdit> {
		const expected = this.pin(revision)
		return this.handle.run(async (db) => {
			const { grants, memberships } = await readChanges(db, expected, batch.changes)
			return applyUnified(db, expected, batch, grants, memberships)
		})
	}

	replaceSubjectRoles(
		subjectKey: string,
		scope: StoredScope,
		desired: ReadonlySet<number>,
		revision: number,
	): Promise<StoredEdit> {
		const expected = this.pin(revision)
		return this.handle.run(async (db) => {
			const [state, memberships] = await db.batch([
				selectState(db),
				db
					.select()
					.from(M)
					.where(and(eq(M.subjectKey, subjectKey), eq(M.selectorHash, scope.selectorHash))),
			])
			requireWriter(state, expected)
			const changes: StoredChange[] = []
			for (const row of memberships) {
				if (row.selectorJson !== scope.selectorJson)
					throw new Error('Permissions selector hash collision')
				if (!desired.has(row.roleId))
					changes.push({ kind: 'revoke-membership', membershipId: row.membershipId })
			}
			for (const roleId of desired) {
				changes.push({
					kind: 'set-membership',
					row: { subjectKey, roleId, ...scope, expiresAt: null },
				})
			}
			return applyUnified(
				db,
				expected,
				{
					roleInserts: [],
					roleUpdates: [],
					roleDeletes: [],
					parentDeletes: [],
					parentInserts: [],
					changes,
				},
				[],
				memberships,
			)
		})
	}

	clearSubjectPolicy(subjectKey: string, revision: number): Promise<StoredEdit> {
		return this.removeWhere(
			isOwner(subjectOwner(subjectKey))!,
			eq(M.subjectKey, subjectKey),
			revision,
		)
	}

	clearScopePolicy(resource: Perm.ScopeResource, revision: number): Promise<StoredEdit> {
		return this.removeWhere(inScope(G, resource)!, inScope(M, resource)!, revision)
	}

	pruneExpired(now: number, revision: number): Promise<StoredEdit> {
		return this.removeWhere(lte(G.expiresAt, now), lte(M.expiresAt, now), revision)
	}

	private removeWhere(grants: SQL, memberships: SQL, revision: number): Promise<StoredEdit> {
		const expected = this.pin(revision)
		return this.handle.run(async (db) => {
			const [state, grantOwners, subjects] = await db.batch([
				selectState(db),
				db.selectDistinct({ ownerKind: G.ownerKind, ownerId: G.ownerId }).from(G).where(grants),
				db.selectDistinct({ subjectKey: M.subjectKey }).from(M).where(memberships),
			])
			requireWriter(state, expected)
			const fence = writeFence(expected)
			const writes: Statement[] = []
			if (grantOwners.length > 0) writes.push(db.delete(G).where(and(grants, fence)))
			if (subjects.length > 0) writes.push(db.delete(M).where(and(memberships, fence)))
			const affected = new Set(grantOwners.map(ownerKey))
			for (const { subjectKey } of subjects) affected.add(subjectKey)
			const committed = await commit(db, expected, writes, 0)
			return { revision: committed.revision, affected }
		})
	}

	private pin(revision: number): WriterState {
		if (this.#writerEpoch === undefined)
			throw new StorageCommitUnknown(new Error('Permissions writer is inactive'))
		return { revision, writerEpoch: this.#writerEpoch }
	}

	private readRevision(rows: readonly WriterState[]): number {
		const state = readState(rows)
		if (state.writerEpoch !== this.#writerEpoch)
			throw new StorageCommitUnknown(new Error('Permissions writer was replaced'))
		return state.revision
	}
}

function isOwner(owner: StoredOwner) {
	return and(eq(G.ownerKind, owner.ownerKind), eq(G.ownerId, owner.ownerId))
}

function inScope(table: typeof G | typeof M, resource: Perm.ScopeResource) {
	return and(
		eq(
			table.primaryScopeKey,
			formatPermissionScopeId({ definition: resource.definition, key: resource.key }),
		),
		eq(table.primaryScopeVal, resource.value),
	)
}

function grantPage(db: Database, input: GrantQuery) {
	const { owner, resource, effect, patternPrefix, definitionKey, after, limit } = input
	return db
		.select()
		.from(G)
		.where(
			and(
				gt(G.grantId, after),
				owner && isOwner(owner),
				resource && inScope(G, resource),
				(definitionKey && eq(G.definitionKey, definitionKey)) || undefined,
				effect && eq(G.effect, effect),
				(patternPrefix &&
					sql`substr(${G.pattern}, 1, length(${patternPrefix})) = ${patternPrefix}`) ||
					undefined,
			),
		)
		.orderBy(asc(G.grantId))
		.limit(limit)
}

function membershipPage(db: Database, input: MembershipQuery) {
	const { subjectKey, roleId, resource, after, limit } = input
	return db
		.select()
		.from(M)
		.where(
			and(
				gt(M.membershipId, after),
				(subjectKey && eq(M.subjectKey, subjectKey)) || undefined,
				roleId === undefined ? undefined : eq(M.roleId, roleId),
				resource && inScope(M, resource),
			),
		)
		.orderBy(asc(M.membershipId))
		.limit(limit)
}

/** Exact entries seek through the primary scope index. Other selectors verify all terms. */
function contextFilters(table: typeof G | typeof M, context: readonly Perm.ScopeResource[]): SQL[] {
	if (context.length === 0)
		return [and(isNull(table.primaryScopeKey), eq(table.selectorJson, '[]'))!]
	const facts = JSON.stringify(
		context.map((item) => ({
			scopeId: formatPermissionScopeId({ definition: item.definition, key: item.key }),
			value: item.value,
		})),
	)
	return [
		sql`(${table.primaryScopeKey}, ${table.primaryScopeVal}) in (
			select json_extract(fact.value, '$.scopeId'), json_extract(fact.value, '$.value')
			from json_each(${facts}) as fact
		)`,
		and(
			isNull(table.primaryScopeKey),
			sql`not exists (
			select 1 from json_each(${table.selectorJson}) as term
			where not exists (
				select 1 from json_each(${facts}) as fact
				join json_each(json_extract(term.value, '$.values')) as allowed
					on allowed.value = json_extract(fact.value, '$.value')
				where json_extract(fact.value, '$.scopeId') = case
					when json_extract(term.value, '$.definition') is not null
					then json_extract(term.value, '$.definition') || '#' || json_extract(term.value, '$.key')
					else json_extract(term.value, '$.key')
				end
			)
		)`,
		)!,
	]
}

function live(expiresAt: typeof G.expiresAt | typeof M.expiresAt, now: number): SQL | undefined {
	return or(isNull(expiresAt), gt(expiresAt, now))
}

function grantReads(db: Database, owner: StoredOwner, options: ReadOptions): Statement[] {
	const { now, context, action, actions, raw } = options
	const actionGroups = actions ?? (action ? [action] : undefined)
	const filters = context ? contextFilters(G, context) : [undefined]
	const queries: Statement[] = []
	if (!actionGroups) {
		for (const filter of filters) {
			const query = db
				.select()
				.from(G)
				.where(and(isOwner(owner), filter, raw ? undefined : live(G.expiresAt, now)))
			queries.push(context || raw ? query : query.limit(MAX_OWNER_ROWS + 1))
		}
		return queries
	}
	for (const group of actionGroups) {
		for (const names of chunks(group.patterns, BINDINGS_PER_CHUNK)) {
			for (const filter of filters) {
				const query = db
					.select()
					.from(G)
					.where(
						and(
							isOwner(owner),
							filter,
							raw ? undefined : live(G.expiresAt, now),
							eq(G.definitionKey, group.definitionKey),
							inArray(G.pattern, names),
						),
					)
				queries.push(context || raw ? query : query.limit(MAX_OWNER_ROWS + 1))
			}
		}
	}
	for (const filter of filters) {
		const query = db
			.select()
			.from(G)
			.where(
				and(
					isOwner(owner),
					filter,
					raw ? undefined : live(G.expiresAt, now),
					eq(G.definitionKey, ALL_PERMISSIONS_DEFINITION),
					eq(G.pattern, '*'),
				),
			)
		queries.push(context || raw ? query : query.limit(MAX_OWNER_ROWS + 1))
	}
	return queries
}

function membershipReads(db: Database, subjectKey: string, options: ReadOptions): Statement[] {
	const { now, context, raw } = options
	return (context ? contextFilters(M, context) : [undefined]).map((filter) => {
		const query = db
			.select()
			.from(M)
			.where(and(eq(M.subjectKey, subjectKey), filter, raw ? undefined : live(M.expiresAt, now)))
		return context || raw ? query : query.limit(MAX_OWNER_ROWS + 1)
	})
}

function grantKey(row: GrantKey) {
	return JSON.stringify([
		row.ownerKind,
		row.ownerId,
		row.definitionKey,
		row.pattern,
		row.selectorHash,
	])
}

function membershipKey(row: MembershipKey) {
	return JSON.stringify([row.subjectKey, row.roleId, row.selectorHash])
}

function bindRows(rows: readonly (readonly (string | number | null)[])[]): SQL {
	return sql.join(
		rows.map(
			(row) =>
				sql`(${sql.join(
					row.map((value) => sql`${value}`),
					sql`, `,
				)})`,
		),
		sql`, `,
	)
}

async function readChanges(db: Database, expected: WriterState, changes: readonly StoredChange[]) {
	if (changes.length === 0)
		return { grants: [] as StoredGrant[], memberships: [] as StoredMembership[] }
	const grantIds: number[] = []
	const memberIds: number[] = []
	const grantKeys: string[][] = []
	const memberKeys: [string, number, string][] = []
	for (const change of changes) {
		switch (change.kind) {
			case 'revoke-grant':
			case 'update-grant':
				grantIds.push(change.grantId)
				break
			case 'revoke-membership':
			case 'update-membership':
				memberIds.push(change.membershipId)
				break
			case 'set-grant':
			case 'revoke-grant-by-key': {
				const { ownerKind, ownerId, definitionKey, pattern, selectorHash } = change.row
				grantKeys.push([ownerKind, ownerId, definitionKey, pattern, selectorHash])
				break
			}
			case 'set-membership':
			case 'revoke-membership-by-key': {
				const { subjectKey, roleId, selectorHash } = change.row
				memberKeys.push([subjectKey, roleId, selectorHash])
				break
			}
		}
	}
	const grantQueries = [
		...chunks(grantIds, BINDINGS_PER_CHUNK).map((ids) =>
			db.select().from(G).where(inArray(G.grantId, ids)),
		),
		...chunks(grantKeys, Math.floor(BINDINGS_PER_CHUNK / 5)).map((keys) =>
			db.select().from(G)
				.where(sql`(${G.ownerKind}, ${G.ownerId}, ${G.definitionKey}, ${G.pattern}, ${G.selectorHash})
				in (values ${bindRows(keys)})`),
		),
	]
	const membershipQueries = [
		...chunks(memberIds, BINDINGS_PER_CHUNK).map((ids) =>
			db.select().from(M).where(inArray(M.membershipId, ids)),
		),
		...chunks(memberKeys, Math.floor(BINDINGS_PER_CHUNK / 3)).map((keys) =>
			db
				.select()
				.from(M)
				.where(
					sql`(${M.subjectKey}, ${M.roleId}, ${M.selectorHash}) in (values ${bindRows(keys)})`,
				),
		),
	]
	const reads: Statement[] = [...grantQueries, ...membershipQueries]
	const result = await db.batch([selectState(db), ...reads])
	requireWriter(result[0], expected)
	return {
		grants: result.slice(1, 1 + grantQueries.length).flat() as StoredGrant[],
		memberships: result.slice(1 + grantQueries.length).flat() as StoredMembership[],
	}
}

async function applyUnified(
	db: Database,
	expected: WriterState,
	batch: StoredBatch,
	grants: readonly StoredGrant[],
	memberships: readonly StoredMembership[],
): Promise<StoredEdit> {
	const grantsById = new Map(grants.map((row) => [row.grantId, row]))
	const grantsByKey = new Map(grants.map((row) => [grantKey(row), row]))
	const membersById = new Map(memberships.map((row) => [row.membershipId, row]))
	const membersByKey = new Map(memberships.map((row) => [membershipKey(row), row]))
	const deletedRoleSet = new Set(batch.roleDeletes)

	// Pre-check target key uniqueness when update-grant or update-membership changes logical keys.
	const targetGrantKeys: string[][] = []
	const targetMemberKeys: [string, number, string][] = []
	for (const [fallbackIndex, change] of batch.changes.entries()) {
		const idx = change.index ?? fallbackIndex
		if (change.kind === 'update-grant') {
			const old = grantsById.get(change.grantId)
			if (!old)
				throw new InvalidPolicy(`changes[${idx}].grantId`, 'Permission grant does not exist')
			if (old.ownerKind === 'role' && deletedRoleSet.has(Number(old.ownerId))) {
				throw new InvalidPolicy(
					`changes[${idx}].grantId`,
					'Grant owner role is deleted in this batch',
				)
			}
			if (change.definitionKey !== undefined && change.definitionKey !== old.definitionKey) {
				throw new InvalidPolicy(
					`changes[${idx}].target`,
					'Grant target definition must match the existing grant',
				)
			}
			if (
				old.definitionKey === ALL_PERMISSIONS_DEFINITION &&
				change.pattern !== undefined &&
				change.pattern !== '*'
			) {
				throw new InvalidPolicy(
					`changes[${idx}].${change.definitionKey !== undefined ? 'target' : 'pattern'}`,
					'Global wildcard target only supports pattern "*"',
				)
			}
			if (change.pattern !== undefined && !change.allowInactive) {
				batch.validatePattern?.(
					old.definitionKey,
					change.pattern,
					`changes[${idx}].${change.definitionKey !== undefined ? 'target' : 'pattern'}`,
				)
			}
			const nextPattern = change.pattern ?? old.pattern
			const nextHash = change.scope ? change.scope.selectorHash : old.selectorHash
			if (nextPattern !== old.pattern || nextHash !== old.selectorHash) {
				const candidateKey = grantKey({
					ownerKind: old.ownerKind,
					ownerId: old.ownerId,
					definitionKey: old.definitionKey,
					pattern: nextPattern,
					selectorHash: nextHash,
				})
				if (!grantsByKey.has(candidateKey)) {
					targetGrantKeys.push([
						old.ownerKind,
						old.ownerId,
						old.definitionKey,
						nextPattern,
						nextHash,
					])
				}
			}
		} else if (change.kind === 'update-membership') {
			const old = membersById.get(change.membershipId)
			if (!old)
				throw new InvalidPolicy(
					`changes[${idx}].membershipId`,
					'Permission membership does not exist',
				)
			if (deletedRoleSet.has(old.roleId)) {
				throw new InvalidPolicy(
					`changes[${idx}].membershipId`,
					'Membership role is deleted in this batch',
				)
			}
			if (change.scope && change.scope.selectorHash !== old.selectorHash) {
				const candidateKey = membershipKey({
					subjectKey: old.subjectKey,
					roleId: old.roleId,
					selectorHash: change.scope.selectorHash,
				})
				if (!membersByKey.has(candidateKey)) {
					targetMemberKeys.push([old.subjectKey, old.roleId, change.scope.selectorHash])
				}
			}
		}
	}

	if (targetGrantKeys.length > 0 || targetMemberKeys.length > 0) {
		const grantChecks = chunks(targetGrantKeys, Math.floor(BINDINGS_PER_CHUNK / 5)).map((keys) =>
			db.select().from(G)
				.where(sql`(${G.ownerKind}, ${G.ownerId}, ${G.definitionKey}, ${G.pattern}, ${G.selectorHash})
				in (values ${bindRows(keys)})`),
		)
		const memberChecks = chunks(targetMemberKeys, Math.floor(BINDINGS_PER_CHUNK / 3)).map((keys) =>
			db
				.select()
				.from(M)
				.where(
					sql`(${M.subjectKey}, ${M.roleId}, ${M.selectorHash}) in (values ${bindRows(keys)})`,
				),
		)
		const checkResult = await db.batch([selectState(db), ...grantChecks, ...memberChecks])
		requireWriter(checkResult[0] as WriterState[], expected)
		for (const row of checkResult.slice(1, 1 + grantChecks.length).flat() as StoredGrant[]) {
			grantsById.set(row.grantId, row)
			grantsByKey.set(grantKey(row), row)
		}
		for (const row of checkResult.slice(1 + grantChecks.length).flat() as StoredMembership[]) {
			membersById.set(row.membershipId, row)
			membersByKey.set(membershipKey(row), row)
		}
	}

	const affected = new Set<OwnerKey>(batch.roleDeletes)
	const seen = new Set<string>()
	const grantDeletes: number[] = []
	const memberDeletes: number[] = []
	const grantUpdates: StoredGrant[] = []
	const memberUpdates: StoredMembership[] = []
	const grantSets: Omit<StoredGrant, 'grantId'>[] = []
	const memberSets: Omit<StoredMembership, 'membershipId'>[] = []

	function claim(key: string, index: number) {
		if (seen.has(key))
			throw new InvalidPolicy(`changes[${index}]`, 'The same policy entry occurs more than once')
		seen.add(key)
	}

	for (const [fallbackIndex, change] of batch.changes.entries()) {
		const index = change.index ?? fallbackIndex
		switch (change.kind) {
			case 'revoke-grant':
			case 'revoke-grant-by-key': {
				const key = change.kind === 'revoke-grant-by-key' ? grantKey(change.row) : undefined
				const old =
					key === undefined
						? grantsById.get((change as { grantId: number }).grantId)
						: grantsByKey.get(key)
				claim(
					`grant:${key ?? (old ? grantKey(old) : (change as { grantId: number }).grantId)}`,
					index,
				)
				if (old) {
					grantDeletes.push(old.grantId)
					affected.add(ownerKey(old))
				}
				break
			}
			case 'update-grant': {
				const old = grantsById.get(change.grantId)!
				const oldKey = grantKey(old)
				claim(`grant:${oldKey}`, index)
				const next: StoredGrant = {
					grantId: old.grantId,
					ownerKind: old.ownerKind,
					ownerId: old.ownerId,
					definitionKey: old.definitionKey,
					pattern: change.pattern ?? old.pattern,
					effect: change.effect ?? old.effect,
					selectorJson: change.scope ? change.scope.selectorJson : old.selectorJson,
					selectorHash: change.scope ? change.scope.selectorHash : old.selectorHash,
					primaryScopeKey: change.scope ? change.scope.primaryScopeKey : old.primaryScopeKey,
					primaryScopeVal: change.scope ? change.scope.primaryScopeVal : old.primaryScopeVal,
					expiresAt: change.expiresAt === undefined ? old.expiresAt : change.expiresAt,
				}
				const newKey = grantKey(next)
				if (newKey !== oldKey) {
					claim(`grant:${newKey}`, index)
					const existing = grantsByKey.get(newKey)
					if (existing && existing.grantId !== old.grantId) {
						if (existing.selectorJson !== next.selectorJson && next.pattern === existing.pattern) {
							throw new Error('Permissions selector hash collision')
						}
						throw new InvalidPolicy(
							`changes[${index}]`,
							'A grant with the target pattern and selector already exists',
						)
					}
				}
				if (
					next.pattern !== old.pattern ||
					next.effect !== old.effect ||
					next.selectorJson !== old.selectorJson ||
					next.expiresAt !== old.expiresAt
				) {
					grantUpdates.push(next)
					affected.add(ownerKey(old))
				}
				break
			}
			case 'set-grant': {
				const { row } = change
				const key = grantKey(row)
				claim(`grant:${key}`, index)
				const old = grantsByKey.get(key)
				if (old && old.selectorJson !== row.selectorJson)
					throw new Error('Permissions selector hash collision')
				if (!old || old.effect !== row.effect || old.expiresAt !== row.expiresAt) {
					grantSets.push(row)
					affected.add(ownerKey(row))
				}
				break
			}
			case 'revoke-membership':
			case 'revoke-membership-by-key': {
				const key =
					change.kind === 'revoke-membership-by-key' ? membershipKey(change.row) : undefined
				const old =
					key === undefined
						? membersById.get((change as { membershipId: number }).membershipId)
						: membersByKey.get(key)
				if (old?.roleId === BASE_ROLE_ID)
					throw new InvalidPolicy(
						`changes[${index}].roleId`,
						'Base role has no explicit memberships',
					)
				claim(
					`membership:${key ?? (old ? membershipKey(old) : (change as { membershipId: number }).membershipId)}`,
					index,
				)
				if (old) {
					memberDeletes.push(old.membershipId)
					affected.add(old.subjectKey)
				}
				break
			}
			case 'update-membership': {
				const old = membersById.get(change.membershipId)!
				const oldKey = membershipKey(old)
				claim(`membership:${oldKey}`, index)
				const next: StoredMembership = {
					membershipId: old.membershipId,
					subjectKey: old.subjectKey,
					roleId: old.roleId,
					selectorJson: change.scope ? change.scope.selectorJson : old.selectorJson,
					selectorHash: change.scope ? change.scope.selectorHash : old.selectorHash,
					primaryScopeKey: change.scope ? change.scope.primaryScopeKey : old.primaryScopeKey,
					primaryScopeVal: change.scope ? change.scope.primaryScopeVal : old.primaryScopeVal,
					expiresAt: change.expiresAt === undefined ? old.expiresAt : change.expiresAt,
				}
				const newKey = membershipKey(next)
				if (newKey !== oldKey) {
					claim(`membership:${newKey}`, index)
					const existing = membersByKey.get(newKey)
					if (existing && existing.membershipId !== old.membershipId) {
						if (existing.selectorJson !== next.selectorJson) {
							throw new Error('Permissions selector hash collision')
						}
						throw new InvalidPolicy(
							`changes[${index}]`,
							'A membership with the target selector already exists',
						)
					}
				}
				if (next.selectorJson !== old.selectorJson || next.expiresAt !== old.expiresAt) {
					memberUpdates.push(next)
					affected.add(old.subjectKey)
				}
				break
			}
			case 'set-membership': {
				const { row } = change
				const key = membershipKey(row)
				claim(`membership:${key}`, index)
				const old = membersByKey.get(key)
				if (old && old.selectorJson !== row.selectorJson)
					throw new Error('Permissions selector hash collision')
				if (!old || old.expiresAt !== row.expiresAt) {
					memberSets.push(row)
					affected.add(row.subjectKey)
				}
				break
			}
		}
	}

	const fence = writeFence(expected)
	const writes: Statement[] = [
		// 1. Insert new roles first so subsequent FK references succeed.
		...chunks(batch.roleInserts, Math.floor(BINDINGS_PER_CHUNK / 4)).map((rows) =>
			insertRoles(db, rows, fence),
		),
		// 2. Update existing roles.
		...batch.roleUpdates.map((role) =>
			db
				.update(R)
				.set({ name: role.name, rank: role.rank, description: role.description })
				.where(and(eq(R.roleId, role.roleId), fence)),
		),
		// 3. Replace role parent edges.
		...chunks(batch.parentDeletes, BINDINGS_PER_CHUNK).map((ids) =>
			db.delete(RP).where(and(inArray(RP.childRoleId, ids), fence)),
		),
		...chunks(batch.parentInserts, Math.floor(BINDINGS_PER_CHUNK / 2)).map((rows) =>
			insertRoleParents(db, rows, fence),
		),
		// 4. Delete grants of deleted roles + explicit revocations.
		...chunks(batch.roleDeletes.map(String), BINDINGS_PER_CHUNK).map((ownerIds) =>
			db.delete(G).where(and(eq(G.ownerKind, 'role'), inArray(G.ownerId, ownerIds), fence)),
		),
		...chunks(grantDeletes, BINDINGS_PER_CHUNK).map((ids) =>
			db.delete(G).where(and(inArray(G.grantId, ids), fence)),
		),
		...chunks(memberDeletes, BINDINGS_PER_CHUNK).map((ids) =>
			db.delete(M).where(and(inArray(M.membershipId, ids), fence)),
		),
		// 5. Delete roles (cascades remaining memberships & role-parent edges).
		...chunks(batch.roleDeletes, BINDINGS_PER_CHUNK).map((ids) =>
			db.delete(R).where(and(inArray(R.roleId, ids), fence)),
		),
		// 6. In-place grant & membership updates.
		...grantUpdates.map((row) =>
			db
				.update(G)
				.set({
					pattern: row.pattern,
					effect: row.effect,
					selectorJson: row.selectorJson,
					selectorHash: row.selectorHash,
					primaryScopeKey: row.primaryScopeKey,
					primaryScopeVal: row.primaryScopeVal,
					expiresAt: row.expiresAt,
				})
				.where(and(eq(G.grantId, row.grantId), fence)),
		),
		...memberUpdates.map((row) =>
			db
				.update(M)
				.set({
					selectorJson: row.selectorJson,
					selectorHash: row.selectorHash,
					primaryScopeKey: row.primaryScopeKey,
					primaryScopeVal: row.primaryScopeVal,
					expiresAt: row.expiresAt,
				})
				.where(and(eq(M.membershipId, row.membershipId), fence)),
		),
		// 7. Upsert grants & memberships.
		...chunks(grantSets, Math.floor(BINDINGS_PER_CHUNK / 10)).map((rows) =>
			upsertGrants(db, rows, fence),
		),
		...chunks(memberSets, Math.floor(BINDINGS_PER_CHUNK / 7)).map((rows) =>
			upsertMemberships(db, rows, fence),
		),
	]
	const committed = await commit(db, expected, writes, batch.roleInserts.length)
	return { revision: committed.revision, affected }
}

function insertRoles(db: Database, rows: readonly StoredRole[], fence: SQL) {
	const values = bindRows(rows.map((row) => [row.roleId, row.name, row.rank, row.description]))
	return db.insert(R)
		.select(sql`with requested(role_id, name, rank, description) as (values ${values})
		select requested.* from requested where ${fence}`)
}

function insertRoleParents(db: Database, rows: readonly StoredRoleParent[], fence: SQL) {
	const values = bindRows(rows.map((row) => [row.childRoleId, row.parentRoleId]))
	return db.insert(RP)
		.select(sql`with requested(child_role_id, parent_role_id) as (values ${values})
		select requested.* from requested where ${fence}`)
}

function upsertGrants(db: Database, rows: readonly Omit<StoredGrant, 'grantId'>[], fence: SQL) {
	const values = bindRows(
		rows.map((row) => [
			row.ownerKind,
			row.ownerId,
			row.definitionKey,
			row.pattern,
			row.effect,
			row.selectorJson,
			row.selectorHash,
			row.primaryScopeKey,
			row.primaryScopeVal,
			row.expiresAt,
		]),
	)
	return db
		.insert(G)
		.select(sql`with requested(kind, owner_id, definition_key, pattern, effect,
		selector_json, selector_hash, scope_key, scope_val, expires_at) as (values ${values})
		select null, requested.* from requested where ${fence}`)
		.onConflictDoUpdate({
			target: [G.ownerKind, G.ownerId, G.definitionKey, G.pattern, G.selectorHash],
			set: { effect: sql`excluded.effect`, expiresAt: sql`excluded.expires_at` },
		})
}

function upsertMemberships(
	db: Database,
	rows: readonly Omit<StoredMembership, 'membershipId'>[],
	fence: SQL,
) {
	const values = bindRows(
		rows.map((row) => [
			row.subjectKey,
			row.roleId,
			row.selectorJson,
			row.selectorHash,
			row.primaryScopeKey,
			row.primaryScopeVal,
			row.expiresAt,
		]),
	)
	return db
		.insert(M)
		.select(sql`with requested(subject_key, role_id, selector_json, selector_hash,
		scope_key, scope_val, expires_at) as (values ${values})
		select null, requested.* from requested where ${fence}`)
		.onConflictDoUpdate({
			target: [M.subjectKey, M.roleId, M.selectorHash],
			set: { expiresAt: sql`excluded.expires_at` },
		})
}

export function chunks<T>(values: readonly T[], width: number): T[][] {
	const parts: T[][] = []
	for (let offset = 0; offset < values.length; offset += width)
		parts.push(values.slice(offset, offset + width))
	return parts
}

function stateFields() {
	return { revision: policyState.revision, writerEpoch: policyState.writerEpoch }
}

function fullStateFields() {
	return {
		revision: policyState.revision,
		writerEpoch: policyState.writerEpoch,
		nextRoleId: policyState.nextRoleId,
	}
}

function selectState(db: Database) {
	return db.select(stateFields()).from(policyState).where(eq(policyState.id, 1))
}

function readState(rows: readonly WriterState[]): WriterState {
	const state = rows[0]
	if (
		!state ||
		!Number.isSafeInteger(state.revision) ||
		state.revision < 0 ||
		!Number.isSafeInteger(state.writerEpoch) ||
		state.writerEpoch < 0
	)
		throw new Error('Permissions database does not contain a valid writer state')
	return state
}

function readFullState(rows: readonly FullState[]): FullState {
	const state = rows[0]
	if (
		!state ||
		!Number.isSafeInteger(state.revision) ||
		state.revision < 0 ||
		!Number.isSafeInteger(state.writerEpoch) ||
		state.writerEpoch < 0 ||
		!Number.isSafeInteger(state.nextRoleId) ||
		state.nextRoleId < 2
	)
		throw new Error('Permissions database does not contain a valid writer state')
	return state
}

function requireWriter(rows: readonly WriterState[], expected: WriterState) {
	const current = readState(rows)
	if (current.writerEpoch !== expected.writerEpoch)
		throw new StorageCommitUnknown(new Error('Permissions writer was replaced'))
	if (current.revision !== expected.revision) throw new StorageRevisionConflict(current.revision)
}

function writerMatches(expected: WriterState) {
	return and(
		eq(policyState.id, 1),
		eq(policyState.revision, expected.revision),
		eq(policyState.writerEpoch, expected.writerEpoch),
	)
}

function writeFence(expected: WriterState): SQL {
	return sql`exists (select 1 from ${policyState} where ${writerMatches(expected)})`
}

async function commit(
	db: Database,
	expected: WriterState,
	writes: readonly Statement[],
	allocatedRoles: number,
) {
	const [first, ...rest] = writes
	if (!first) return { revision: expected.revision, results: [] as unknown[] }
	const bump = db
		.update(policyState)
		.set(
			allocatedRoles > 0
				? {
						revision: sql`${policyState.revision} + 1`,
						nextRoleId: sql`${policyState.nextRoleId} + ${allocatedRoles}`,
					}
				: { revision: sql`${policyState.revision} + 1` },
		)
		.where(writerMatches(expected))
		.returning({ revision: policyState.revision })
	let results: readonly unknown[]
	try {
		results = await db.batch([first, ...rest, bump, selectState(db)])
	} catch (cause) {
		if (isConstraintError(cause)) throw cause
		throw new StorageCommitUnknown(cause)
	}
	let current: WriterState
	let updated: { revision: number } | undefined
	try {
		current = readState(results.at(-1) as WriterState[])
		updated = (results.at(-2) as { revision: number }[])[0]
	} catch (cause) {
		throw new StorageCommitUnknown(cause)
	}
	if (current.writerEpoch !== expected.writerEpoch)
		throw new StorageCommitUnknown(new Error('Permissions writer was replaced'))
	if (updated?.revision === expected.revision + 1 && current.revision === updated.revision)
		return { revision: current.revision, results: results.slice(0, -2) }
	if (!updated && current.revision !== expected.revision)
		throw new StorageRevisionConflict(current.revision)
	throw new StorageCommitUnknown(new Error('SQLite returned an inconsistent commit result'))
}

function isConstraintError(error: unknown): boolean {
	return hasConstraintCode(error) || (error instanceof Error && hasConstraintCode(error.cause))
}

function hasConstraintCode(error: unknown): boolean {
	return (
		error instanceof Error &&
		'code' in error &&
		typeof error.code === 'string' &&
		error.code.startsWith('SQLITE_CONSTRAINT')
	)
}
