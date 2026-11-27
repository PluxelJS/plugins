import { parsePluginDefinitionReference } from '@pluxel/core'
import { Result } from '@pluxel/core/better-result'
import { PermissionCache, PermissionReadQueue, abortable } from './cache.ts'
import {
	PermissionCatalog,
	type PermissionDefinition,
	type RegisteredAction,
	type Registration,
} from './catalog.ts'
import type {
	PermissionDecisionSource,
	PermissionDecisionStep,
	PermissionEditReceipt,
	PermissionEditResult,
	PermissionExplanation,
	PermissionGroupSource,
	PermissionRule,
	PermissionRuleOwner,
} from './contracts.ts'
import { DEFAULT_GROUP_ID } from './database.ts'
import {
	compileGroup,
	groupLineage,
	indexGroupRules,
	indexRuleLayer,
	matchIndexedRule,
	orderedGroups,
	readGroupBits,
	type ApplicableGroup,
	type GroupBits,
} from './engine.ts'
import {
	StorageCommitUnknown,
	StorageRevisionConflict,
	type PermissionStorage,
	type StoredGroup,
	type StoredGroupRule,
	type StoredRule,
} from './storage.ts'

export interface RequestKeys {
	readonly subjectKey: string
	readonly scopeKey: string
	readonly signal?: AbortSignal
}

export interface PolicySnapshot {
	readonly revision: number
	readonly groups: ReadonlyMap<number, StoredGroup>
	readonly children: ReadonlyMap<number, readonly number[]>
}

interface WriteResult<T extends PermissionEditReceipt> {
	readonly receipt: T
	readonly changed: boolean
	readonly groups?: readonly StoredGroup[]
	readonly invalidate?: () => void
}

interface SubjectDirect {
	readonly scopes: Map<string, Map<number, StoredRule | null>>
	count: number
	weight: number
}

function directRuleWeight(rule: StoredRule | null): number {
	return rule ? 72 + (rule.pattern.length + rule.scopeKey.length) * 2 : 24
}

interface GroupScopes {
	readonly allScopes?: GroupBits
	readonly scoped: ReadonlyMap<string, GroupBits>
}

const staleRead = new Error('Permission snapshot changed while reading')
const TRACE_LIMIT = 32
const MAX_ACTIONS_PER_COMPILE = 262_144

export class InvalidPolicy extends Error {
	constructor(
		readonly field: string,
		message: string,
	) {
		super(message)
	}
}

function snapshot(revision: number, rows: readonly StoredGroup[]): PolicySnapshot {
	const groups = new Map(rows.map((group) => [group.groupId, group]))
	if (!groups.has(DEFAULT_GROUP_ID)) throw new Error('Permissions database lacks its default group')
	const children = new Map<number, number[]>()
	const validated = new Set<number>()
	for (const group of rows) {
		const parent = group.parentGroupId
		if (parent !== null) {
			let siblings = children.get(parent)
			if (!siblings) children.set(parent, (siblings = []))
			siblings.push(group.groupId)
		}
		const path = new Set<number>()
		let current: number | null = group.groupId
		while (current !== null && !validated.has(current)) {
			if (path.has(current)) throw new Error('Permissions group inheritance contains a cycle')
			const entry: StoredGroup | undefined = groups.get(current)
			if (!entry) throw new Error('Permissions group inheritance has a missing parent')
			path.add(current)
			current = entry.parentGroupId
		}
		for (const id of path) validated.add(id)
	}
	return { revision, groups, children }
}

export function impactedGroups(view: PolicySnapshot, root: number): Set<number> {
	const ids = new Set([root])
	for (const id of ids) {
		for (const child of view.children.get(id) ?? []) ids.add(child)
	}
	return ids
}

export function publicRule(owner: PermissionRuleOwner, rule: StoredRule): PermissionRule {
	return {
		owner,
		definition: parsePluginDefinitionReference(rule.definitionKey),
		pattern: rule.pattern,
		...(rule.scopeKey ? { scopeKey: rule.scopeKey } : {}),
		effect: rule.effect,
	}
}

function groupSource(group: ApplicableGroup): PermissionGroupSource {
	return {
		groupId: group.groupId,
		rank: group.rank,
		...(group.bindingScopeKey ? { bindingScopeKey: group.bindingScopeKey } : {}),
		implicit: group.implicit,
	}
}

function byGroup(rules: readonly StoredGroupRule[]): Map<number, StoredGroupRule[]> {
	const byId = new Map<number, StoredGroupRule[]>()
	for (const rule of rules) {
		let records = byId.get(rule.groupId)
		if (!records) byId.set(rule.groupId, (records = []))
		records.push(rule)
	}
	return byId
}

export class PermissionRuntime {
	private readonly members = new PermissionCache<string, string, readonly ApplicableGroup[]>(
		8192,
		4 * 1024 ** 2,
	)
	private readonly direct = new PermissionCache<PermissionDefinition, string, SubjectDirect>(
		8192,
		4 * 1024 ** 2,
	)
	private readonly programs = new PermissionCache<PermissionDefinition, number, GroupScopes>(
		4096,
		8 * 1024 ** 2,
	)
	private readonly subjectLoads = new Map<string, Promise<SubjectFacts>>()
	private readonly groupLoads = new Map<string, Promise<ReadonlyMap<number, GroupBits>>>()
	private readonly reads = new PermissionReadQueue()
	private view?: PolicySnapshot
	private opening?: Promise<PolicySnapshot>
	private active = true
	private writes = Promise.resolve()
	private pendingWrites = 0

	readonly catalog = new PermissionCatalog((definition) => {
		this.programs.delete(definition)
		// An inactive definition's pattern IDs are reclaimed with its directory.
		if (!definition.activeCount) this.direct.delete(definition)
	})

	constructor(readonly storage: PermissionStorage) {}

	current(): PolicySnapshot | Promise<PolicySnapshot> {
		this.assertActive()
		if (this.view) return this.view
		if (!this.opening) {
			this.opening = this.reads
				.run(() => this.storage.activate())
				.then(({ revision, groups }) => {
					this.assertActive()
					const recovered = snapshot(revision, groups)
					return (this.view = recovered)
				})
				.finally(() => {
					this.opening = undefined
				})
		}
		return this.opening
	}

	stop(): void {
		this.active = false
		this.reads.close()
		this.clearCaches()
	}

	check(registration: Registration, request: RequestKeys): boolean | Promise<boolean> {
		this.assertActive()
		if (!registration.active) return false
		if (this.view) {
			const hot = this.checkLoaded(registration.definition, registration.action, request)
			if (hot !== undefined) return hot
		}
		return abortable(this.checkCold(registration, request), request.signal)
	}

	async explain(
		definitionKey: string,
		actionName: string,
		request: RequestKeys,
	): Promise<PermissionExplanation> {
		return abortable(
			this.stable(async (view) => {
				const catalogRevision = this.catalog.revision
				const definition = this.catalog.definitions.get(definitionKey)
				const action = definition?.actions.get(actionName)
				if (!definition || !action?.registrations) {
					return {
						effect: 'deny',
						source: { kind: 'undeclared-action' },
						steps: [],
						truncated: false,
						policyRevision: view.revision,
						catalogRevision,
					}
				}
				const definitionRevision = definition.revision
				const facts = await this.loadSubject(view, definition, action, request)
				const steps: PermissionDecisionStep[] = [
					{ kind: 'subject', outcome: facts.direct?.effect ?? 'unset' },
				]
				let effect = action.defaultEffect
				let source: PermissionDecisionSource = { kind: 'declared-default' }
				let total = 1
				if (facts.direct) {
					effect = facts.direct.effect
					source = {
						kind: 'subject-rule',
						rule: publicRule({ kind: 'subject', subjectKey: request.subjectKey }, facts.direct),
					}
					total += facts.groups?.length ?? 0
					for (const group of facts.groups?.slice(0, TRACE_LIMIT - 1) ?? [])
						steps.push({ kind: 'group', group: groupSource(group), outcome: 'not-checked' })
				} else {
					const groups = facts.groups ?? []
					total += groups.length
					const lineages = this.lineages(view, groups)
					const found = await this.readRules(
						view,
						definition,
						definitionRevision,
						request.scopeKey,
						lineages,
						action.patterns,
					)
					for (const group of groups) {
						const lineage = lineages.get(group.groupId)!
						const rule: StoredGroupRule | undefined =
							source.kind === 'declared-default'
								? matchIndexedRule(
										indexGroupRules(lineage, found.rules, request.scopeKey),
										action.patterns,
									)
								: undefined
						if (steps.length < TRACE_LIMIT)
							steps.push({
								kind: 'group',
								group: groupSource(group),
								outcome:
									rule?.effect ?? (source.kind === 'declared-default' ? 'unset' : 'not-checked'),
							})
						if (rule) {
							effect = rule.effect
							source = {
								kind: 'group-rule',
								rule: publicRule({ kind: 'group', groupId: rule.groupId }, rule),
								group: groupSource(group),
								inheritance: lineage.slice(0, lineage.indexOf(rule.groupId) + 1),
							}
						}
					}
				}
				if (this.catalog.revision !== catalogRevision || this.view !== view) throw staleRead
				return {
					effect,
					source,
					steps,
					truncated: total > steps.length,
					policyRevision: view.revision,
					catalogRevision,
				}
			}, request.signal),
			request.signal,
		)
	}

	async mutate<T extends PermissionEditReceipt>(
		expectedRevision: number,
		write: (view: PolicySnapshot) => Promise<WriteResult<T>>,
	): Promise<PermissionEditResult<T>> {
		this.assertActive()
		if (this.pendingWrites >= 128) throw new Error('Permissions write queue is full')
		this.pendingWrites++
		const pending = this.writes.then(async () => {
			const view = await this.current()
			if (expectedRevision !== view.revision) {
				return Result.err({
					code: 'REVISION_CONFLICT',
					message: 'Permissions policy has changed',
					currentRevision: view.revision,
				} as const)
			}
			try {
				const result = await write(view)
				if (result.changed) {
					try {
						result.invalidate?.()
						this.view = result.groups
							? snapshot(result.receipt.policyRevision, result.groups)
							: { ...view, revision: result.receipt.policyRevision }
					} catch (error) {
						this.reset()
						throw error
					}
				}
				return Result.ok(result.receipt)
			} catch (error) {
				if (error instanceof InvalidPolicy)
					return Result.err({
						code: 'INVALID_POLICY',
						field: error.field,
						message: error.message,
					} as const)
				if (error instanceof StorageRevisionConflict) {
					if (error.currentRevision !== view.revision) this.reset()
					return Result.err({
						code: 'REVISION_CONFLICT',
						message: error.message,
						currentRevision: error.currentRevision,
					} as const)
				}
				if (error instanceof StorageCommitUnknown) {
					this.reset()
					return Result.err({
						code: 'COMMIT_UNKNOWN',
						message:
							'Permissions storage could not confirm the commit. Read current policy before retrying.',
					} as const)
				}
				throw error
			}
		})
		this.writes = pending.then(
			() => undefined,
			() => undefined,
		)
		try {
			return await pending
		} finally {
			this.pendingWrites--
		}
	}

	invalidateMembers(subjectKey: string, scopeKey = ''): void {
		if (scopeKey) this.members.deleteKey(subjectKey, scopeKey)
		else this.members.delete(subjectKey)
	}

	invalidateMembershipOrdering(groupId: number): void {
		this.members.deleteWhere((_subject, _scope, groups) =>
			groups.some((group) => group.groupId === groupId),
		)
	}

	invalidateDirect(subjectKey: string, definitionKey?: string, scopeKey = ''): void {
		if (!definitionKey) {
			this.direct.deleteWhere((_definition, subject) => subject === subjectKey)
			return
		}
		const definition = this.catalog.definitions.get(definitionKey)
		if (!definition) return
		if (!scopeKey) {
			this.direct.deleteKey(definition, subjectKey)
			return
		}
		const entry = this.direct.get(definition, subjectKey)
		const matches = entry?.scopes.get(scopeKey)
		if (!entry || !matches) return
		entry.scopes.delete(scopeKey)
		entry.count -= matches.size
		if (entry.count === 0) {
			this.direct.deleteKey(definition, subjectKey)
			return
		}
		entry.weight -= 64 + scopeKey.length * 2
		for (const rule of matches.values()) entry.weight -= directRuleWeight(rule)
		this.direct.set(definition, subjectKey, entry, entry.weight)
	}

	invalidatePrograms(groups: ReadonlySet<number>, definitionKey?: string, scopeKey = ''): void {
		if (!scopeKey) {
			this.programs.deleteWhere(
				(definition, groupId) =>
					groups.has(groupId) && (!definitionKey || definition.key === definitionKey),
			)
			return
		}
		// A newly authored exact rule also invalidates a previously verified global-only alias.
		const definition = definitionKey ? this.catalog.definitions.get(definitionKey) : undefined
		if (!definition) return
		for (const groupId of groups) {
			const previous = this.programs.get(definition, groupId)
			if (!previous) continue
			const scoped = new Map(previous.scoped)
			scoped.delete(scopeKey)
			if (previous.allScopes) scoped.set('', previous.allScopes)
			this.retainPrograms(definition, groupId, { scoped })
		}
	}

	listRead<T>(read: () => Promise<T>): Promise<T> {
		return this.reads.run(read)
	}

	private checkLoaded(
		definition: PermissionDefinition,
		action: RegisteredAction,
		request: RequestKeys,
	): boolean | undefined {
		const direct = this.direct
			.get(definition, request.subjectKey)
			?.scopes.get(request.scopeKey)
			?.get(action.id)
		if (direct === undefined) return undefined
		if (direct) return direct.effect === 'allow'
		const groups = this.members.get(request.subjectKey, request.scopeKey)
		if (!groups) return undefined
		for (const group of groups) {
			const bits = this.bits(definition, group.groupId, request.scopeKey)
			if (!bits) return undefined
			const effect = readGroupBits(bits, action.id)
			if (effect) return effect === 'allow'
		}
		return action.defaultEffect === 'allow'
	}

	private checkCold(registration: Registration, request: RequestKeys): Promise<boolean> {
		const { definition, action } = registration
		return this.stable(async (view) => {
			if (!registration.active) return false
			const definitionRevision = definition.revision
			const facts = await this.loadSubject(view, definition, action, request)
			this.assertCurrent(view, definition, definitionRevision)
			if (!registration.active) return false
			if (facts.direct) return facts.direct.effect === 'allow'
			const groups = facts.groups ?? []
			const missing: ApplicableGroup[] = []
			const ready = new Map<number, GroupBits>()
			for (const group of groups) {
				const bits = this.bits(definition, group.groupId, request.scopeKey)
				if (!bits) missing.push(group)
				else {
					ready.set(group.groupId, bits)
					if (readGroupBits(bits, action.id)) break
				}
			}
			let fallback:
				| {
						rules: ReadonlyMap<number, readonly StoredGroupRule[]>
						lineages: ReadonlyMap<number, number[]>
				  }
				| undefined
			if (definition.capacity * missing.length > MAX_ACTIONS_PER_COMPILE) {
				const lineages = this.lineages(view, missing)
				const { rules } = await this.readRules(
					view,
					definition,
					definitionRevision,
					request.scopeKey,
					lineages,
					action.patterns,
				)
				this.assertCurrent(view, definition, definitionRevision)
				fallback = { rules, lineages }
			} else if (missing.length > 0) {
				await this.fillGroups(
					view,
					definition,
					definitionRevision,
					request.scopeKey,
					missing,
					ready,
				)
				this.assertCurrent(view, definition, definitionRevision)
			}
			if (!registration.active) return false
			for (const group of groups) {
				const bits = ready.get(group.groupId)
				const effect = bits
					? readGroupBits(bits, action.id)
					: matchIndexedRule(
							indexGroupRules(
								fallback!.lineages.get(group.groupId)!,
								fallback!.rules,
								request.scopeKey,
							),
							action.patterns,
						)?.effect
				if (effect) return effect === 'allow'
			}
			return action.defaultEffect === 'allow'
		}, request.signal)
	}

	private loadSubject(
		view: PolicySnapshot,
		definition: PermissionDefinition,
		action: RegisteredAction,
		{ subjectKey, scopeKey }: RequestKeys,
	): Promise<SubjectFacts> | SubjectFacts {
		const direct = this.direct.get(definition, subjectKey)?.scopes.get(scopeKey)?.get(action.id)
		const groups = this.members.get(subjectKey, scopeKey)
		if (direct !== undefined && groups) return { direct, groups }
		const definitionRevision = definition.revision
		const pendingKey = JSON.stringify([
			view.revision,
			definition.instanceId,
			definitionRevision,
			subjectKey,
			scopeKey,
			action.id,
		])
		const pending = this.subjectLoads.get(pendingKey)
		if (pending) return pending
		const load = this.reads
			.run(() =>
				this.storage.readSubject({
					subjectKey,
					definitionKey: definition.key,
					scopeKey,
					patterns: direct === undefined ? action.patterns : undefined,
					includeMemberships: !groups,
				}),
			)
			.then(async (result) => {
				await this.acceptRead(view, result.revision, definition, definitionRevision)
				this.assertCurrent(view, definition, definitionRevision)
				const resolved =
					direct !== undefined
						? direct
						: (matchIndexedRule(
								indexRuleLayer(result.rules, scopeKey, (pattern) =>
									definition.patternIds.get(pattern),
								),
								action.patternIds,
							) ?? null)
				if (direct === undefined)
					this.retainDirect(subjectKey, definition, scopeKey, action.id, resolved)
				const applicable =
					groups ?? orderedGroups(result.memberships, view.groups, scopeKey, DEFAULT_GROUP_ID)
				if (!groups)
					this.members.set(
						subjectKey,
						scopeKey,
						applicable,
						96 + (subjectKey.length + scopeKey.length) * 2 + applicable.length * 48,
					)
				return { direct: resolved, groups: applicable }
			})
			.finally(() => {
				this.subjectLoads.delete(pendingKey)
			})
		this.subjectLoads.set(pendingKey, load)
		return load
	}

	private retainDirect(
		subjectKey: string,
		definition: PermissionDefinition,
		scopeKey: string,
		actionId: number,
		rule: StoredRule | null,
	): void {
		let entry = this.direct.get(definition, subjectKey)
		if (!entry || entry.count >= 64) {
			entry = { scopes: new Map(), count: 0, weight: 128 + subjectKey.length * 2 }
		}
		let matches = entry.scopes.get(scopeKey)
		if (!matches) {
			entry.scopes.set(scopeKey, (matches = new Map()))
			entry.weight += 64 + scopeKey.length * 2
		}
		if (matches.has(actionId)) return
		matches.set(actionId, rule)
		entry.count++
		entry.weight += directRuleWeight(rule)
		this.direct.set(definition, subjectKey, entry, entry.weight)
	}

	private bits(
		definition: PermissionDefinition,
		groupId: number,
		scopeKey: string,
	): GroupBits | undefined {
		const programs = this.programs.get(definition, groupId)
		return programs?.allScopes ?? programs?.scoped.get(scopeKey)
	}

	private async fillGroups(
		view: PolicySnapshot,
		definition: PermissionDefinition,
		definitionRevision: number,
		scopeKey: string,
		groups: readonly ApplicableGroup[],
		ready: Map<number, GroupBits>,
	): Promise<void> {
		const queue: { group: ApplicableGroup; key: string }[] = []
		const waiting = new Map<number, Promise<ReadonlyMap<number, GroupBits>>>()
		for (const group of groups) {
			const key = JSON.stringify([
				view.revision,
				definition.instanceId,
				definitionRevision,
				scopeKey,
				group.groupId,
			])
			const pending = this.groupLoads.get(key)
			if (pending) waiting.set(group.groupId, pending)
			else queue.push({ group, key })
		}
		if (queue.length > 0) {
			const lineages = this.lineages(
				view,
				queue.map(({ group }) => group),
			)
			const load = this.readRules(view, definition, definitionRevision, scopeKey, lineages)
				.then(({ rules, scoped }) => {
					this.assertCurrent(view, definition, definitionRevision)
					const loaded = new Map<number, GroupBits>()
					for (const [groupId, lineage] of lineages) {
						const index = indexGroupRules(lineage, rules, scopeKey)
						const previous = this.programs.get(definition, groupId)
						const global = index.local.size === 0 ? previous?.scoped.get('') : undefined
						const bits =
							global ?? compileGroup(index, definition.activeActions(), definition.capacity)
						loaded.set(groupId, bits)
						if (lineage.every((ancestor) => !scoped.has(ancestor))) {
							this.retainPrograms(definition, groupId, { allScopes: bits, scoped: new Map() })
						} else {
							const specializations = new Map(previous?.scoped)
							if (specializations.size >= 16) {
								const first = specializations.keys().next().value
								if (first !== undefined) specializations.delete(first)
							}
							if (index.local.size === 0) specializations.set('', bits)
							specializations.set(scopeKey, bits)
							this.retainPrograms(definition, groupId, { scoped: specializations })
						}
					}
					return loaded
				})
				.finally(() => {
					for (const { key } of queue) this.groupLoads.delete(key)
				})
			for (const { group, key } of queue) {
				this.groupLoads.set(key, load)
				waiting.set(group.groupId, load)
			}
		}
		// Multiple groups may share one load. Wait once per distinct batch.
		const completed = new Map<
			Promise<ReadonlyMap<number, GroupBits>>,
			ReadonlyMap<number, GroupBits>
		>()
		const batches = [...new Set(waiting.values())]
		const results = await Promise.all(batches)
		for (let i = 0; i < batches.length; i++) completed.set(batches[i], results[i])
		for (const [id, wait] of waiting) ready.set(id, completed.get(wait)!.get(id)!)
	}

	private retainPrograms(
		definition: PermissionDefinition,
		groupId: number,
		programs: GroupScopes,
	): void {
		let weight = programs.allScopes
			? 160 + programs.allScopes.allow.byteLength + programs.allScopes.deny.byteLength
			: 160
		for (const [key, bits] of programs.scoped)
			weight += 72 + key.length * 2 + bits.allow.byteLength + bits.deny.byteLength
		this.programs.set(definition, groupId, programs, weight)
	}

	private lineages(
		view: PolicySnapshot,
		groups: readonly ApplicableGroup[],
	): Map<number, number[]> {
		return new Map(groups.map(({ groupId }) => [groupId, groupLineage(groupId, view.groups)]))
	}

	private async readRules(
		view: PolicySnapshot,
		definition: PermissionDefinition,
		definitionRevision: number,
		scopeKey: string,
		lineages: ReadonlyMap<number, readonly number[]>,
		patterns?: readonly string[],
	) {
		const groupIds = new Set<number>()
		for (const lineage of lineages.values()) for (const id of lineage) groupIds.add(id)
		const result = await this.reads.run(() =>
			this.storage.readGroupRules({
				groupIds: [...groupIds],
				definitionKey: definition.key,
				scopeKey,
				patterns,
				includeScopeIndex: patterns === undefined,
			}),
		)
		await this.acceptRead(view, result.revision, definition, definitionRevision)
		return { rules: byGroup(result.rules), scoped: new Set(result.scopedGroupIds) }
	}

	private async acceptRead(
		view: PolicySnapshot,
		revision: number,
		definition: PermissionDefinition,
		definitionRevision: number,
	) {
		if (revision !== view.revision && this.pendingWrites) await this.writes
		this.assertCurrent(view, definition, definitionRevision)
		if (revision !== view.revision) {
			this.reset()
			throw new Error('Permissions storage revision changed outside the active policy snapshot')
		}
	}

	private assertCurrent(view: PolicySnapshot, definition: PermissionDefinition, revision: number) {
		this.assertActive()
		if (this.view !== view || definition.revision !== revision) throw staleRead
	}

	private async stable<T>(
		read: (view: PolicySnapshot) => Promise<T>,
		signal: AbortSignal | undefined,
	): Promise<T> {
		for (let attempt = 0; attempt < 4; attempt++) {
			signal?.throwIfAborted()
			try {
				return await read(await this.current())
			} catch (error) {
				if (error !== staleRead) throw error
			}
		}
		throw new Error('Permissions changed repeatedly during the check')
	}

	private assertActive() {
		if (!this.active) throw new Error('Permissions generation has stopped')
	}

	private clearCaches(): void {
		this.members.clear()
		this.direct.clear()
		this.programs.clear()
	}

	private reset(): void {
		this.view = undefined
		this.clearCaches()
	}
}

interface SubjectFacts {
	readonly direct: StoredRule | null
	readonly groups?: readonly ApplicableGroup[]
}
