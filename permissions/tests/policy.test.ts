import { expect, it } from 'vitest'
import { applicableGroupIds, encodeScopeKey, matchPermissionRule } from '../src/policy.ts'

it('keeps external keys exact and reserves the empty storage key for an omitted scope', () => {
	expect(encodeScopeKey(undefined)).toBe('')
	for (const key of ['A', 'a', ' A ', '项目:A']) expect(encodeScopeKey(key)).toBe(key)
	for (const invalid of ['', null, 0, 'A\0B', '\uD800']) {
		expect(() => encodeScopeKey(invalid)).toThrow(TypeError)
	}
	expect(() => matchPermissionRule([], { action: 'report.read', scopeKey: '' })).toThrow(TypeError)
	expect(() => applicableGroupIds([], '')).toThrow(TypeError)
})

it('limits membership by project and shares the same group rules across eligible projects', () => {
	const bindings = [
		{ groupId: 1, scopeKey: '' },
		{ groupId: 1, scopeKey: 'A' },
		{ groupId: 2, scopeKey: 'A' },
		{ groupId: 3, scopeKey: 'B' },
	]
	expect(applicableGroupIds(bindings)).toEqual(new Set([1]))
	expect(applicableGroupIds(bindings, 'A')).toEqual(new Set([1, 2]))
	expect(applicableGroupIds(bindings, 'B')).toEqual(new Set([1, 3]))
	expect(applicableGroupIds(bindings, 'a')).toEqual(new Set([1]))

	const allow = { pattern: 'deployment.run', scopeKey: '', effect: 'allow' } as const
	const deny = { pattern: 'deployment.run', scopeKey: 'A', effect: 'deny' } as const
	for (const rules of [
		[allow, deny],
		[deny, allow],
	]) {
		expect(matchPermissionRule(rules, { action: 'deployment.run', scopeKey: 'A' })).toBe(deny)
		expect(matchPermissionRule(rules, { action: 'deployment.run', scopeKey: 'B' })).toBe(allow)
		expect(matchPermissionRule(rules, { action: 'deployment.run' })).toBe(allow)
		expect(matchPermissionRule([deny], { action: 'deployment.run' })).toBeUndefined()
	}
})

it('prefers exact actions and longer strict prefixes before comparing scopes', () => {
	const root = { pattern: '*', scopeKey: 'A', effect: 'deny' } as const
	const reports = { pattern: 'report.*', scopeKey: 'A', effect: 'allow' } as const
	const exports = { pattern: 'report.export.*', scopeKey: '', effect: 'deny' } as const
	const csv = { pattern: 'report.export.csv', scopeKey: '', effect: 'allow' } as const
	for (const rules of [
		[root, reports, exports, csv],
		[csv, exports, reports, root],
	]) {
		const check = (action: string) => matchPermissionRule(rules, { action, scopeKey: 'A' })
		expect(check('report.export.csv')).toBe(csv)
		expect(check('report.export.pdf')).toBe(exports)
		expect(check('report.export')).toBe(reports)
		expect(check('report')).toBe(root)
		expect(check('reporting.read')).toBe(root)
	}
})

it('stops reading rules only once the exact action wins in the requested scope', () => {
	const global = { pattern: 'report.read', scopeKey: '', effect: 'allow' } as const
	const local = { pattern: 'report.read', scopeKey: 'A', effect: 'deny' } as const
	const rules = [global, local]
	Object.defineProperty(rules, 2, {
		get() {
			throw new Error('read past the winning rule')
		},
	})
	expect(matchPermissionRule(rules, { action: 'report.read' })).toBe(global)
	expect(matchPermissionRule(rules, { action: 'report.read', scopeKey: 'A' })).toBe(local)
})
