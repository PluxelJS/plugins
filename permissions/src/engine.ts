import type { StoredRule } from './policy.ts'

export type { StoredRule } from './policy.ts'

export interface ActionSlot {
	readonly id: number
	readonly action: string
	readonly patterns: readonly string[]
}

export type GroupRule = StoredRule & { readonly groupId: number }

interface GroupTopologyEntry {
	readonly rank: number
	readonly parentGroupId: number | null
}

export type GroupTopology = ReadonlyMap<number, GroupTopologyEntry>

export interface ApplicableGroup {
	readonly groupId: number
	readonly rank: number
	readonly bindingScopeKey: string
	readonly implicit: boolean
}

export interface ScopedRuleIndex<T, K extends string | number = string> {
	readonly global: ReadonlyMap<K, T>
	readonly local: ReadonlyMap<K, T>
}

export interface GroupBits {
	readonly allow: Uint32Array
	readonly deny: Uint32Array
}

const exactAction = /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/
const noBits = new Uint32Array(0)
const emptyGroupBits: GroupBits = { allow: noBits, deny: noBits }

export function parseAction(value: unknown): string {
	if (typeof value !== 'string' || !exactAction.test(value))
		throw new TypeError('action must be a lowercase ASCII permission name with non-empty segments')
	return value
}

export function parsePattern(value: unknown): string {
	if (typeof value === 'string') {
		if (value === '*') return value
		const prefix = value.endsWith('.*') ? value.slice(0, -2) : value
		if (exactAction.test(prefix)) return value
	}
	throw new TypeError('pattern must be an exact action, a terminal prefix wildcard, or *')
}

export function actionPatterns(action: string): string[] {
	const patterns = [action]
	for (let dot = action.lastIndexOf('.'); dot > 0; dot = action.lastIndexOf('.', dot - 1))
		patterns.push(`${action.slice(0, dot)}.*`)
	patterns.push('*')
	return patterns
}

/** Groups are visited by precedence. The exact binding is displayed when both bindings apply. */
export function orderedGroups(
	bindings: readonly { readonly groupId: number; readonly scopeKey: string }[],
	groups: GroupTopology,
	scopeKey: string,
	defaultGroupId: number,
): ApplicableGroup[] {
	const scopesByGroup = new Map<number, string>()
	for (const binding of bindings) {
		if (
			binding.scopeKey === scopeKey ||
			(binding.scopeKey === '' && !scopesByGroup.has(binding.groupId))
		)
			scopesByGroup.set(binding.groupId, binding.scopeKey)
	}
	const implicit = scopesByGroup.size === 0
	if (implicit) scopesByGroup.set(defaultGroupId, '')

	const ordered: ApplicableGroup[] = []
	for (const [groupId, bindingScopeKey] of scopesByGroup) {
		const group = groups.get(groupId)
		if (!group) throw new Error(`Permission group ${groupId} is missing from the policy topology`)
		ordered.push({ groupId, rank: group.rank, bindingScopeKey, implicit })
	}
	return ordered.sort((left, right) => right.rank - left.rank || left.groupId - right.groupId)
}

/** The first ID is the group itself, followed by each ancestor up to the root. */
export function groupLineage(groupId: number, groups: GroupTopology): number[] {
	const seen = new Set<number>()
	const lineage: number[] = []
	let current: number | null = groupId
	while (current !== null) {
		if (seen.has(current))
			throw new Error(`Permission group inheritance forms a cycle at ${current}`)
		const group: GroupTopologyEntry | undefined = groups.get(current)
		if (!group) throw new Error(`Permission group ${current} is missing from the policy topology`)
		seen.add(current)
		lineage.push(current)
		current = group.parentGroupId
	}
	return lineage
}

function addRules<T extends StoredRule, K extends string | number>(
	global: Map<K, T>,
	local: Map<K, T>,
	rules: Iterable<T>,
	scopeKey: string,
	keyOf: (pattern: string) => K | undefined,
): void {
	for (const rule of rules) {
		const list = rule.scopeKey === '' ? global : rule.scopeKey === scopeKey ? local : undefined
		if (!list) continue
		const key = keyOf(rule.pattern)
		// The first rule for a key is also the nearest inherited definition.
		if (key !== undefined && !list.has(key)) list.set(key, rule)
	}
}

export function indexRuleLayer<T extends StoredRule>(
	rules: Iterable<T>,
	scopeKey: string,
): ScopedRuleIndex<T>
export function indexRuleLayer<T extends StoredRule, K extends string | number>(
	rules: Iterable<T>,
	scopeKey: string,
	keyOf: (pattern: string) => K | undefined,
): ScopedRuleIndex<T, K>
export function indexRuleLayer<T extends StoredRule>(
	rules: Iterable<T>,
	scopeKey: string,
	keyOf: (pattern: string) => string | number | undefined = (pattern) => pattern,
): ScopedRuleIndex<T, string | number> {
	const global = new Map<string | number, T>()
	const local = new Map<string | number, T>()
	addRules(global, local, rules, scopeKey, keyOf)
	return { global, local }
}

export function indexGroupRules<T extends GroupRule>(
	lineage: readonly number[],
	rules: ReadonlyMap<number, readonly T[]>,
	scopeKey: string,
): ScopedRuleIndex<T> {
	const global = new Map<string, T>()
	const local = new Map<string, T>()
	for (const groupId of lineage) {
		const layer = rules.get(groupId)
		if (layer) addRules(global, local, layer, scopeKey, (pattern) => pattern)
	}
	return { global, local }
}

export function matchIndexedRule<T, K extends string | number>(
	index: ScopedRuleIndex<T, K>,
	patterns: readonly K[],
): T | undefined {
	const { global, local } = index
	for (const pattern of patterns) {
		const rule = local.get(pattern) ?? global.get(pattern)
		if (rule !== undefined) return rule
	}
	return undefined
}

export function compileGroup(
	index: ScopedRuleIndex<StoredRule>,
	actions: Iterable<ActionSlot>,
	actionCapacity?: number,
): GroupBits {
	if (index.global.size === 0 && index.local.size === 0) return emptyGroupBits
	if (actionCapacity === undefined) {
		const activeActions = [...actions]
		actions = activeActions
		actionCapacity = 0
		for (const action of activeActions) actionCapacity = Math.max(actionCapacity, action.id + 1)
	}

	const words = Math.ceil(actionCapacity / 32)
	let bits: GroupBits | undefined
	for (const action of actions) {
		const rule = matchIndexedRule(index, action.patterns)
		if (!rule) continue
		if (action.id >= actionCapacity)
			throw new RangeError(`Permission action ${action.id} exceeds its declared bitmap capacity`)
		bits ??= { allow: new Uint32Array(words), deny: new Uint32Array(words) }
		bits[rule.effect][action.id >>> 5] |= 1 << (action.id & 31)
	}
	return bits ?? emptyGroupBits
}

export function readGroupBits(bits: GroupBits, actionId: number): StoredRule['effect'] | undefined {
	const word = actionId >>> 5
	const mask = 1 << (actionId & 31)
	if ((bits.allow[word] & mask) !== 0) return 'allow'
	if ((bits.deny[word] & mask) !== 0) return 'deny'
	return undefined
}
