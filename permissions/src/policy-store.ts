import type { PluginDatabaseHandle } from '@pluxel/services/sqlite'
import { and, asc, eq, gt, inArray, isNull, lte, or, sql, type SQL } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import type { ActionSlot } from './catalog.ts'
import { MAX_OWNER_ROWS } from './compiler.ts'
import { BASE_ROLE_ID, type PermissionOwner, type PermissionScopeResource } from './contracts.ts'
import {
	permissionGrants,
	permissionMemberships,
	permissionRoles,
	policyState,
	type PermissionsDatabase,
} from './database.ts'
import { InvalidPolicy } from './input.ts'

type Handle = PluginDatabaseHandle<typeof PermissionsDatabase>
type Database = Parameters<Parameters<Handle['run']>[0]>[0]
type Statement = BatchItem<'sqlite'>
type WriterState = { readonly revision: number; readonly writerEpoch: number }

const G = permissionGrants
const M = permissionMemberships
const R = permissionRoles
// Leave headroom for fences, filters, and SQLite's implicit LIMIT binding on D1.
const BINDINGS_PER_CHUNK = 90

export type StoredRole = typeof R.$inferSelect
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
	| { readonly kind: 'set-grant'; readonly row: Omit<StoredGrant, 'grantId'> }
	| { readonly kind: 'revoke-grant'; readonly grantId: number }
	| { readonly kind: 'revoke-grant-by-key'; readonly row: GrantKey }
	| { readonly kind: 'assign-role'; readonly row: Omit<StoredMembership, 'membershipId'> }
	| { readonly kind: 'revoke-membership'; readonly membershipId: number }
	| { readonly kind: 'revoke-membership-by-key'; readonly row: MembershipKey }

export type StoredOwner = Pick<StoredGrant, 'ownerKind' | 'ownerId'>
export interface OwnerFacts {
	readonly grants: readonly StoredGrant[]
	readonly memberships: readonly StoredMembership[]
}
type ReadPage<T> = { readonly revision: number; readonly rows: T[] }
interface ReadOptions {
	readonly now: number
	readonly context?: readonly PermissionScopeResource[]
	readonly action?: Pick<ActionSlot, 'definitionKey' | 'patterns'>
	readonly raw?: boolean
}
interface GrantQuery {
	readonly owner?: StoredOwner | undefined
	readonly definitionKey?: string | undefined
	readonly effect?: StoredGrant['effect'] | undefined
	readonly patternPrefix?: string | undefined
	readonly resource?: PermissionScopeResource | undefined
	readonly after: number
	readonly limit: number
}
interface MembershipQuery {
	readonly subjectKey?: string | undefined
	readonly roleId?: number | undefined
	readonly resource?: PermissionScopeResource | undefined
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
	constructor(readonly currentRevision: number) {
		super('Permissions policy revision changed')
	}
}

export class StorageCommitUnknown extends Error {
	constructor(cause: unknown) {
		super('Permissions policy commit could not be confirmed', { cause })
	}
}

export class PolicyStore {
	#writerEpoch: number | undefined

	constructor(private readonly handle: Handle) {}

	/** Startup and recovery both fence any delayed writes from the previous writer. */
	async activate(): Promise<{ revision: number; roles: StoredRole[] }> {
		this.#writerEpoch = undefined
		return this.handle.run(async (db) => {
			const [state, roles] = await db.batch([
				db
					.update(policyState)
					.set({ writerEpoch: sql`${policyState.writerEpoch} + 1` })
					.where(eq(policyState.id, 1))
					.returning(stateFields()),
				db.select().from(R).orderBy(asc(R.roleId)),
			])
			const active = readState(state)
			if (!roles.some(({ roleId }) => roleId === BASE_ROLE_ID))
				throw new Error('Permissions database is missing its base role')
			this.#writerEpoch = active.writerEpoch
			return { revision: active.revision, roles }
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
		resource: PermissionScopeResource,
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

	async createRole(role: Omit<StoredRole, 'roleId'>, revision: number) {
		const expected = this.pin(revision)
		return this.handle.run(async (db) => {
			const insert = db
				.insert(R)
				.select(sql`
				select null, ${role.name}, ${role.rank} where ${writeFence(expected)}
			`)
				.returning({ roleId: R.roleId })
			const committed = await commit(db, expected, [insert])
			const rows = committed.results[0] as { roleId: number }[]
			const roleId = rows?.[0]?.roleId
			if (!Number.isSafeInteger(roleId) || roleId <= BASE_ROLE_ID)
				throw new StorageCommitUnknown(new Error('SQLite did not confirm the created role ID'))
			return { revision: committed.revision, roleId }
		})
	}

	updateRole(role: StoredRole, revision: number): Promise<number> {
		const expected = this.pin(revision)
		return this.handle.run(async (db) => {
			const update = db
				.update(R)
				.set({ name: role.name, rank: role.rank })
				.where(and(eq(R.roleId, role.roleId), writeFence(expected)))
			const committed = await commit(db, expected, [update])
			return committed.revision
		})
	}

	deleteRole(roleId: number, revision: number): Promise<number> {
		if (roleId === BASE_ROLE_ID) throw new InvalidPolicy('roleId', 'Base role cannot be deleted')
		const expected = this.pin(revision)
		return this.handle.run(async (db) => {
			const fence = writeFence(expected)
			const grants = db.delete(G).where(and(isOwner(roleOwner(roleId)), fence))
			const role = db.delete(R).where(and(eq(R.roleId, roleId), fence))
			const committed = await commit(db, expected, [grants, role])
			return committed.revision
		})
	}

	applyChanges(changes: readonly StoredChange[], revision: number): Promise<StoredEdit> {
		const expected = this.pin(revision)
		return this.handle.run(async (db) => {
			const { grants, memberships } = await readChanges(db, expected, changes)
			return apply(db, expected, changes, grants, memberships)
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
					kind: 'assign-role',
					row: { subjectKey, roleId, ...scope, expiresAt: null },
				})
			}
			return apply(db, expected, changes, [], memberships)
		})
	}

	clearSubjectPolicy(subjectKey: string, revision: number): Promise<StoredEdit> {
		return this.removeWhere(
			isOwner(subjectOwner(subjectKey))!,
			eq(M.subjectKey, subjectKey),
			revision,
		)
	}

	clearScopePolicy(resource: PermissionScopeResource, revision: number): Promise<StoredEdit> {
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
			const committed = await commit(db, expected, writes)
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

function inScope(table: typeof G | typeof M, resource: PermissionScopeResource) {
	return and(eq(table.primaryScopeKey, resource.key), eq(table.primaryScopeVal, resource.value))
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
function contextFilters(
	table: typeof G | typeof M,
	context: readonly PermissionScopeResource[],
): SQL[] {
	if (context.length === 0)
		return [and(isNull(table.primaryScopeKey), eq(table.selectorJson, '[]'))!]
	const facts = JSON.stringify(context)
	return [
		sql`(${table.primaryScopeKey}, ${table.primaryScopeVal}) in (
			select json_extract(fact.value, '$.key'), json_extract(fact.value, '$.value')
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
				where json_extract(fact.value, '$.key') = json_extract(term.value, '$.key')
			)
		)`,
		)!,
	]
}

function live(expiresAt: typeof G.expiresAt | typeof M.expiresAt, now: number): SQL | undefined {
	return or(isNull(expiresAt), gt(expiresAt, now))
}

function grantReads(db: Database, owner: StoredOwner, options: ReadOptions): Statement[] {
	const { now, context, action, raw } = options
	const patterns = action ? chunks(action.patterns, BINDINGS_PER_CHUNK) : [undefined]
	const filters = context ? contextFilters(G, context) : [undefined]
	const queries: Statement[] = []
	for (const names of patterns) {
		for (const filter of filters) {
			const query = db
				.select()
				.from(G)
				.where(
					and(
						isOwner(owner),
						filter,
						raw ? undefined : live(G.expiresAt, now),
						action && eq(G.definitionKey, action.definitionKey),
						names && inArray(G.pattern, names),
					),
				)
			queries.push(context || raw ? query : query.limit(MAX_OWNER_ROWS + 1))
		}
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
	const grantIds: number[] = []
	const memberIds: number[] = []
	const grantKeys: string[][] = []
	const memberKeys: [string, number, string][] = []
	for (const change of changes) {
		switch (change.kind) {
			case 'revoke-grant':
				grantIds.push(change.grantId)
				break
			case 'revoke-membership':
				memberIds.push(change.membershipId)
				break
			case 'set-grant':
			case 'revoke-grant-by-key': {
				const { ownerKind, ownerId, definitionKey, pattern, selectorHash } = change.row
				grantKeys.push([ownerKind, ownerId, definitionKey, pattern, selectorHash])
				break
			}
			case 'assign-role':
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
		...chunks(grantKeys, BINDINGS_PER_CHUNK / 5).map((keys) =>
			db.select().from(G)
				.where(sql`(${G.ownerKind}, ${G.ownerId}, ${G.definitionKey}, ${G.pattern}, ${G.selectorHash})
				in (values ${bindRows(keys)})`),
		),
	]
	const membershipQueries = [
		...chunks(memberIds, BINDINGS_PER_CHUNK).map((ids) =>
			db.select().from(M).where(inArray(M.membershipId, ids)),
		),
		...chunks(memberKeys, BINDINGS_PER_CHUNK / 3).map((keys) =>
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

async function apply(
	db: Database,
	expected: WriterState,
	changes: readonly StoredChange[],
	grants: readonly StoredGrant[],
	memberships: readonly StoredMembership[],
): Promise<StoredEdit> {
	const grantsById = new Map(grants.map((row) => [row.grantId, row]))
	const grantsByKey = new Map(grants.map((row) => [grantKey(row), row]))
	const membersById = new Map(memberships.map((row) => [row.membershipId, row]))
	const membersByKey = new Map(memberships.map((row) => [membershipKey(row), row]))
	const affected = new Set<OwnerKey>()
	const seen = new Set<string>()
	const grantDeletes: number[] = []
	const memberDeletes: number[] = []
	const grantSets: Omit<StoredGrant, 'grantId'>[] = []
	const memberSets: Omit<StoredMembership, 'membershipId'>[] = []

	function claim(key: string, index: number) {
		if (seen.has(key))
			throw new InvalidPolicy(`changes[${index}]`, 'The same policy entry occurs more than once')
		seen.add(key)
	}
	for (const [index, change] of changes.entries()) {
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
			case 'assign-role': {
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
		...chunks(grantDeletes, BINDINGS_PER_CHUNK).map((ids) =>
			db.delete(G).where(and(inArray(G.grantId, ids), fence)),
		),
		...chunks(memberDeletes, BINDINGS_PER_CHUNK).map((ids) =>
			db.delete(M).where(and(inArray(M.membershipId, ids), fence)),
		),
		...chunks(grantSets, BINDINGS_PER_CHUNK / 10).map((rows) => upsertGrants(db, rows, fence)),
		...chunks(memberSets, Math.floor(BINDINGS_PER_CHUNK / 7)).map((rows) =>
			upsertMemberships(db, rows, fence),
		),
	]
	const committed = await commit(db, expected, writes)
	return { revision: committed.revision, affected }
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

async function commit(db: Database, expected: WriterState, writes: readonly Statement[]) {
	const [first, ...rest] = writes
	if (!first) return { revision: expected.revision, results: [] as unknown[] }
	const bump = db
		.update(policyState)
		.set({ revision: sql`${policyState.revision} + 1` })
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
