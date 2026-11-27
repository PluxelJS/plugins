import assert from 'node:assert/strict'
import { expect, it } from 'vitest'
import {
	actionPatterns,
	compileGroup,
	groupLineage,
	indexGroupRules,
	indexRuleLayer,
	matchIndexedRule,
	orderedGroups,
	parseAction,
	parsePattern,
	readGroupBits,
	type ActionSlot,
	type GroupRule,
	type StoredRule,
} from '../src/engine.ts'
import { matchPermissionRule } from '../src/policy.ts'

const actions = [
	{ action: 'report', id: 0 },
	{ action: 'report.export', id: 31 },
	{ action: 'report.export.csv', id: 32 },
	{ action: 'report.export.csv.clean', id: 63 },
	{ action: 'report.read', id: 64 },
	{ action: 'profile.read', id: 69 },
].map(({ action, id }) => ({ action, id, patterns: actionPatterns(action) }))

it('prepares only strict ancestor wildcards for a valid exact action', () => {
	expect(parseAction('reviewer-1.report_2.read')).toBe('reviewer-1.report_2.read')
	for (const invalid of ['', 'foo.', '.foo', 'X.y', 'a..b', 'a.*', '*', 'a\n', 'a\0', '字']) {
		expect(() => parseAction(invalid)).toThrow(TypeError)
	}
	for (const pattern of ['*', 'review.report.*', 'review.report']) {
		expect(parsePattern(pattern)).toBe(pattern)
	}
	for (const invalid of ['**', '.*', '*.*', 'x..*', 'x.*.y', 'x.\n.*']) {
		expect(() => parsePattern(invalid)).toThrow(TypeError)
	}
	expect(actionPatterns('report.export.csv')).toEqual([
		'report.export.csv',
		'report.export.*',
		'report.*',
		'*',
	])
	expect(actionPatterns('report')).toEqual(['report', '*'])
})

it('keeps exact identity when indexing direct rules with the catalog’s integer keys', () => {
	const rules = [
		{ pattern: 'report.export', scopeKey: '', effect: 'allow' },
		{ pattern: 'report.*', scopeKey: 'A', effect: 'deny' },
		{ pattern: 'report.export', scopeKey: 'B', effect: 'deny' },
		{ pattern: 'report.archived', scopeKey: '', effect: 'deny' },
	] as const
	const ids = new Map([
		['report.export', 0],
		['report.*', 6],
	])
	const index = indexRuleLayer(rules, 'A', (pattern) => ids.get(pattern))
	expect(index.global.size).toBe(1)
	expect(index.local.size).toBe(1)
	expect(matchIndexedRule(index, [0, 6])).toBe(rules[0])
	expect(matchIndexedRule(index, [3, 6])).toBe(rules[1])
	expect(matchIndexedRule(index, [5])).toBeUndefined()
})

const topology = new Map([
	[1, { parentGroupId: null, rank: 0 }],
	[2, { parentGroupId: 1, rank: 10 }],
	[3, { parentGroupId: 2, rank: 20 }],
	[4, { parentGroupId: null, rank: 20 }],
])

it('orders eligible groups by rank and stable ID, using the reserved group only as fallback', () => {
	const bindings = [
		{ groupId: 4, scopeKey: 'A' },
		{ groupId: 3, scopeKey: 'A' },
		{ groupId: 2, scopeKey: '' },
		{ groupId: 3, scopeKey: '' },
		{ groupId: 3, scopeKey: 'B' },
	]
	for (const rows of [bindings, bindings.toReversed()]) {
		expect(orderedGroups(rows, topology, 'A', 1)).toEqual([
			{ groupId: 3, rank: 20, bindingScopeKey: 'A', implicit: false },
			{ groupId: 4, rank: 20, bindingScopeKey: 'A', implicit: false },
			{ groupId: 2, rank: 10, bindingScopeKey: '', implicit: false },
		])
		expect(orderedGroups(rows, topology, '', 1).map(({ groupId }) => groupId)).toEqual([3, 2])
	}
	expect(orderedGroups(bindings.slice(0, 2), topology, 'B', 1)).toEqual([
		{ groupId: 1, rank: 0, bindingScopeKey: '', implicit: true },
	])
	expect(orderedGroups([{ groupId: 1, scopeKey: '' }], topology, 'B', 1)[0]?.implicit).toBe(false)
	expect(() => orderedGroups([{ groupId: 5, scopeKey: 'B' }], topology, 'B', 1)).toThrow(
		'missing from the policy topology',
	)
})

it('walks toward the root and rejects missing ancestors and cycles', () => {
	expect(groupLineage(3, topology)).toEqual([3, 2, 1])
	const modified = new Map([...topology, [2, { parentGroupId: 10, rank: 10 }]])
	expect(() => groupLineage(3, modified)).toThrow('missing from the policy topology')
	modified.set(2, { parentGroupId: 3, rank: 10 })
	expect(() => groupLineage(3, modified)).toThrow('forms a cycle')
})

it('preserves inherited provenance and replaces only an identical pattern and scope', () => {
	const rules: GroupRule[] = [
		{ groupId: 1, pattern: 'report.export', scopeKey: '', effect: 'deny' },
		{ groupId: 1, pattern: 'report.read', scopeKey: '', effect: 'deny' },
		{ groupId: 2, pattern: 'report.*', scopeKey: 'A', effect: 'allow' },
		{ groupId: 3, pattern: 'report.read', scopeKey: '', effect: 'allow' },
	]
	const lineage = groupLineage(3, topology)
	const byGroup = Map.groupBy(rules, (rule) => rule.groupId)
	const scoped = indexGroupRules(lineage, byGroup, 'A')
	const local = compileGroup(scoped, actions, 70)
	expect(matchIndexedRule(scoped, actionPatterns('report.export'))).toBe(rules[0])
	expect(readGroupBits(local, 31)).toBe('deny')
	expect(matchIndexedRule(scoped, actionPatterns('report.read'))).toBe(rules[3])
	expect(readGroupBits(local, 64)).toBe('allow')

	const other = indexGroupRules(lineage, byGroup, 'B')
	expect(other.local.size).toBe(0)
	expect(other.global).toEqual(indexGroupRules(lineage, byGroup, '').global)
	expect(readGroupBits(compileGroup(other, actions), 32)).toBeUndefined()
})

it('uses both bitmap states across word boundaries and neither for unset or unassigned IDs', () => {
	const rules = actions.slice(0, -1).map(({ action }, i) => ({
		pattern: action,
		effect: i % 2 === 0 ? ('allow' as const) : ('deny' as const),
		scopeKey: '',
	}))
	const index = indexRuleLayer(rules, '')
	const bits = compileGroup(index, actions.values())
	expect(bits.allow.byteLength + bits.deny.byteLength).toBe(24)
	expect(actions.map(({ id }) => readGroupBits(bits, id))).toEqual([
		'allow',
		'deny',
		'allow',
		'deny',
		'allow',
		undefined,
	])
	for (const id of [1, 30, 33, 62, 65, 68, 70, 128]) {
		expect(readGroupBits(bits, id)).toBeUndefined()
	}
	const empty = compileGroup(index, [], 100_000)
	expect(empty.allow.byteLength + empty.deny.byteLength).toBe(0)
	expect(compileGroup(indexRuleLayer([], ''), actions, 100_000)).toBe(empty)
})

it('agrees with the independent reference scan over every small scoped policy', () => {
	const patterns = ['*', 'report.*', 'report.export.*', 'report', 'report.export']
	const byScope = ['', 'A'].flatMap((scopeKey) =>
		patterns.map((pattern) => ({ scopeKey, pattern })),
	)
	for (let policy = 0; policy < 3 ** byScope.length; policy++) {
		let digits = policy
		const rules: GroupRule[] = []
		for (const rule of byScope) {
			const digit = digits % 3
			digits = Math.floor(digits / 3)
			if (digit !== 0) rules.push({ ...rule, effect: digit === 1 ? 'allow' : 'deny', groupId: 1 })
		}
		const byGroup = new Map([[1, rules]])
		for (const scopeKey of ['', 'A', 'B']) {
			const indexed = indexGroupRules([1], byGroup, scopeKey)
			const bits = compileGroup(indexed, actions, 70)
			for (const action of actions) {
				const winner = scan(rules, action, scopeKey)
				assert.equal(matchIndexedRule(indexed, action.patterns), winner)
				assert.equal(readGroupBits(bits, action.id), winner?.effect)
			}
		}
	}
})

function scan(rules: readonly StoredRule[], action: ActionSlot, scopeKey: string) {
	return matchPermissionRule(rules, { action: action.action, scopeKey: scopeKey || undefined })
}
