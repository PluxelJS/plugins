import { createHash } from 'node:crypto'
import { parsePluginDefinitionReference, type Context } from '@pluxel/core'
import { describe, expect, it } from 'vitest'
import { PermissionCatalog, type ActionSlot } from '../src/catalog.ts'
import { compactMask, readMaskAllow, readMaskDeny } from '../src/compact-mask.ts'
import {
	activeMemberships,
	compileOwner,
	type GrantFact,
	type MembershipFact,
} from '../src/compiler.ts'
import {
	BASE_ROLE_ID,
	type PermissionDecision,
	type PermissionHandle,
	type PermissionRole,
	type SerializedScopeSelector,
} from '../src/contracts.ts'
import {
	AccessView,
	bindPolicy,
	sortRoles,
	canFromRoles,
	ownerEffect,
	effectiveWords,
} from '../src/evaluator.ts'
import { requestKeys } from '../src/input.ts'
import {
	allOf,
	codecs,
	defineScopeKey,
	ScopeRegistry,
	type PermissionContext,
	type ScopeValueToken,
} from '../src/scope.ts'
import { sha256 } from '../src/sha256.ts'

const report = parsePluginDefinitionReference('package:permissions-test::Reports')
const music = parsePluginDefinitionReference('package:permissions-test::Music')
const roles = new Map<number, PermissionRole>(
	[null, 0, null, 8, 8, 16].map((rank, i) => [
		i + 1,
		{ roleId: i + 1, name: String(i + 1), rank, isBase: i === 0 },
	]),
)

function declaringCaller(definitionAddress = report) {
	const cleanup: (() => void)[] = []
	return {
		caller: {
			pluginInfo: { definitionAddress },
			effects: { defer: (dispose: () => void) => cleanup.push(dispose) },
		} as unknown as Context,
		release: () => {
			for (const dispose of cleanup) dispose()
		},
	}
}

function grant(
	action: ActionSlot,
	pattern: string,
	effect: 'allow' | 'deny',
	selector: SerializedScopeSelector = [],
	expiresAt: number | null = null,
): GrantFact {
	return {
		definitionKey: action.definitionKey,
		pattern,
		effect,
		selectorJson: JSON.stringify(selector),
		expiresAt,
	}
}

function membership(
	roleId: number,
	selector: SerializedScopeSelector = [],
	expiresAt: number | null = null,
): MembershipFact {
	return { roleId, selectorJson: JSON.stringify(selector), expiresAt }
}

function fixture() {
	const publication = { revision: 0 }
	const catalog = new PermissionCatalog(() => {
		publication.revision++
	})
	const account = declaringCaller()
	const definition = declaringCaller(music)
	const guild = catalog.scopes.register(defineScopeKey('guild', codecs.integerId))
	const channel = catalog.scopes.register(defineScopeKey('channel', codecs.bigintId))
	const handles: PermissionHandle[] = []
	for (let index = 0; index < 101; index++) {
		const name = index < 97 ? `p.deep.a${index}` : `q.a${index}`
		handles.push(catalog.declare(account.caller, name, index % 4 === 0 ? 'allow' : 'deny'))
		if (index === 30) catalog.declare(definition.caller, name, 'allow') // Different definition occupies bit 31.
	}
	const actions = handles.map((handle) => catalog.registration(handle, account.caller).action)
	return { catalog, account, definition, guild, channel, actions, handles, publication }
}

function scope(key: string, ...values: string[]): SerializedScopeSelector {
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
	return (JSON.parse(json) as SerializedScopeSelector).every((term) =>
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
	root: boolean,
): PermissionDecision {
	if (root) return { allowed: true, reason: 'super-subject' }
	function grants(rows: readonly GrantFact[], bindingUntil: number) {
		const buckets = new Map<
			string,
			{ specificity: number; effect: 'allow' | 'deny'; until: number }
		>()
		for (const rule of rows) {
			const lifetime = rule.expiresAt ?? Infinity
			if (
				rule.definitionKey !== action.definitionKey ||
				lifetime <= now ||
				!matches(rule.selectorJson, context)
			)
				continue
			const exact = rule.pattern === action.action
			const prefix =
				rule.pattern.endsWith('.*') && action.action.startsWith(rule.pattern.slice(0, -1))
			if (!exact && !prefix && rule.pattern !== '*') continue
			const score = exact ? 1000 : prefix ? rule.pattern.split('.').length : 0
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
		if ((row.expiresAt === null || row.expiresAt > now) && matches(row.selectorJson, context))
			memberships.set(
				row.roleId,
				Math.max(memberships.get(row.roleId) ?? 0, row.expiresAt ?? Infinity),
			)
	}
	const explicit = new Map<number, ReturnType<typeof grants>>()
	for (const [id, end] of memberships) {
		const level = roles.get(id)!.rank ?? 0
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
			return { allowed: false, reason: 'explicit-deny', ...(until !== Infinity ? { until } : {}) }
		}
		if (tier.some((entry) => entry.effect === 'allow')) return { allowed: true, reason: 'rule' }
	}
	return action.defaultEffect === 'allow'
		? { allowed: true, reason: 'default' }
		: { allowed: false, reason: 'default-deny' }
}

function bind(
	f: ReturnType<typeof fixture>,
	facts: Facts,
	context: Readonly<Record<string, string>>,
	clock: () => number,
	isSuperSubject = false,
) {
	const { catalog, guild, channel, account } = f
	const request = catalog.scopes.context([
		...(context.guild === undefined ? [] : [guild.value(Number(context.guild))]),
		...(context.channel === undefined ? [] : [channel.value(BigInt(context.channel))]),
	])
	const values = catalog.scopes.contextValues(request)
	const now = clock()
	const subject = compileOwner(facts.direct, facts.members, catalog, now)
	const indexes = new Map(
		[...roles.keys()].map((id) => [
			id,
			compileOwner(facts.roleGrants.get(id) ?? [], [], catalog, now),
		]),
	)
	const memberships = activeMemberships(subject, values, now)
	const selected = memberships.map(({ roleId: id, expiresAt }, source) => ({
		role: roles.get(id)!,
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
		isSuperSubject,
	}
	const binding = bindPolicy(selection)
	const view = new AccessView('account', binding, catalog, account.caller, 1, f.publication, clock)
	return {
		view,
		binding,
		direct: (action: ActionSlot) => {
			const effect = ownerEffect(subject, values, now, action.word, action.bit)
			return effect === 0
				? canFromRoles(action, values, now, memberships, roles, (id) => indexes.get(id), clock)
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
		expect(Object.keys(mask)).toEqual(['kind', 'word0', 'allow0', 'deny0', 'data'])
		expect(readMaskAllow(mask, words[0] ?? 1)).toBe(words.length > 0 ? 0x80000000 : 0)
		expect(readMaskDeny(mask, words.at(-1) ?? 1)).toBe(words.length > 0 ? 1 : 0)
		expect(readMaskAllow(mask, 99)).toBe(0)
		expect(readMaskDeny(mask, -2)).toBe(0)
	}
})

it('validates typed scope inputs and hashes canonical UTF-8 selectors with synchronous SHA-256', () => {
	const scopes = new ScopeRegistry(() => {})
	const guild = scopes.register(defineScopeKey('guild', codecs.integerId))
	const channel = scopes.register(defineScopeKey('channel', codecs.bigintId))
	expect(scopes.register(defineScopeKey('guild', codecs.integerId))).toBe(guild)
	expect(() => scopes.register(defineScopeKey('guild', codecs.stringId))).toThrow(TypeError)
	expect(() => scopes.context([guild.value(1), guild.value(2)])).toThrow(TypeError)
	expect(() => allOf(guild.eq(1), guild.eq(2))).toThrow(TypeError)
	expect(() => guild.eq(NaN)).toThrow(TypeError)
	expect(() => guild.oneOf([])).toThrow(TypeError)
	expect(() => guild.oneOf(Array(129).fill(0))).toThrow(TypeError)
	expect(() => scopes.defaultScope.eq('\ud800')).toThrow(TypeError)
	expect(() => scopes.defaultScope.eq('x\0')).toThrow(TypeError)
	const selector = scopes.serialize(
		allOf(guild.oneOf([2, -0, 0, 14]), channel.eq(123456789123456789123n)),
	)
	expect(selector).toEqual([
		{ key: 'channel', values: ['123456789123456789123'] },
		{ key: 'guild', values: ['0', '14', '2'] },
	])
	expect(() => new ScopeRegistry(() => {}).serialize(guild.eq(1))).toThrow(TypeError)
	expect(() => scopes.contextFromDto(scope('channel', '01'))).toThrow(TypeError)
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

it('keeps context payloads scoped and validates hidden request fields', () => {
	const scopes = new ScopeRegistry(() => {})
	const other = new ScopeRegistry(() => {})
	const guild = scopes.register(defineScopeKey('guild', codecs.stringId))
	const channel = scopes.register(defineScopeKey('channel', codecs.integerId))
	const resource = scopes.register(defineScopeKey('resource', codecs.bigintId))
	const values = [
		guild.value('server🌍'),
		channel.value(7),
		resource.value(123n),
		scopes.defaultScope.value('test'),
	]
	const context = scopes.context(values)
	values[0] = guild.value('different')
	expect(scopes.contextResources(scopes.contextValues(context))).toEqual([
		{ key: 'scope', value: 'test' },
		{ key: 'guild', value: 'server🌍' },
		{ key: 'channel', value: '7' },
		{ key: 'resource', value: '123' },
	])
	expect(() => scopes.context([...values, guild.value('again')])).toThrow(/Duplicate scope key/)
	expect(() => other.context([values[0]!])).toThrow(/another Permissions node/)
	expect(() => other.contextValues(context)).toThrow(/another Permissions node/)

	const forgedValue = Object.create(Object.getPrototypeOf(values[0]!)) as ScopeValueToken
	const forgedContext = Object.create(Object.getPrototypeOf(context)) as PermissionContext
	expect(() => scopes.context([forgedValue])).toThrow(TypeError)
	expect(() => scopes.contextValues(forgedContext)).toThrow(TypeError)

	const extra = Array.from({ length: 8 }, (_, index) =>
		scopes.register(defineScopeKey(`extra-${index}`, codecs.integerId)),
	)
	const wide = scopes.context([...values, ...extra.map((key, index) => key.value(index))])
	expect(scopes.contextResources(scopes.contextValues(wide))).toHaveLength(12)
	expect(scopes.contextValues(wide).get(11)).toBe(7)
	expect(scopes.contextValues(wide).get(12)).toBeUndefined()

	const request = { subjectKey: 'account', context }
	expect(requestKeys(scopes, request).subjectKey).toBe('account')
	const hidden = Object.defineProperty({ ...request }, 'scope', { value: 'unknown' })
	expect(() => requestKeys(scopes, hidden)).toThrow(/Unexpected request field: scope/)
	const symbol = { ...request, [Symbol('extra')]: true }
	expect(() => requestKeys(scopes, symbol)).toThrow(/Unexpected request field/)
})

it('merges overlapping memberships by latest expiry when many roles match', () => {
	const { catalog, guild, channel } = fixture()
	const context = catalog.scopes.contextValues(
		catalog.scopes.context([guild.value(1), channel.value(1n)]),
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
	const { catalog, guild, actions } = fixture()
	for (let index = 0; index < 128; index++)
		catalog.scopes.register(defineScopeKey(`extra-${index}`, codecs.integerId))
	const late = catalog.scopes.register(defineScopeKey('zone', codecs.integerId))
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
		const context = catalog.scopes.contextValues(
			catalog.scopes.context([guild.value(1), late.value(value)]),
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

it('locks six layers and uses the latest effective expiry among winning denies', () => {
	const f = fixture()
	const action = f.actions[0]!
	const handle = f.handles[0]!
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
	expect(subject().decide(handle)).toEqual({ allowed: true, reason: 'rule' })
	facts.direct.length = 0
	expect(subject().decide(handle)).toEqual({ allowed: true, reason: 'rule' })
	expect(
		subject()
			.roles()
			.find(({ roleId }) => roleId === 6)?.expiresAt,
	).toBe(Infinity)
	facts.roleGrants.delete(6)
	const view = subject()
	expect(view.expiresAt).toBe(130)
	expect(view.decide(handle)).toEqual({ allowed: false, reason: 'explicit-deny', until: 180 })
	expect(view.maxRank()).toBe(16)
	now = 120 // Redundant 120 expiry for role 4.
	expect(view.isFresh).toBe(true)
	now = 130
	expect(() => view.can(handle)).toThrow(expect.objectContaining({ code: 'STALE_VIEW' }))
	expect(subject().decide(handle)).toEqual({ allowed: false, reason: 'explicit-deny', until: 180 })
	facts.roleGrants.set(5, [grant(action, '*', 'deny')])
	facts.members.push(membership(5))
	expect(subject().decide(handle)).toEqual({ allowed: false, reason: 'explicit-deny' })
	facts.direct.push(grant(action, '*', 'deny', G1), grant(action, action.action, 'allow', C1))
	expect(subject().can(handle)).toBe(false)
	expect(bind(f, facts, context, clock, true).view.decide(handle)).toEqual({
		allowed: true,
		reason: 'super-subject',
	})
	f.account.release()
	const released = bind(f, facts, context, clock, true).view
	expect(released.decide(handle)).toEqual({ allowed: false, reason: 'undeclared' })
	expect(() => released.can({} as PermissionHandle)).toThrow(TypeError)
})

it('compares ranks strictly, including zero, and rejects stale comparison targets', () => {
	const f = fixture()
	const empty: Facts = { direct: [], members: [], roleGrants: new Map() }
	const normal = bind(f, empty, {}, () => 100).view
	const zero = bind(f, { ...empty, members: [membership(2)] }, {}, () => 100).view
	const unranked = bind(f, { ...empty, members: [membership(3)] }, {}, () => 100).view
	const root = bind(f, empty, {}, () => 100, true).view
	expect(zero.outranks(normal)).toBe(true)
	expect(zero.outranks({ rank: 0 })).toBe(false)
	expect(normal.outranks(zero)).toBe(false)
	expect(unranked.maxRank()).toBeNull()
	expect(unranked.outranks(normal)).toBe(false)
	expect(root.outranks(zero)).toBe(true)
	expect(root.outranks(root)).toBe(false)
	expect(root.outranks({ rank: Number.MAX_SAFE_INTEGER })).toBe(true)
	f.account.release()
	expect(() => zero.outranks(normal)).toThrow(expect.objectContaining({ code: 'STALE_VIEW' }))
})

it('keeps batched word results scoped to a fresh view even when a filter callback advances time', () => {
	const f = fixture()
	let now = 1
	const view = bind(
		f,
		{
			direct: [grant(f.actions[0]!, '*', 'allow', [], 2)],
			members: [],
			roleGrants: new Map(),
		},
		{},
		() => now,
	).view
	const offsets = [0, 32, 64, 0]
	const handles = offsets.map((index) => f.handles[index]!)
	const expected = handles.map((handle) => view.can(handle))
	expect(view.checkMany(handles)).toEqual(expected)
	expect(view.filterAllowed(offsets, (index) => f.handles[index]!)).toEqual(
		offsets.filter((_, index) => expected[index]),
	)
	const mapped: number[] = []
	expect(() =>
		view.filterAllowed(offsets, (index) => {
			mapped.push(index)
			if (index === 32) now = 2
			return f.handles[index]!
		}),
	).toThrow(expect.objectContaining({ code: 'STALE_VIEW' }))
	expect(mapped).toEqual([0, 32])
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
			const selectors: SerializedScopeSelector[] = [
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
					const patterns = [action.action, 'p.deep.*', 'p.*', 'q.*', '*']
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
						const root = now === 109 && guild === '3'
						const { view, binding, direct } = bind(f, facts, context, () => now, root)
						const decisions = f.actions.map((action) => oracle(facts, action, context, now, root))
						const expected = decisions.map(({ allowed }) => allowed)
						const many = view.checkMany(f.handles)
						const allWords = effectiveWords(binding.tiers, f.catalog.defaultAllowWords)
						const comparisons = {
							seed,
							context,
							now,
							cached: f.handles.map((handle) => view.can(handle)),
							many,
							direct: f.actions.map((action) => root || direct(action)),
							all: f.actions.map(({ word, bit }) => root || (allWords[word]! & bit) !== 0),
							decisions: f.handles.map((handle) => view.decide(handle)),
						}
						expect(comparisons).toEqual({
							seed,
							context,
							now,
							cached: expected,
							many: expected,
							direct: expected,
							all: expected,
							decisions,
						})
						expect(view.canAll([])).toBe(true)
						expect(view.canAny([])).toBe(false)
						expect(view.canAny(f.handles)).toBe(expected.includes(true))
						expect(view.filterAllowed(f.handles, (handle) => handle)).toEqual(
							f.handles.filter((_, i) => expected[i]),
						)
					}
				}
			}
		})
	}
})
