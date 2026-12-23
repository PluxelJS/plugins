import { createHash } from 'node:crypto'
import { parsePluginDefinitionReference } from '@pluxel/core'
import { describe, expect, it } from 'vitest'
import { PermissionCatalog, type ActionSlot } from '../src/catalog.ts'
import { compactMask } from '../src/compact-mask.ts'
import {
	activeMemberships,
	compileOwner,
	type GrantFact,
	type MembershipFact,
} from '../src/compiler.ts'
import {
	BASE_ROLE_ID,
	type PermissionDecision,
	type PermissionRole,
	type PermissionScopeSelectorDto,
} from '../src/contracts.ts'
import {
	AccessView,
	bindPolicy,
	sortRoles,
	canFromRoles,
	ownerEffect,
	effectiveWords,
	resolveWord,
} from '../src/evaluator.ts'
import { subjectContextKeys } from '../src/input.ts'
import { computeRoleAncestors } from '../src/runtime.ts'
import { encodeStoredSelector } from '../src/scope.ts'
import { sha256 } from '../src/sha256.ts'
import { CatalogFixture, fixturePluginPermissions, fixtureScope } from './catalog-fixture.ts'

const report = parsePluginDefinitionReference('package:permissions-test::Reports')
const music = parsePluginDefinitionReference('package:permissions-test::Music')
const roles = new Map<number, PermissionRole>(
	[null, 0, null, 8, 8, 16].map((rank, i) => [
		i + 1,
		{ roleId: i + 1, name: String(i + 1), rank, description: null, parentIds: [], isBase: i === 0 },
	]),
)

function grant(
	action: ActionSlot,
	pattern: string,
	effect: 'allow' | 'deny',
	selector: PermissionScopeSelectorDto = [],
	expiresAt: number | null = null,
): GrantFact {
	return {
		definitionKey: action.definitionKey,
		pattern,
		effect,
		selectorJson: encodeStoredSelector(selector),
		expiresAt,
	}
}

function membership(
	roleId: number,
	selector: PermissionScopeSelectorDto = [],
	expiresAt: number | null = null,
): MembershipFact {
	return { roleId, selectorJson: encodeStoredSelector(selector), expiresAt }
}

function fixture() {
	const publication = { revision: 0 }
	const source = new CatalogFixture()
	source.addScope(fixtureScope({ key: 'guild', type: Number }))
	source.addScope(fixtureScope({ key: 'channel', type: BigInt }))
	const descriptors = Array.from({ length: 101 }, (_, index) => {
		const name = index < 97 ? `p.deep.a${index}` : `q.a${index}`
		const descriptor = source.addAction(report, name, index % 4 === 0 ? 'allow' : 'deny')
		if (index === 30) source.addAction(music, name, 'allow') // Bit 31 belongs to a different definition.
		return descriptor
	})
	source.publish()
	const catalog = new PermissionCatalog(source, () => {
		publication.revision++
	})
	catalog.refresh()
	const actions = descriptors.map((descriptor) => catalog.slot(descriptor)!)
	return { catalog, source, actions, descriptors, publication }
}

function scope(key: string, ...values: string[]): PermissionScopeSelectorDto {
	return [{ key, values: values.sort() }]
}

const G1 = scope('guild', '1')
const C1 = scope('channel', '1')
const BOTH = [...C1, ...G1]
type Facts = {
	direct: GrantFact[]
	members: MembershipFact[]
	roleGrants: Map<number, GrantFact[]>
}

function matches(json: string, ctx: Readonly<Record<string, string>>) {
	return (JSON.parse(json) as PermissionScopeSelectorDto).every((term) =>
		term.values.some((value) => value === ctx[term.key]),
	)
}

// Independent scan over persisted names. It never uses catalog expansion, compiled
// selectors, mask bits, candidate selection, or the evaluator's tier helpers.
function oracle(
	facts: Facts,
	action: ActionSlot,
	context: Readonly<Record<string, string>>,
	now: number,
	roleMap: ReadonlyMap<number, PermissionRole> = roles,
	roleAncestors?: ReadonlyMap<number, readonly number[]>,
): PermissionDecision {
	function grants(rows: readonly GrantFact[], bindingUntil: number) {
		const buckets = new Map<
			string,
			{ specificity: number; effect: 'allow' | 'deny'; until: number }
		>()
		for (const rule of rows) {
			const lifetime = rule.expiresAt ?? Infinity
			const globalWildcard = rule.definitionKey === '*' && rule.pattern === '*'
			if (
				(!globalWildcard && rule.definitionKey !== action.definitionKey) ||
				lifetime <= now ||
				!matches(rule.selectorJson, context)
			)
				continue
			const exact = !globalWildcard && rule.pattern === action.action
			const prefix =
				!globalWildcard &&
				rule.pattern.endsWith('.*') &&
				action.action.startsWith(rule.pattern.slice(0, -1))
			if (!globalWildcard && !exact && !prefix && rule.pattern !== '*') continue
			const score = globalWildcard ? -1 : exact ? 1000 : prefix ? rule.pattern.split('.').length : 0
			const key = JSON.stringify([rule.selectorJson, rule.expiresAt])
			const old = buckets.get(key)
			if (
				!old ||
				score > old.specificity ||
				(score === old.specificity && rule.effect === 'deny')
			) {
				buckets.set(key, {
					specificity: score,
					effect: rule.effect,
					until: Math.min(lifetime, bindingUntil),
				})
			}
		}
		return [...buckets.values()]
	}
	const memberships = new Map<number, number>()
	for (const row of facts.members) {
		if ((row.expiresAt === null || row.expiresAt > now) && matches(row.selectorJson, context)) {
			const end = row.expiresAt ?? Infinity
			memberships.set(row.roleId, Math.max(memberships.get(row.roleId) ?? 0, end))
			for (const ancestorId of roleAncestors?.get(row.roleId) ?? []) {
				memberships.set(ancestorId, Math.max(memberships.get(ancestorId) ?? 0, end))
			}
		}
	}
	const explicit = new Map<number, ReturnType<typeof grants>>()
	for (const [id, end] of memberships) {
		const level = roleMap.get(id)!.rank ?? 0
		explicit.set(
			level,
			(explicit.get(level) ?? []).concat(grants(facts.roleGrants.get(id) ?? [], end)),
		)
	}
	for (const tier of [
		grants(facts.direct, Infinity),
		...[...explicit].sort(([a], [b]) => b - a).map(([, sources]) => sources),
		grants(facts.roleGrants.get(BASE_ROLE_ID) ?? [], Infinity),
	]) {
		const deadlines = tier.filter((entry) => entry.effect === 'deny').map((entry) => entry.until)
		if (deadlines.length > 0) {
			const until = Math.max(...deadlines)
			return { allowed: false, reason: 'explicit_deny', ...(until !== Infinity ? { until } : {}) }
		}
		if (tier.some((entry) => entry.effect === 'allow')) return { allowed: true, reason: 'rule' }
	}
	return action.defaultAllow
		? { allowed: true, reason: 'default' }
		: { allowed: false, reason: 'default_deny' }
}

function bind(
	f: ReturnType<typeof fixture>,
	facts: Facts,
	context: Readonly<Record<string, string>>,
	clock: () => number,
	roleMap: ReadonlyMap<number, PermissionRole> = roles,
	roleAncestors?: ReadonlyMap<number, readonly number[]>,
) {
	const { catalog } = f
	const scopes = catalog.scopes
	const request = scopes.contextFromDto('account', {
		scopes: Object.entries(context).map(([key, value]) => ({ key, value })),
	})
	const values = scopes.contextValues(request)
	const now = clock()
	const subject = compileOwner(facts.direct, facts.members, catalog, now, roleAncestors)
	const indexes = new Map(
		[...roleMap.keys()].map((id) => [
			id,
			compileOwner(facts.roleGrants.get(id) ?? [], [], catalog, now),
		]),
	)
	const memberships = activeMemberships(subject, values, now)
	const selected = memberships.map(({ roleId: id, expiresAt }, source) => ({
		role: roleMap.get(id)!,
		expiresAt,
		source,
	}))
	sortRoles(selected)
	const selection = {
		context: values,
		subject,
		base: indexes.get(BASE_ROLE_ID)!,
		roles: selected,
		roleIndexes: memberships.map(({ roleId }) => indexes.get(roleId)!),
		now,
	}
	const binding = bindPolicy(selection)
	const view = new AccessView(binding, catalog, 1, f.publication, clock, true)
	return {
		view,
		binding,
		subject,
		direct: (action: ActionSlot) => {
			const effect = ownerEffect(subject, values, now, action.word, action.bit)
			return effect === 0
				? canFromRoles(action, values, now, memberships, roleMap, (id) => indexes.get(id), clock)
				: effect === 1
		},
	}
}

it('uses all four mask shapes and preserves bit 31 and unsigned words', () => {
	for (const [expected, words] of [
		[0, []],
		[1, [31]],
		[2, [10, 11, 12]],
		[3, [0, 64]],
		[3, [0, 10, 20, 30, 40, 50]],
	] as const) {
		const mask = compactMask(new Map(words.map((index) => [index, { allow: 1 << 31, deny: 1 }])))
		expect(mask.kind).toBe(expected)
		const tiers = [{ masks: [mask], expiries: null, expiresAt: Infinity }]
		for (const word of words) expect(resolveWord(tiers, word, 1)).toBe(0x80000000)
		for (const missing of [-2, 5, 99]) expect(resolveWord(tiers, missing, 1)).toBe(1)
	}
})

it('hashes canonical UTF-8 selectors with synchronous SHA-256', () => {
	const selector = [
		{ key: 'channel', values: ['123456789123456789123'] },
		{ key: 'guild', values: ['0', '14', '2'] },
	]
	for (const payload of [
		'',
		'abc',
		'🌍漢字'.repeat(20),
		JSON.stringify(selector),
		'x'.repeat(55),
		'x'.repeat(56),
		'x'.repeat(64),
	]) {
		expect(sha256(payload)).toBe(createHash('sha256').update(payload).digest('hex'))
	}
})

it('validates native and wire context inputs and rejects hidden fields at the provider boundary', () => {
	const { catalog } = fixture()
	const { scopes } = catalog
	const context = scopes.contextFromDto('account', { scopes: [{ key: 'guild', value: '7' }] })
	expect(subjectContextKeys(scopes, context).subjectKey).toBe('account')
	const request = { subjectKey: 'account', scopes: [{ key: 'guild', value: '7' }] }
	expect(subjectContextKeys(scopes, request).subjectKey).toBe('account')
	const hidden = Object.defineProperty({ ...request }, 'scope', { value: 'unknown' })
	expect(() => subjectContextKeys(scopes, hidden)).toThrow(/Unexpected request field: scope/)
	const symbol = { ...request, [Symbol('extra')]: true }
	expect(() => subjectContextKeys(scopes, symbol)).toThrow(/Unexpected request field/)
})

it('merges overlapping memberships by latest expiry when many roles match', () => {
	const { catalog } = fixture()
	const { scopes } = catalog
	const context = scopes.contextValues(
		scopes.contextFromDto('account', {
			scopes: [
				{ key: 'guild', value: '1' },
				{ key: 'channel', value: '1' },
			],
		}),
	)
	const bindings = Array.from({ length: 12 }, (_, index) => membership(index + 2, G1, 100))
	bindings.push(membership(2, C1, 200), membership(3, C1, 90), membership(5))
	const subject = compileOwner([], bindings, catalog, 10)
	const active = activeMemberships(subject, context, 10)
	expect(active).toHaveLength(12)
	expect(active.filter(({ roleId }) => roleId === 2)).toEqual([{ roleId: 2, expiresAt: 200 }])
	expect(active.filter(({ roleId }) => roleId === 3)).toEqual([{ roleId: 3, expiresAt: 100 }])
	expect(
		activeMemberships(subject, context, 100)
			.map(({ roleId }) => roleId)
			.toSorted((a, b) => a - b),
	).toEqual([2, 5])
})

it('checks the remaining dimensions of a guarded bucket at high scope ordinals', () => {
	const { catalog, source, actions } = fixture()
	for (let index = 0; index < 128; index++)
		source.addScope(fixtureScope({ key: `extra-${index}`, type: Number }))
	source.addScope(fixtureScope({ key: 'zone', type: Number }))
	source.publish()
	const { scopes } = catalog
	const action = actions[0]!
	const separate = actions[1]!
	const zone = scope('zone', '2', '7')
	const compiled = compileOwner(
		[
			grant(action, action.action, 'allow', [...G1, ...zone], 100),
			grant(separate, separate.action, 'deny', zone, 110),
		],
		[],
		catalog,
		90,
	)
	const effectOf = (value: number, selected: ActionSlot, now = 90) => {
		const context = scopes.contextValues(
			scopes.contextFromDto('account', {
				scopes: [
					{ key: 'guild', value: '1' },
					{ key: 'zone', value: String(value) },
				],
			}),
		)
		return ownerEffect(compiled, context, now, selected.word, selected.bit)
	}
	expect(effectOf(2, action)).toBe(1)
	expect(effectOf(7, action)).toBe(1)
	expect(effectOf(9, action)).toBe(0)
	expect(effectOf(7, action, 100)).toBe(0)
	expect(effectOf(7, separate, 100)).toBe(-1)
	expect(effectOf(9, separate)).toBe(0)
})

it('keeps plugin-owned scopes with the same local key isolated in compiled selectors', () => {
	const { catalog, source, actions } = fixture()
	const roomScopes = { room: { type: Number } } as const
	source.addScope(fixturePluginPermissions(report, { scopes: roomScopes }).scopes.room)
	source.addScope(fixturePluginPermissions(music, { scopes: roomScopes }).scopes.room)
	source.publish()
	const { scopes } = catalog
	const action = actions[0]!
	const compiled = compileOwner(
		[
			grant(action, action.action, 'allow', [{ definition: report, key: 'room', values: ['1'] }]),
			grant(action, action.action, 'deny', [{ definition: music, key: 'room', values: ['1'] }]),
		],
		[],
		catalog,
		100,
	)
	const reportCtx = scopes.contextValues(
		scopes.contextFromDto('account', { scopes: [{ definition: report, key: 'room', value: '1' }] }),
	)
	const musicCtx = scopes.contextValues(
		scopes.contextFromDto('account', { scopes: [{ definition: music, key: 'room', value: '1' }] }),
	)
	expect(ownerEffect(compiled, reportCtx, 100, action.word, action.bit)).toBe(1)
	expect(ownerEffect(compiled, musicCtx, 100, action.word, action.bit)).toBe(-1)
})

it('uses the compiled action defaults when no policy tier matches the context', () => {
	const f = fixture()
	const facts: Facts = {
		direct: [grant(f.actions[0]!, '*', 'deny', G1)],
		members: [],
		roleGrants: new Map(),
	}
	const { view, binding } = bind(f, facts, {}, () => 100)
	expect(binding.tiers).toHaveLength(0)
	const expected = f.descriptors.map((action) => action.defaultEffect === 'allow')
	expect(f.descriptors.map((action) => view.can(action))).toEqual(expected)
	expect(view.can({ ...f.descriptors[0]!, defaultEffect: 'allow' })).toBe(false)
	const words = view.allowedWords()!
	const defaults = f.catalog.defaultAllowWords
	expect(words).toEqual(defaults)
	const initial = defaults[0]!
	words[0] = ~initial
	expect(defaults[0]).toBe(initial)
})

it('locks six layers and expires the bound view at its first change', () => {
	const f = fixture()
	const action = f.actions[0]!
	const handle = f.descriptors[0]!
	const context = { guild: '1', channel: '1' }
	let now = 100
	const clock = () => now
	const facts: Facts = {
		direct: [
			grant(action, '*', 'deny'),
			grant(action, 'p.*', 'deny'),
			grant(action, 'p.deep.*', 'deny'),
			grant(action, action.action, 'allow'),
		],
		members: [
			membership(4, G1, 180),
			membership(4, C1, 120),
			membership(5, C1, 150),
			membership(6, [], 140),
			membership(6, BOTH),
		],
		roleGrants: new Map([
			[1, [grant(action, '*', 'deny')]],
			[4, [grant(action, '*', 'deny', [], 300)]],
			[5, [grant(action, '*', 'allow', C1), grant(action, 'p.*', 'deny', G1, 130)]],
			[6, [grant(action, '*', 'allow', BOTH)]],
		]),
	}
	const subject = () => bind(f, facts, context, clock).view
	expect(subject().can(handle)).toBe(true)
	facts.direct.length = 0
	expect(subject().can(handle)).toBe(true)
	expect(
		subject()
			.roleSummary()!
			.roles.find(({ roleId }) => roleId === 6)?.expiresAt,
	).toBeNull()
	facts.roleGrants.delete(6)
	const view = subject()
	expect(view.expiresAt).toBe(130)
	expect(view.can(handle)).toBe(false)
	expect(view.roleSummary()?.maxRank).toBe(16)
	now = 120 // Redundant 120 expiry for role 4.
	expect(view.roleSummary()).toBeDefined()
	now = 130
	expect(view.roleSummary()).toBeUndefined()
	expect(() => view.allowedWords()).toThrow(expect.objectContaining({ reason: 'stale_view' }))
	expect(subject().can(handle)).toBe(false)
	facts.roleGrants.set(5, [grant(action, '*', 'deny')])
	facts.members.push(membership(5))
	expect(subject().can(handle)).toBe(false)
	facts.direct.push(grant(action, '*', 'deny', G1), grant(action, action.action, 'allow', C1))
	expect(subject().can(handle)).toBe(false)
	f.source.removeDefinition(report)
	const released = bind(f, facts, context, clock).view
	expect(released.can(handle)).toBe(false)
})

it('compares ranks strictly, including zero, and rejects stale comparison targets', () => {
	const f = fixture()
	const empty: Facts = { direct: [], members: [], roleGrants: new Map() }
	const normal = bind(f, empty, {}, () => 100).view
	const zero = bind(f, { ...empty, members: [membership(2)] }, {}, () => 100).view
	const unranked = bind(f, { ...empty, members: [membership(3)] }, {}, () => 100).view
	const high = bind(f, { ...empty, members: [membership(5)] }, {}, () => 100).view
	expect(zero.roleSummary(normal)?.outranks).toBe(true)
	expect(zero.roleSummary({ rank: 0 })?.outranks).toBe(false)
	expect(normal.roleSummary(zero)?.outranks).toBe(false)
	expect(unranked.roleSummary()?.maxRank).toBeNull()
	expect(unranked.roleSummary(normal)?.outranks).toBe(false)
	expect(high.roleSummary(zero)?.outranks).toBe(true)
	expect(high.roleSummary(high)?.outranks).toBe(false)
	expect(high.roleSummary({ rank: 20 })?.outranks).toBe(false)
	f.source.removeDefinition(report)
	expect(zero.roleSummary(normal)).toBeUndefined()
	expect(() => zero.allowedWords()).toThrow(expect.objectContaining({ reason: 'stale_view' }))
})

it('projects both subjects at the same instant and expires the comparison at the earlier deadline', () => {
	const f = fixture()
	const empty: Facts = { direct: [], members: [], roleGrants: new Map() }
	let now = 100
	let clockReads = 0
	const clock = () => {
		clockReads++
		return now
	}
	const actual = bind(f, { ...empty, members: [membership(2, [], 200)] }, {}, clock).view
	const target = bind(f, { ...empty, members: [membership(3, [], 150)] }, {}, clock).view

	clockReads = 0
	expect(actual.roleSummary(target)).toMatchObject({ outranks: true, expiresAt: 150 })
	expect(clockReads).toBe(1)
	now = 150
	expect(actual.roleSummary(target)).toBeUndefined()
	expect(actual.roleSummary()?.expiresAt).toBe(200)
})

describe('seeded exhaustive scan oracle', () => {
	for (const seed of [1, 77, 20261127]) {
		it(`compares every action across contexts and expiry boundaries for seed ${seed}`, () => {
			const f = fixture()
			let state = seed
			const next = (n: number) => {
				state = (Math.imul(state, 1664525) + 1013904223) >>> 0
				return state % n
			}
			const selectors: PermissionScopeSelectorDto[] = [
				[],
				C1,
				G1,
				BOTH,
				scope('channel', '2'),
				scope('guild', '2'),
				scope('channel', '1', '2', '3', '4', '5'),
				[
					{ key: 'channel', values: ['1', '2'] },
					{ key: 'guild', values: ['2'] },
				],
				scope('offline', '1'),
			]
			const at = [null, 100, 110, 200]
			const facts: Facts = { members: [], direct: [], roleGrants: new Map() }
			for (let owner = 0; owner <= roles.size; owner++) {
				const rows = new Map<string, GrantFact>()
				for (let i = 0; i < 127; i++) {
					const action = f.actions[next(f.actions.length)]!
					const patterns = [action.action, 'p.deep.*', 'p.*', 'q.*', '*', '**global**']
					const picked = patterns[next(patterns.length)]!
					const row: GrantFact =
						picked === '**global**'
							? {
									definitionKey: '*',
									pattern: '*',
									effect: next(3) ? 'allow' : 'deny',
									selectorJson: JSON.stringify(selectors[next(selectors.length)] ?? []),
									expiresAt: at[next(at.length)]!,
								}
							: grant(
									action,
									picked,
									next(3) ? 'allow' : 'deny',
									selectors[next(selectors.length)],
									at[next(at.length)],
								)
					rows.set(JSON.stringify([row.definitionKey, row.pattern, row.selectorJson]), row)
				}
				if (owner === 0) facts.direct = [...rows.values()]
				else {
					facts.roleGrants.set(owner, [...rows.values()])
					if (owner > 1)
						facts.members.push(
							membership(owner, selectors[next(selectors.length)], at[next(at.length)]),
							membership(owner, selectors[next(selectors.length)], at[next(at.length)]),
						)
				}
			}
			for (const guild of [undefined, '1', '2', '3']) {
				for (const channel of [undefined, '1', '2', '5', '6']) {
					const context = { ...(guild && { guild }), ...(channel && { channel }) }
					for (const now of [99, 100, 109, 110, 200]) {
						const { view, binding, direct } = bind(f, facts, context, () => now)
						const decisions = f.actions.map((action) => oracle(facts, action, context, now))
						const expected = decisions.map(({ allowed }) => allowed)
						const allWords = effectiveWords(binding.tiers, f.catalog.defaultAllowWords)
						const comparisons = {
							seed,
							context,
							now,
							cached: f.descriptors.map((descriptor) => view.can(descriptor)),
							direct: f.actions.map((action) => direct(action)),
							all: f.actions.map(({ word, bit }) => (allWords[word]! & bit) !== 0),
						}
						expect(comparisons).toEqual({
							seed,
							context,
							now,
							cached: expected,
							direct: expected,
							all: expected,
						})
					}
				}
			}
		})
	}
})

describe('static DAG role inheritance', () => {
	it('flattens multi-hop and diamond inheritance with scoped/timed memberships, rank precedence, and outranks', () => {
		const f = fixture()
		const a1 = f.actions[1]! // default deny
		const a2 = f.actions[2]! // default deny
		const a3 = f.actions[3]! // default deny
		const a5 = f.actions[5]! // default deny
		// Diamond + multi-hop: lead(5, rank 40) -> [modA(3, rank 20), modB(4, rank 20)] -> helper(2, rank 10)
		// Plus functional(6, rank null) -> modA(3, rank 20)
		const dagRoles = new Map<number, PermissionRole>([
			[
				1,
				{
					roleId: 1,
					name: '@everyone',
					rank: null,
					description: null,
					parentIds: [],
					isBase: true,
				},
			],
			[2, { roleId: 2, name: 'helper', rank: 10, description: null, parentIds: [], isBase: false }],
			[3, { roleId: 3, name: 'modA', rank: 20, description: null, parentIds: [2], isBase: false }],
			[4, { roleId: 4, name: 'modB', rank: 20, description: null, parentIds: [2], isBase: false }],
			[
				5,
				{ roleId: 5, name: 'lead', rank: 40, description: null, parentIds: [3, 4], isBase: false },
			],
			[
				6,
				{ roleId: 6, name: 'badge', rank: null, description: null, parentIds: [3], isBase: false },
			],
		])
		const ancestors = computeRoleAncestors(dagRoles)
		expect(ancestors.get(5)).toEqual([2, 3, 4])
		expect(ancestors.get(6)).toEqual([2, 3])
		expect(ancestors.get(2)).toBeUndefined()

		const facts: Facts = {
			direct: [],
			members: [
				// lead scoped to guild=1 expiring at 200
				membership(5, G1, 200),
				// helper permanent globally
				membership(2, [], null),
			],
			roleGrants: new Map([
				[2, [grant(a1, a1.action, 'allow'), grant(a2, a2.action, 'deny')]],
				[3, [grant(a2, a2.action, 'allow'), grant(a3, a3.action, 'allow')]],
				[4, [grant(a3, a3.action, 'deny'), grant(a5, a5.action, 'allow')]],
				[5, [grant(a3, a3.action, 'allow')]],
			]),
		}

		// Inside guild=1 at t=100: lead(40) + modA(20) + modB(20) + helper(10) active.
		// a1: helper allows; a2: modA(20) overrides helper(10) -> allow;
		// a3: lead(40) overrides modA/modB(20) -> allow; a5: modB allows.
		const inGuild = bind(f, facts, { guild: '1' }, () => 100, dagRoles, ancestors)
		expect(inGuild.subject.referencedRoleIds).toEqual(new Set([2, 3, 4, 5]))
		expect(inGuild.view.can(f.descriptors[1]!)).toBe(true)
		expect(inGuild.view.can(f.descriptors[2]!)).toBe(true)
		expect(inGuild.view.can(f.descriptors[3]!)).toBe(true)
		expect(inGuild.view.can(f.descriptors[5]!)).toBe(true)
		expect(inGuild.binding.maxRank).toBe(40)
		// Helper membership stays permanent (Infinity), while lead/modA/modB expire at 200.
		const summary = inGuild.view.roleSummary({ rank: 30 })!
		expect(summary.maxRank).toBe(40)
		expect(summary.outranks).toBe(true)
		expect(summary.roles.find((r) => r.roleId === 2)?.expiresAt).toBeNull()
		expect(summary.roles.find((r) => r.roleId === 3)?.expiresAt).toBe(200)

		// Outside guild=1 (guild=2): only permanent helper is active.
		const outGuild = bind(f, facts, { guild: '2' }, () => 100, dagRoles, ancestors)
		expect(outGuild.view.can(f.descriptors[1]!)).toBe(true)
		expect(outGuild.view.can(f.descriptors[2]!)).toBe(false)
		expect(outGuild.view.can(f.descriptors[5]!)).toBe(false)
		expect(outGuild.binding.maxRank).toBe(10)

		// Functional role (rank null) inheriting modA (rank 20) acquires maxRank 20.
		const badgeFacts: Facts = {
			direct: [],
			members: [membership(6, [], null)],
			roleGrants: facts.roleGrants,
		}
		const badgeView = bind(f, badgeFacts, {}, () => 100, dagRoles, ancestors)
		expect(badgeView.binding.maxRank).toBe(20)
		expect(badgeView.view.roleSummary(outGuild.view)?.outranks).toBe(true)
		expect(badgeView.view.can(f.descriptors[1]!)).toBe(true) // from helper via modA
		expect(badgeView.view.can(f.descriptors[2]!)).toBe(true) // modA(20) overrides helper(10)
	})

	for (const seed of [101, 202, 303]) {
		it(`matches the independent oracle across a random role DAG (seed ${seed})`, () => {
			let state = seed
			const next = (limit: number) => {
				state = (Math.imul(state, 1664525) + 1013904223) >>> 0
				return state % limit
			}
			const f = fixture()
			// Build a random acyclic DAG where edges only go from higher roleId to lower roleId (> 1).
			const dagRoles = new Map<number, PermissionRole>([
				[
					1,
					{
						roleId: 1,
						name: '@everyone',
						rank: null,
						description: null,
						parentIds: [],
						isBase: true,
					},
				],
			])
			const ranks = [null, 0, 5, 8, 8, 16]
			for (let id = 2; id <= 7; id++) {
				const parents: number[] = []
				for (let candidate = 2; candidate < id; candidate++) {
					if (next(2) === 0) parents.push(candidate)
				}
				dagRoles.set(id, {
					roleId: id,
					name: `role-${id}`,
					rank: ranks[id - 2]!,
					description: null,
					parentIds: parents,
					isBase: false,
				})
			}
			const ancestors = computeRoleAncestors(dagRoles)
			const selectors: PermissionScopeSelectorDto[] = [[], C1, G1, BOTH, scope('guild', '2')]
			const at = [null, 100, 150]
			const facts: Facts = { members: [], direct: [], roleGrants: new Map() }
			for (let owner = 0; owner <= 7; owner++) {
				const rows = new Map<string, GrantFact>()
				for (let i = 0; i < 40; i++) {
					const action = f.actions[next(f.actions.length)]!
					const patterns = [action.action, 'p.deep.*', 'p.*', '*']
					const pattern = patterns[next(patterns.length)]!
					const row = grant(
						action,
						pattern,
						next(3) ? 'allow' : 'deny',
						selectors[next(selectors.length)],
						at[next(at.length)],
					)
					rows.set(JSON.stringify([row.definitionKey, row.pattern, row.selectorJson]), row)
				}
				if (owner === 0) facts.direct = [...rows.values()]
				else {
					facts.roleGrants.set(owner, [...rows.values()])
					if (owner > 1 && next(2) === 0) {
						facts.members.push(
							membership(owner, selectors[next(selectors.length)], at[next(at.length)]),
						)
					}
				}
			}
			for (const guild of [undefined, '1', '2']) {
				for (const channel of [undefined, '1']) {
					const context = { ...(guild && { guild }), ...(channel && { channel }) }
					for (const now of [99, 100, 149, 150]) {
						const { view, binding, direct } = bind(
							f,
							facts,
							context,
							() => now,
							dagRoles,
							ancestors,
						)
						const expected = f.actions.map(
							(action) => oracle(facts, action, context, now, dagRoles, ancestors).allowed,
						)
						const allWords = effectiveWords(binding.tiers, f.catalog.defaultAllowWords)
						expect(f.descriptors.map((d) => view.can(d))).toEqual(expected)
						expect(f.actions.map((a) => direct(a))).toEqual(expected)
						expect(f.actions.map(({ word, bit }) => (allWords[word]! & bit) !== 0)).toEqual(
							expected,
						)
					}
				}
			}
		})
	}
})
