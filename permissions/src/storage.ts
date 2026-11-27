import type { PluginDatabaseHandle } from '@pluxel/services/sqlite'
import { and, asc, eq, exists, gt, inArray, sql, type SQL } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import {
	DEFAULT_GROUP_ID,
	groupRules,
	permissionGroups,
	permissionMembers,
	policyState,
	subjectRules,
	type PermissionsDatabase,
} from './database.ts'

type Handle = PluginDatabaseHandle<typeof PermissionsDatabase>
type Database = Parameters<Parameters<Handle['run']>[0]>[0]
type Statement = BatchItem<'sqlite'>
type WriterState = { readonly revision: number; readonly writerEpoch: number }
type Topology = { revision: number; groups: StoredGroup[] }

export type StoredGroup = typeof permissionGroups.$inferSelect
export type StoredMembership = typeof permissionMembers.$inferSelect
export type StoredGroupRule = typeof groupRules.$inferSelect
export type StoredRule = Omit<StoredGroupRule, 'groupId'>
export type StoredRuleOwner =
	| { readonly kind: 'group'; readonly groupId: number }
	| { readonly kind: 'subject'; readonly subjectKey: string }
export type StoredRuleKey = Pick<StoredRule, 'definitionKey' | 'scopeKey' | 'pattern'>
export type StoredRuleChange = StoredRuleKey &
	({ readonly kind: 'set'; readonly effect: StoredRule['effect'] } | { readonly kind: 'revoke' })

// D1 allows 100 parameters per statement. Leave room for the key, fence and extra predicates.
const READ_CHUNK = 90
const RULE_CHUNK = 22
const PAGE_SIZE = 100

interface RulePage {
	readonly definitionKey?: string
	readonly scopeKey?: string
	readonly patternPrefix?: string
	readonly effect?: StoredRule['effect']
	readonly after?: StoredRuleKey
	readonly limit?: number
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

export class PermissionStorage {
	private writerEpoch?: number
	private activation?: Promise<Topology>

	constructor(private readonly handle: Handle) {}

	/** Re-establish the writer after startup or an ambiguous commit, before serving reads. */
	activate(): Promise<Topology> {
		if (this.activation) return this.activation
		this.writerEpoch = undefined
		this.activation = this.handle
			.run(async (db) => {
				const [state, groups] = await db.batch([
					db
						.update(policyState)
						.set({ writerEpoch: sql`${policyState.writerEpoch} + 1` })
						.where(eq(policyState.id, 1))
						.returning(stateFields()),
					db.select().from(permissionGroups).orderBy(asc(permissionGroups.groupId)),
				])
				const active = readState(state)
				this.writerEpoch = active.writerEpoch
				return { revision: active.revision, groups }
			})
			.finally(() => {
				this.activation = undefined
			})
		return this.activation
	}

	loadTopology(): Promise<Topology> {
		return this.handle.run(async (db) => {
			const [state, groups] = await db.batch([
				selectRevision(db),
				db.select().from(permissionGroups).orderBy(asc(permissionGroups.groupId)),
			])
			return { revision: readRevision(state), groups }
		})
	}

	private pin(revision: number): WriterState {
		if (this.writerEpoch === undefined)
			throw new StorageCommitUnknown(new Error('Permissions storage writer is inactive'))
		return { revision, writerEpoch: this.writerEpoch }
	}

	readSubject(input: {
		subjectKey: string
		definitionKey: string
		scopeKey: string
		patterns?: readonly string[]
		includeMemberships?: boolean
	}): Promise<{ revision: number; memberships: StoredMembership[]; rules: StoredRule[] }> {
		return this.handle.run(async (db) => {
			const { subjectKey, definitionKey, scopeKey, patterns = [] } = input
			const rules = chunks(patterns, READ_CHUNK).map((part) =>
				db
					.select(ruleFields(subjectRules))
					.from(subjectRules)
					.where(
						and(
							eq(subjectRules.subjectKey, subjectKey),
							eq(subjectRules.definitionKey, definitionKey),
							inArray(subjectRules.scopeKey, usedScopes(scopeKey)),
							inArray(subjectRules.pattern, part),
						),
					),
			)
			if (input.includeMemberships === false) {
				const [state, ...rows] = await db.batch([selectRevision(db), ...rules])
				return { revision: readRevision(state), memberships: [], rules: rows.flat() }
			}
			const [state, memberships, ...rows] = await db.batch([
				selectRevision(db),
				db
					.select()
					.from(permissionMembers)
					.where(
						and(
							eq(permissionMembers.subjectKey, subjectKey),
							inArray(permissionMembers.scopeKey, usedScopes(scopeKey)),
						),
					),
				...rules,
			])
			return { revision: readRevision(state), memberships, rules: rows.flat() }
		})
	}

	readGroupRules(input: {
		groupIds: readonly number[]
		definitionKey: string
		scopeKey: string
		patterns?: readonly string[]
		includeScopeIndex?: boolean
	}): Promise<{ revision: number; rules: StoredGroupRule[]; scopedGroupIds: number[] }> {
		return this.handle.run(async (db) => {
			const width = input.patterns ? READ_CHUNK / 2 : READ_CHUNK
			const ids = chunks(input.groupIds, width)
			const patternChunks = input.patterns ? chunks(input.patterns, width) : [undefined]
			const rules = ids.flatMap((part) =>
				patternChunks.map((patterns) =>
					db
						.select()
						.from(groupRules)
						.where(
							and(
								inArray(groupRules.groupId, part),
								eq(groupRules.definitionKey, input.definitionKey),
								inArray(groupRules.scopeKey, usedScopes(input.scopeKey)),
								patterns && inArray(groupRules.pattern, patterns),
							),
						),
				),
			)
			const scopeIndex = input.includeScopeIndex === false ? [] : ids
			const scoped = scopeIndex.map((part) =>
				db
					.select({ groupId: permissionGroups.groupId })
					.from(permissionGroups)
					.where(
						and(
							inArray(permissionGroups.groupId, part),
							exists(
								db
									.select({ one: sql`1` })
									.from(groupRules)
									.where(
										and(
											eq(groupRules.groupId, permissionGroups.groupId),
											eq(groupRules.definitionKey, input.definitionKey),
											gt(groupRules.scopeKey, ''),
										),
									),
							),
						),
					),
			)
			const [state, ...rows] = await db.batch([selectRevision(db), ...rules, ...scoped])
			return {
				revision: readRevision(state),
				rules: rows.slice(0, rules.length).flat() as StoredGroupRule[],
				scopedGroupIds: rows
					.slice(rules.length)
					.flat()
					.map(({ groupId }) => groupId),
			}
		})
	}

	listRules(
		owner: StoredRuleOwner,
		options: RulePage = {},
	): Promise<{ revision: number; items: StoredRule[] }> {
		return this.handle.run(async (db) => {
			const { table, matches } = ruleOwner(owner)
			const { definitionKey, scopeKey, patternPrefix, effect, after, limit = PAGE_SIZE } = options
			const items = db
				.select(ruleFields(table))
				.from(table)
				.where(
					and(
						matches,
						definitionKey === undefined ? undefined : eq(table.definitionKey, definitionKey),
						scopeKey === undefined ? undefined : eq(table.scopeKey, scopeKey),
						patternPrefix
							? sql`substr(${table.pattern}, 1, length(${patternPrefix})) = ${patternPrefix}`
							: undefined,
						effect === undefined ? undefined : eq(table.effect, effect),
						after &&
							sql`(${table.definitionKey}, ${table.scopeKey}, ${table.pattern})
					> (${after.definitionKey}, ${after.scopeKey}, ${after.pattern})`,
					),
				)
				.orderBy(asc(table.definitionKey), asc(table.scopeKey), asc(table.pattern))
				.limit(limit)
			const [state, page] = await db.batch([selectRevision(db), items])
			return { revision: readRevision(state), items: page }
		})
	}

	listSubjectGroups(
		subjectKey: string,
		scopeKey: string,
		afterGroupId?: number,
		limit = PAGE_SIZE,
	) {
		return this.handle.run(async (db) => {
			const [state, items] = await db.batch([
				selectRevision(db),
				db
					.select()
					.from(permissionMembers)
					.where(
						and(
							eq(permissionMembers.subjectKey, subjectKey),
							eq(permissionMembers.scopeKey, scopeKey),
							afterGroupId === undefined ? undefined : gt(permissionMembers.groupId, afterGroupId),
						),
					)
					.orderBy(asc(permissionMembers.groupId))
					.limit(limit),
			])
			return { revision: readRevision(state), items }
		})
	}

	listGroupMembers(
		groupId: number,
		after?: Pick<StoredMembership, 'subjectKey' | 'scopeKey'>,
		limit = PAGE_SIZE,
	) {
		return this.handle.run(async (db) => {
			const [state, items] = await db.batch([
				selectRevision(db),
				db
					.select()
					.from(permissionMembers)
					.where(
						and(
							eq(permissionMembers.groupId, groupId),
							after &&
								sql`(${permissionMembers.subjectKey}, ${permissionMembers.scopeKey})
						> (${after.subjectKey}, ${after.scopeKey})`,
						),
					)
					.orderBy(asc(permissionMembers.subjectKey), asc(permissionMembers.scopeKey))
					.limit(limit),
			])
			return { revision: readRevision(state), items }
		})
	}

	changeRules(
		owner: StoredRuleOwner,
		changes: readonly StoredRuleChange[],
		expectedRevision: number,
	) {
		const expected = this.pin(expectedRevision)
		return this.handle.run(async (db) => {
			const rule = ruleOwner(owner)
			const reads = chunks(changes, RULE_CHUNK).map((part) =>
				db
					.select(ruleFields(rule.table))
					.from(rule.table)
					.where(and(rule.matches, ruleKeysIn(rule.table, part))),
			)
			const [state, ...rows] = await db.batch([selectState(db), ...reads])
			requireWriter(state, expected)
			const existing = new Map(rows.flat().map((row) => [ruleKey(row), row.effect]))
			const sets: StoredRule[] = []
			const revokes: StoredRuleKey[] = []
			for (const change of changes) {
				const storedEffect = existing.get(ruleKey(change))
				if (change.kind === 'set' && storedEffect !== change.effect) sets.push(change)
				if (change.kind === 'revoke' && storedEffect !== undefined) revokes.push(change)
			}
			const fence = writeFence(expected)
			const deletes = chunks(revokes, RULE_CHUNK).map((part) =>
				db.delete(rule.table).where(and(rule.matches, ruleKeysIn(rule.table, part), fence)),
			)
			const inserts = chunks(sets, RULE_CHUNK).map((part) => writeRules(db, rule, part, fence))
			return writeResult(await commit(db, expected, [...deletes, ...inserts]))
		})
	}

	createGroup(group: Omit<StoredGroup, 'groupId'>, expectedRevision: number) {
		const expected = this.pin(expectedRevision)
		return this.handle.run(async (db) => {
			const insert = db
				.insert(permissionGroups)
				.select(sql`
				select null, ${group.name}, ${group.parentGroupId}, ${group.rank}
				where ${writeFence(expected)}
			`)
				.returning({ groupId: permissionGroups.groupId })
			const result = await commit(db, expected, [insert])
			const created = (result.results[0] as { groupId: number }[] | undefined)?.[0]
			if (!created || !Number.isSafeInteger(created.groupId) || created.groupId < 1)
				throw new StorageCommitUnknown(new Error('Missing created group from SQLite'))
			return { ...writeResult(result), groupId: created.groupId }
		})
	}

	updateGroup(group: StoredGroup, expectedRevision: number) {
		const expected = this.pin(expectedRevision)
		return this.handle.run(async (db) => {
			const target = eq(permissionGroups.groupId, group.groupId)
			const [state, current] = await db.batch([
				selectState(db),
				db.select().from(permissionGroups).where(target),
			])
			requireWriter(state, expected)
			const old = current[0]
			if (!old) throw new Error('Permissions group disappeared during update')
			const { name, parentGroupId, rank } = group
			if (name === old.name && parentGroupId === old.parentGroupId && rank === old.rank)
				return { revision: expectedRevision, changed: false }
			const update = db
				.update(permissionGroups)
				.set({ name, parentGroupId, rank })
				.where(and(target, writeFence(expected)))
			return writeResult(await commit(db, expected, [update]))
		})
	}

	deleteGroup(groupId: number, expectedRevision: number) {
		if (groupId === DEFAULT_GROUP_ID)
			throw new TypeError('The default Permissions group cannot be deleted')
		const expected = this.pin(expectedRevision)
		return this.handle.run(async (db) => {
			const target = eq(permissionGroups.groupId, groupId)
			const [state, current] = await db.batch([
				selectState(db),
				db.select().from(permissionGroups).where(target),
			])
			requireWriter(state, expected)
			const old = current[0]
			if (!old) return { revision: expectedRevision, changed: false }
			const fence = writeFence(expected)
			const reparent = db
				.update(permissionGroups)
				.set({ parentGroupId: old.parentGroupId })
				.where(and(eq(permissionGroups.parentGroupId, groupId), fence))
			return writeResult(
				await commit(db, expected, [
					reparent,
					db.delete(permissionGroups).where(and(target, fence)),
				]),
			)
		})
	}

	addMember(binding: StoredMembership, expectedRevision: number) {
		return this.changeMember(binding, expectedRevision, true)
	}

	removeMember(binding: StoredMembership, expectedRevision: number) {
		return this.changeMember(binding, expectedRevision, false)
	}

	private changeMember(binding: StoredMembership, expectedRevision: number, add: boolean) {
		const expected = this.pin(expectedRevision)
		return this.handle.run(async (db) => {
			const target = and(
				memberScope(binding.subjectKey, binding.scopeKey),
				eq(permissionMembers.groupId, binding.groupId),
			)
			const [state, current] = await db.batch([
				selectState(db),
				db.select({ groupId: permissionMembers.groupId }).from(permissionMembers).where(target),
			])
			requireWriter(state, expected)
			if (add === current.length > 0) return { revision: expectedRevision, changed: false }
			const fence = writeFence(expected)
			const change = add
				? insertMembers(db, binding.subjectKey, binding.scopeKey, [binding.groupId], fence)
				: db.delete(permissionMembers).where(and(target, fence))
			return writeResult(await commit(db, expected, [change]))
		})
	}

	replaceSubjectGroups(
		subjectKey: string,
		scopeKey: string,
		groupIds: readonly number[],
		expectedRevision: number,
	) {
		const expected = this.pin(expectedRevision)
		return this.handle.run(async (db) => {
			const target = memberScope(subjectKey, scopeKey)
			const [state, current] = await db.batch([
				selectState(db),
				db.select({ groupId: permissionMembers.groupId }).from(permissionMembers).where(target),
			])
			requireWriter(state, expected)
			const desired = new Set(groupIds)
			const existing = new Set(current.map(({ groupId }) => groupId))
			const remove = [...existing].filter((id) => !desired.has(id))
			const insert = [...desired].filter((id) => !existing.has(id))
			const fence = writeFence(expected)
			const deletes = chunks(remove, READ_CHUNK).map((part) =>
				db
					.delete(permissionMembers)
					.where(and(target, inArray(permissionMembers.groupId, part), fence)),
			)
			const inserts = chunks(insert, READ_CHUNK).map((part) =>
				insertMembers(db, subjectKey, scopeKey, part, fence),
			)
			return writeResult(await commit(db, expected, [...deletes, ...inserts]))
		})
	}

	clearSubjectPolicy(subjectKey: string, expectedRevision: number) {
		const expected = this.pin(expectedRevision)
		return this.handle.run(async (db) => {
			const direct = eq(subjectRules.subjectKey, subjectKey)
			const binding = eq(permissionMembers.subjectKey, subjectKey)
			const [state, rules, memberships] = await db.batch([
				selectState(db),
				db
					.select({ found: sql`1` })
					.from(subjectRules)
					.where(direct)
					.limit(1),
				db
					.select({ found: sql`1` })
					.from(permissionMembers)
					.where(binding)
					.limit(1),
			])
			requireWriter(state, expected)
			const fence = writeFence(expected)
			const writes: Statement[] = []
			if (rules.length > 0) writes.push(db.delete(subjectRules).where(and(direct, fence)))
			if (memberships.length > 0)
				writes.push(db.delete(permissionMembers).where(and(binding, fence)))
			return writeResult(await commit(db, expected, writes))
		})
	}
}

function ruleOwner(owner: StoredRuleOwner) {
	return owner.kind === 'group'
		? {
				table: groupRules,
				ownerColumn: groupRules.groupId,
				value: owner.groupId,
				matches: eq(groupRules.groupId, owner.groupId),
			}
		: {
				table: subjectRules,
				ownerColumn: subjectRules.subjectKey,
				value: owner.subjectKey,
				matches: eq(subjectRules.subjectKey, owner.subjectKey),
			}
}

function ruleFields(table: typeof groupRules | typeof subjectRules) {
	return {
		definitionKey: table.definitionKey,
		scopeKey: table.scopeKey,
		pattern: table.pattern,
		effect: table.effect,
	}
}

function ruleKeysIn(
	table: typeof groupRules | typeof subjectRules,
	rules: readonly StoredRuleKey[],
) {
	const values = sql.join(
		rules.map((rule) => sql`(${rule.definitionKey}, ${rule.scopeKey}, ${rule.pattern})`),
		sql`, `,
	)
	return sql`(${table.definitionKey}, ${table.scopeKey}, ${table.pattern}) in (values ${values})`
}

function writeRules(
	db: Database,
	rule: ReturnType<typeof ruleOwner>,
	rules: readonly StoredRule[],
	fence: SQL,
) {
	const { table, ownerColumn, value } = rule
	return db
		.insert(table)
		.select(sql`with requested(definition_key, scope_key, pattern, effect) as (values ${sql.join(
			rules.map(
				(row) => sql`(${row.definitionKey}, ${row.scopeKey}, ${row.pattern}, ${row.effect})`,
			),
			sql`, `,
		)})
		select ${value}, definition_key, scope_key, pattern, effect from requested where ${fence}`)
		.onConflictDoUpdate({
			target: [ownerColumn, table.definitionKey, table.scopeKey, table.pattern],
			set: { effect: sql`excluded.${sql.identifier(table.effect.name)}` },
		})
}

function insertMembers(
	db: Database,
	subjectKey: string,
	scopeKey: string,
	groupIds: readonly number[],
	fence: SQL,
) {
	return db.insert(permissionMembers).select(sql`
		with requested(group_id) as (values ${sql.join(
			groupIds.map((groupId) => sql`(${groupId})`),
			sql`, `,
		)})
		select ${subjectKey}, ${scopeKey}, group_id from requested where ${fence}
	`)
}

function memberScope(subjectKey: string, scopeKey: string) {
	return and(eq(permissionMembers.subjectKey, subjectKey), eq(permissionMembers.scopeKey, scopeKey))
}

function ruleKey(rule: StoredRuleKey) {
	return JSON.stringify([rule.definitionKey, rule.scopeKey, rule.pattern])
}

function usedScopes(scopeKey: string): string[] {
	return scopeKey ? ['', scopeKey] : ['']
}

function chunks<T>(values: readonly T[], width: number): T[][] {
	const parts: T[][] = []
	for (let offset = 0; offset < values.length; offset += width)
		parts.push(values.slice(offset, offset + width))
	return parts
}

function selectRevision(db: Database) {
	return db
		.select({ revision: policyState.revision })
		.from(policyState)
		.where(eq(policyState.id, 1))
}

function stateFields() {
	return { revision: policyState.revision, writerEpoch: policyState.writerEpoch }
}

function selectState(db: Database) {
	return db.select(stateFields()).from(policyState).where(eq(policyState.id, 1))
}

function readRevision(rows: readonly { revision: number }[]) {
	const revision = rows[0]?.revision
	if (!Number.isSafeInteger(revision) || revision < 0)
		throw new Error('Permissions database does not contain a valid revision')
	return revision
}

function readState(rows: readonly WriterState[]): WriterState {
	const revision = readRevision(rows)
	const { writerEpoch } = rows[0]!
	if (!Number.isSafeInteger(writerEpoch) || writerEpoch < 0)
		throw new Error('Permissions database does not contain a valid writer epoch')
	return { revision, writerEpoch }
}

function requireEpoch(current: WriterState, expected: WriterState) {
	if (current.writerEpoch !== expected.writerEpoch)
		throw new StorageCommitUnknown(new Error('Permissions storage writer was replaced'))
}

function requireWriter(state: readonly WriterState[], expected: WriterState) {
	const current = readState(state)
	requireEpoch(current, expected)
	if (current.revision !== expected.revision) throw new StorageRevisionConflict(current.revision)
}

function writerMatches(expected: WriterState) {
	return and(
		eq(policyState.id, 1),
		eq(policyState.revision, expected.revision),
		eq(policyState.writerEpoch, expected.writerEpoch),
	)
}

function writeFence(expected: WriterState) {
	return sql`exists (select 1 from ${policyState} where ${writerMatches(expected)})`
}

async function commit(db: Database, expected: WriterState, writes: readonly Statement[]) {
	const [first, ...rest] = writes
	if (!first) return { revision: expected.revision, changed: false, results: [] as unknown[] }
	const bump = db
		.update(policyState)
		.set({ revision: sql`${policyState.revision} + 1` })
		.where(writerMatches(expected))
		.returning({ revision: policyState.revision })
	let results: readonly unknown[]
	try {
		results = await db.batch([first, ...rest, bump, selectState(db)])
	} catch (cause) {
		// Native SQLite reports constraint failures after aborting the batch. Transport
		// and other ambiguous failures cannot promise whether the change was published.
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
	requireEpoch(current, expected)
	if (updated?.revision === expected.revision + 1 && current.revision === updated.revision)
		return { revision: current.revision, changed: true, results: results.slice(0, -2) }
	if (updated || current.revision === expected.revision)
		throw new StorageCommitUnknown(new Error('SQLite returned an inconsistent commit result'))
	throw new StorageRevisionConflict(current.revision)
}

function writeResult({ revision, changed }: { revision: number; changed: boolean }) {
	return { revision, changed }
}

function isConstraintError(cause: unknown): boolean {
	if (!(cause instanceof Error)) return false
	if (
		'code' in cause &&
		typeof cause.code === 'string' &&
		cause.code.startsWith('SQLITE_CONSTRAINT')
	)
		return true
	return (
		cause.cause instanceof Error &&
		'code' in cause.cause &&
		typeof cause.cause.code === 'string' &&
		cause.cause.code.startsWith('SQLITE_CONSTRAINT')
	)
}
