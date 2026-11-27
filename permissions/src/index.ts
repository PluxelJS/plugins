import { BasePlugin, Plugin, defineServiceRef } from '@pluxel/core'
import { Sqlite } from '@pluxel/services/sqlite'
import type { Workbench } from '@pluxel/workbench'
import { PermissionsConfig } from './config.ts'
import type {
	PermissionActionPage,
	PermissionActionQuery,
	PermissionAddress,
	PermissionEditReceipt,
	PermissionEditResult,
	PermissionEffect,
	PermissionExplanation,
	PermissionGroup,
	PermissionGroupBinding,
	PermissionGroupCreate,
	PermissionGroupEdit,
	PermissionHandle,
	PermissionMembership,
	PermissionPage,
	PermissionRequest,
	PermissionRule,
	PermissionRuleChange,
	PermissionRuleKey,
	PermissionRuleOwner,
	PermissionRuleQuery,
	PermissionVersionedEdit,
} from './contracts.ts'
import { DEFAULT_GROUP_ID, PermissionsDatabase } from './database.ts'
import { parseAction, parsePattern } from './engine.ts'
import {
	checkRequest,
	definitionKey,
	effect,
	fields,
	groupKey,
	integer,
	revision,
	ruleOwner,
	textKey,
} from './input.ts'
import { cursor, fetchPageSize, page, tuple } from './page.ts'
import { encodeScopeKey } from './policy.ts'
import { impactedGroups, InvalidPolicy, PermissionRuntime, publicRule } from './runtime.ts'
import {
	PermissionStorage,
	type StoredGroup,
	type StoredMembership,
	type StoredRuleChange,
} from './storage.ts'
import { PermissionsWorkbenchTarget, workbenchAccess } from './workbench-target.ts'
import { PermissionsWorkbench } from './workbench.ts'

export { PermissionsConfig } from './config.ts'
export { PermissionPageError } from './page.ts'
export type * from './contracts.ts'

const WorkbenchRef = defineServiceRef<Workbench>()
type RuleTarget = PermissionRuleKey & { readonly owner: PermissionRuleOwner }
type GroupTarget = { readonly groupId: number }
type SubjectTarget = { readonly subjectKey: string; readonly scopeKey?: string | undefined }
type Paged = { readonly cursor?: string }

@Plugin({ displayName: 'Permissions', forkable: true })
export class Permissions extends BasePlugin {
	private readonly config = this.configs.use(PermissionsConfig)
	private runtime!: PermissionRuntime
	private readonly cursorNamespace = crypto.randomUUID()

	protected override async init(): Promise<void> {
		const db = await this.ctx.service(Sqlite).use(PermissionsDatabase)
		const runtime = new PermissionRuntime(new PermissionStorage(db))
		this.ctx.effects.defer(() => runtime.stop(), { tag: 'permissions-runtime', phase: 'shutdown' })
		await runtime.current()
		this.runtime = runtime
		const config = this.config.workbench
		this.ctx.service(WorkbenchRef)?.publish(PermissionsWorkbench, {
			manager: ({ principal, signal }) =>
				new PermissionsWorkbenchTarget(this, workbenchAccess(principal, config), signal),
		})
	}

	/** Register an exact action with the lifetime of the caller. Defaults to deny. */
	declare(input: {
		readonly action: string
		readonly defaultEffect?: PermissionEffect
	}): PermissionHandle {
		fields(input, ' action defaultEffect ')
		const owner = this.ctx.caller
		if (!owner)
			throw new TypeError('Permission declarations require an injected Permissions dependency')
		const name = parseAction(input.action)
		return this.runtime.catalog.declare(
			owner,
			name,
			input.defaultEffect === undefined ? 'deny' : effect(input.defaultEffect),
		)
	}

	/** Test one action. Policy denial resolves to false. Storage and lifecycle failures reject. */
	async check(handle: PermissionHandle, request: PermissionRequest): Promise<boolean> {
		const runtime = this.runtime
		const registration = runtime.catalog.registration(handle, this.ctx.caller)
		return runtime.check(registration, checkRequest(request))
	}

	explain(input: PermissionAddress & PermissionRequest): Promise<PermissionExplanation> {
		fields(input, ' definition action subjectKey scopeKey signal ')
		const { definition, action, subjectKey, scopeKey, signal } = input
		return this.runtime.explain(
			definitionKey(definition),
			parseAction(action),
			checkRequest({ subjectKey, scopeKey, signal }),
		)
	}

	async listActions(input: PermissionActionQuery = {}): Promise<PermissionActionPage> {
		fields(input, ' definition query cursor ')
		const { catalog } = this.runtime
		const definitionFilter =
			input.definition === undefined ? undefined : definitionKey(input.definition)
		const search =
			input.query === undefined || input.query === ''
				? ''
				: textKey(input.query, 'query').toLowerCase()
		const query = this.query('actions', definitionFilter, search)
		const start = cursor(input.cursor, query, (value) => integer(value, 'cursor offset', 0))
		const items = [...catalog.entries(definitionFilter)]
			.map((action) => ({ action, key: definitionKey(action.definition) }))
			.filter(
				({ action, key }) =>
					!search || action.action.includes(search) || key.toLowerCase().includes(search),
			)
			.sort((a, b) => compare(a.key, b.key) || compare(a.action.action, b.action.action))
		const offset = start?.after ?? 0
		return {
			...page(
				query,
				start?.revision,
				catalog.revision,
				items.slice(offset, offset + fetchPageSize),
				(_item, index) => offset + index + 1,
				(item) => item.action,
			),
			catalogRevision: catalog.revision,
		}
	}

	async listGroups(input: Paged = {}): Promise<PermissionPage<PermissionGroup>> {
		fields(input, ' cursor ')
		const query = this.query('groups')
		const start = cursor(input.cursor, query, groupKey)
		const view = await this.runtime.current()
		const items = [...view.groups.values()]
			.sort((a, b) => a.groupId - b.groupId)
			.filter((group) => group.groupId > (start?.after ?? 0))
			.slice(0, fetchPageSize)
		return {
			...page(
				query,
				start?.revision,
				view.revision,
				items,
				(g) => g.groupId,
				(g) => ({ ...g, isDefault: g.groupId === DEFAULT_GROUP_ID }),
			),
			policyRevision: view.revision,
		}
	}

	async listRules(input: PermissionRuleQuery): Promise<PermissionPage<PermissionRule>> {
		fields(input, ' owner definition scopeKey patternPrefix effect cursor ')
		const owner = ruleOwner(input.owner)
		const options = {
			definitionKey: input.definition === undefined ? undefined : definitionKey(input.definition),
			scopeKey:
				input.scopeKey === undefined
					? undefined
					: input.scopeKey === null
						? ''
						: encodeScopeKey(input.scopeKey),
			patternPrefix:
				input.patternPrefix === undefined || input.patternPrefix === ''
					? undefined
					: textKey(input.patternPrefix, 'patternPrefix'),
			effect: input.effect === undefined ? undefined : effect(input.effect),
		}
		const query = this.query('rules', owner, options)
		const start = cursor(input.cursor, query, (value) => {
			const [definition, scopeKey, pattern] = tuple(value, 3)
			return {
				definitionKey: textKey(definition, 'cursor definition'),
				scopeKey: storedScope(scopeKey),
				pattern: parsePattern(pattern),
			}
		})
		const runtime = this.runtime
		await runtime.current()
		const { revision: policyRevision, items } = await runtime.listRead(() =>
			runtime.storage.listRules(owner, { ...options, after: start?.after, limit: fetchPageSize }),
		)
		return {
			...page(
				query,
				start?.revision,
				policyRevision,
				items,
				(rule) => [rule.definitionKey, rule.scopeKey, rule.pattern],
				(rule) => publicRule(owner, rule),
			),
			policyRevision,
		}
	}

	async listSubjectGroups(
		input: SubjectTarget & Paged,
	): Promise<PermissionPage<PermissionMembership>> {
		fields(input, ' subjectKey scopeKey cursor ')
		const subjectKey = textKey(input.subjectKey, 'subjectKey')
		const scopeKey = encodeScopeKey(input.scopeKey)
		const query = this.query('subject-groups', subjectKey, scopeKey)
		const start = cursor(input.cursor, query, groupKey)
		const runtime = this.runtime
		await runtime.current()
		const { revision: policyRevision, items } = await runtime.listRead(() =>
			runtime.storage.listSubjectGroups(subjectKey, scopeKey, start?.after, fetchPageSize),
		)
		return {
			...page(query, start?.revision, policyRevision, items, (row) => row.groupId, publicMember),
			policyRevision,
		}
	}

	async listGroupMembers(
		input: GroupTarget & Paged,
	): Promise<PermissionPage<PermissionMembership>> {
		fields(input, ' groupId cursor ')
		const groupId = groupKey(input.groupId)
		const query = this.query('group-members', groupId)
		const start = cursor(input.cursor, query, (value) => {
			const [subject, scope] = tuple(value, 2)
			return { subjectKey: textKey(subject, 'cursor subject'), scopeKey: storedScope(scope) }
		})
		const runtime = this.runtime
		await runtime.current()
		const { revision: policyRevision, items } = await runtime.listRead(() =>
			runtime.storage.listGroupMembers(groupId, start?.after, fetchPageSize),
		)
		return {
			...page(
				query,
				start?.revision,
				policyRevision,
				items,
				(row) => [row.subjectKey, row.scopeKey],
				publicMember,
			),
			policyRevision,
		}
	}

	async setRule(
		input: RuleTarget & PermissionVersionedEdit & { readonly effect: PermissionEffect },
	): Promise<PermissionEditResult> {
		fields(input, ' owner definition pattern scopeKey effect expectedRevision ')
		return this.changeRules(
			ruleOwner(input.owner),
			[{ ...storedRuleKey(input), kind: 'set', effect: effect(input.effect) }],
			revision(input.expectedRevision),
		)
	}

	async revokeRule(input: RuleTarget & PermissionVersionedEdit): Promise<PermissionEditResult> {
		fields(input, ' owner definition pattern scopeKey expectedRevision ')
		return this.changeRules(
			ruleOwner(input.owner),
			[{ ...storedRuleKey(input), kind: 'revoke' }],
			revision(input.expectedRevision),
		)
	}

	async applyRuleChanges(
		input: PermissionVersionedEdit & {
			readonly owner: PermissionRuleOwner
			readonly changes: readonly PermissionRuleChange[]
		},
	): Promise<PermissionEditResult> {
		fields(input, ' owner changes expectedRevision ')
		const owner = ruleOwner(input.owner)
		if (!Array.isArray(input.changes)) throw new TypeError('changes must be an array')
		const changes = Array.from(input.changes, (change: PermissionRuleChange): StoredRuleChange => {
			if (change?.kind === 'set') {
				fields(change, ' kind definition pattern scopeKey effect ', 'rule change')
				return { ...storedRuleKey(change), kind: 'set', effect: effect(change.effect) }
			}
			if (change?.kind === 'revoke') {
				fields(change, ' kind definition pattern scopeKey ', 'rule change')
				return { ...storedRuleKey(change), kind: 'revoke' }
			}
			throw new TypeError('Rule change kind must be set or revoke')
		})
		return this.changeRules(owner, changes, revision(input.expectedRevision))
	}

	async createGroup(
		input: PermissionGroupCreate,
	): Promise<PermissionEditResult<PermissionEditReceipt & GroupTarget>> {
		fields(input, ' name parentGroupId rank expectedRevision ')
		const name = textKey(input.name, 'name')
		const rank = input.rank === undefined ? 0 : parseRank(input.rank)
		const parentGroupId =
			input.parentGroupId === undefined || input.parentGroupId === null
				? null
				: groupKey(input.parentGroupId, 'parentGroupId')
		const expected = revision(input.expectedRevision)
		const runtime = this.runtime
		return runtime.mutate(expected, async (view) => {
			if (parentGroupId !== null) requireGroup(view.groups, parentGroupId, 'parentGroupId')
			const group = { name, rank, parentGroupId }
			const result = await runtime.storage.createGroup(group, expected)
			return {
				receipt: { policyRevision: result.revision, groupId: result.groupId },
				changed: result.changed,
				groups: [...view.groups.values(), { ...group, groupId: result.groupId }],
			}
		})
	}

	async updateGroup(input: PermissionGroupEdit): Promise<PermissionEditResult> {
		fields(input, ' groupId name parentGroupId rank expectedRevision ')
		const groupId = groupKey(input.groupId)
		const name = input.name === undefined ? undefined : textKey(input.name, 'name')
		const rank = input.rank === undefined ? undefined : parseRank(input.rank)
		const parent =
			input.parentGroupId === undefined || input.parentGroupId === null
				? input.parentGroupId
				: groupKey(input.parentGroupId, 'parentGroupId')
		const expected = revision(input.expectedRevision)
		const runtime = this.runtime
		return runtime.mutate(expected, async (view) => {
			const previous = requireGroup(view.groups, groupId, 'groupId')
			const parentGroupId = parent === undefined ? previous.parentGroupId : parent
			const inherited = parentGroupId !== previous.parentGroupId
			const affected = inherited ? impactedGroups(view, groupId) : undefined
			if (parentGroupId !== null) {
				requireGroup(view.groups, parentGroupId, 'parentGroupId')
				if (affected?.has(parentGroupId))
					throw new InvalidPolicy('parentGroupId', 'Group inheritance would form a cycle')
			}
			const group = {
				groupId,
				name: name ?? previous.name,
				rank: rank ?? previous.rank,
				parentGroupId,
			}
			const result = await runtime.storage.updateGroup(group, expected)
			return {
				receipt: { policyRevision: result.revision },
				changed: result.changed,
				groups: [...view.groups.values()].map((entry) =>
					entry.groupId === groupId ? group : entry,
				),
				invalidate: () => {
					if (affected) runtime.invalidatePrograms(affected)
					if (group.rank !== previous.rank) runtime.invalidateMembershipOrdering(groupId)
				},
			}
		})
	}

	async deleteGroup(input: GroupTarget & PermissionVersionedEdit): Promise<PermissionEditResult> {
		fields(input, ' groupId expectedRevision ')
		const groupId = groupKey(input.groupId)
		const expected = revision(input.expectedRevision)
		const runtime = this.runtime
		return runtime.mutate(expected, async (view) => {
			if (groupId === DEFAULT_GROUP_ID)
				throw new InvalidPolicy('groupId', 'The default group cannot be deleted')
			const previous = view.groups.get(groupId)
			const result = await runtime.storage.deleteGroup(groupId, expected)
			const affected = impactedGroups(view, groupId)
			const groups: StoredGroup[] = []
			for (const group of view.groups.values()) {
				if (group.groupId === groupId) continue
				groups.push(
					group.parentGroupId === groupId
						? {
								groupId: group.groupId,
								name: group.name,
								rank: group.rank,
								parentGroupId: previous?.parentGroupId ?? null,
							}
						: group,
				)
			}
			return {
				receipt: { policyRevision: result.revision },
				changed: result.changed,
				groups,
				invalidate: () => {
					runtime.invalidatePrograms(affected)
					runtime.invalidateMembershipOrdering(groupId)
				},
			}
		})
	}

	async addGroupMember(input: PermissionGroupBinding): Promise<PermissionEditResult> {
		return this.changeMember(input, true)
	}

	async removeGroupMember(input: PermissionGroupBinding): Promise<PermissionEditResult> {
		return this.changeMember(input, false)
	}

	async replaceSubjectGroups(
		input: SubjectTarget & PermissionVersionedEdit & { readonly groupIds: readonly number[] },
	): Promise<PermissionEditResult> {
		fields(input, ' subjectKey scopeKey groupIds expectedRevision ')
		const subjectKey = textKey(input.subjectKey, 'subjectKey')
		const scopeKey = encodeScopeKey(input.scopeKey)
		if (!Array.isArray(input.groupIds)) throw new TypeError('groupIds must be an array')
		const groupIds = [
			...new Set(Array.from(input.groupIds, (value) => groupKey(value, 'groupIds'))),
		]
		const expected = revision(input.expectedRevision)
		const runtime = this.runtime
		return runtime.mutate(expected, async (view) => {
			for (const groupId of groupIds) requireGroup(view.groups, groupId, 'groupIds')
			const result = await runtime.storage.replaceSubjectGroups(
				subjectKey,
				scopeKey,
				groupIds,
				expected,
			)
			return {
				receipt: { policyRevision: result.revision },
				changed: result.changed,
				invalidate: () => runtime.invalidateMembers(subjectKey, scopeKey),
			}
		})
	}

	async clearSubjectPolicy(
		input: Pick<SubjectTarget, 'subjectKey'> & PermissionVersionedEdit,
	): Promise<PermissionEditResult> {
		fields(input, ' subjectKey expectedRevision ')
		const subjectKey = textKey(input.subjectKey, 'subjectKey')
		const expected = revision(input.expectedRevision)
		const runtime = this.runtime
		return runtime.mutate(expected, async () => {
			const result = await runtime.storage.clearSubjectPolicy(subjectKey, expected)
			return {
				receipt: { policyRevision: result.revision },
				changed: result.changed,
				invalidate: () => {
					runtime.invalidateDirect(subjectKey)
					runtime.invalidateMembers(subjectKey)
				},
			}
		})
	}

	private changeMember(input: PermissionGroupBinding, add: boolean): Promise<PermissionEditResult> {
		fields(input, ' subjectKey scopeKey groupId expectedRevision ')
		const binding = {
			subjectKey: textKey(input.subjectKey, 'subjectKey'),
			scopeKey: encodeScopeKey(input.scopeKey),
			groupId: groupKey(input.groupId),
		}
		const expected = revision(input.expectedRevision)
		const runtime = this.runtime
		return runtime.mutate(expected, async (view) => {
			if (add) requireGroup(view.groups, binding.groupId, 'groupId')
			const result = add
				? await runtime.storage.addMember(binding, expected)
				: await runtime.storage.removeMember(binding, expected)
			return {
				receipt: { policyRevision: result.revision },
				changed: result.changed,
				invalidate: () => runtime.invalidateMembers(binding.subjectKey, binding.scopeKey),
			}
		})
	}

	private changeRules(
		owner: PermissionRuleOwner,
		changes: readonly StoredRuleChange[],
		expected: number,
	): Promise<PermissionEditResult> {
		const runtime = this.runtime
		return runtime.mutate(expected, async (view) => {
			if (owner.kind === 'group') requireGroup(view.groups, owner.groupId, 'owner.groupId')
			const seen = new Set<string>()
			const scopesByDefinition = new Map<string, Set<string>>()
			for (const [i, rule] of changes.entries()) {
				const key = JSON.stringify([rule.definitionKey, rule.pattern, rule.scopeKey])
				if (seen.has(key))
					throw new InvalidPolicy(`changes[${i}]`, 'The same rule occurs more than once')
				seen.add(key)
				if (rule.kind === 'set' && !runtime.catalog.allowsPattern(rule.definitionKey, rule.pattern))
					throw new InvalidPolicy(
						`changes[${i}].pattern`,
						'Rule must match at least one declared action of this plugin',
					)
				let scopes = scopesByDefinition.get(rule.definitionKey)
				if (!scopes) scopesByDefinition.set(rule.definitionKey, (scopes = new Set()))
				scopes.add(rule.scopeKey)
			}
			const result = await runtime.storage.changeRules(owner, changes, expected)
			const groups = owner.kind === 'group' ? impactedGroups(view, owner.groupId) : undefined
			return {
				receipt: { policyRevision: result.revision },
				changed: result.changed,
				invalidate: () => {
					for (const [definition, scopes] of scopesByDefinition) {
						for (const scope of scopes.has('') ? [''] : scopes) {
							if (owner.kind === 'subject')
								runtime.invalidateDirect(owner.subjectKey, definition, scope)
							else runtime.invalidatePrograms(groups!, definition, scope)
						}
					}
				},
			}
		})
	}

	private query(kind: string, ...args: unknown[]): string {
		return JSON.stringify([this.cursorNamespace, kind, ...args])
	}
}

function requireGroup(
	groups: ReadonlyMap<number, StoredGroup>,
	id: number,
	field: string,
): StoredGroup {
	const group = groups.get(id)
	if (!group) throw new InvalidPolicy(field, 'Permission group does not exist')
	return group
}

function publicMember(row: StoredMembership): PermissionMembership {
	return {
		groupId: row.groupId,
		subjectKey: row.subjectKey,
		...(row.scopeKey ? { scopeKey: row.scopeKey } : {}),
	}
}

function storedRuleKey(rule: PermissionRuleKey) {
	return {
		definitionKey: definitionKey(rule.definition),
		pattern: parsePattern(rule.pattern),
		scopeKey: encodeScopeKey(rule.scopeKey),
	}
}

function storedScope(value: unknown): string {
	return value === '' ? value : textKey(value, 'cursor scope')
}

function parseRank(value: unknown): number {
	return integer(value, 'rank', Number.MIN_SAFE_INTEGER)
}

function compare(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0
}
