import { parsePluginDefinitionReference } from '@pluxel/core'
import type { Perm, PermissionEngine } from '@pluxel/services/permissions'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { scopeDefinitions } from '../../../packages/services/src/permissions/definition.ts'
import type { PermissionScopeSelectorDto } from '../src/contracts.ts'
import { AccessView } from '../src/evaluator.ts'
import { contextKeys } from '../src/input.ts'
import { storeSelector } from '../src/policy-input.ts'
import {
	ownerKey,
	roleOwner,
	subjectOwner,
	type OwnerKey,
	type PolicyStore,
	type StoredGrant,
	type StoredMembership,
} from '../src/policy-store.ts'
import { PermissionRuntime } from '../src/runtime.ts'
import { CatalogFixture, createPermContext, fixtureScope } from '../tests/catalog-fixture.ts'
import { benchmarkOptions, measureWarmKernel, reportBenchmark } from './measure.ts'

const definitionKey = 'package:permissions-bench::Bench'
const definition = parsePluginDefinitionReference(definitionKey)
const actionName = (ordinal: number) => `report.action-${ordinal}`
const guildId = 'guild:11001234567890123456789'
const channelId = 78901234555
const guild = { key: 'guild', values: [guildId] }
const channel = { key: 'channel', values: [String(channelId)] }
const scoped = [channel, guild]
const expires = Number.MAX_SAFE_INTEGER

function memoryStore(scopes: PermissionEngine.ScopeCatalog, counters: { reads: number }) {
	type Records = { grants: StoredGrant[]; memberships: StoredMembership[] }
	const rows = new Map<OwnerKey, Records>()
	const empty: Records = { grants: [], memberships: [] }
	let nextId = 1

	function owner(id: OwnerKey) {
		let facts = rows.get(id)
		if (!facts) rows.set(id, (facts = { grants: [], memberships: [] }))
		return facts
	}

	function grant(
		id: OwnerKey,
		pattern: string,
		effect: StoredGrant['effect'],
		selector: PermissionScopeSelectorDto = [],
		expiresAt: number | null = null,
	) {
		owner(id).grants.push({
			grantId: nextId++,
			...(typeof id === 'number' ? roleOwner(id) : subjectOwner(id)),
			definitionKey,
			pattern,
			effect,
			...storeSelector(scopes, selector),
			expiresAt,
		})
	}

	function membership(
		subjectKey: string,
		roleId: number,
		selector: PermissionScopeSelectorDto = [],
		expiresAt: number | null = null,
	) {
		owner(subjectKey).memberships.push({
			membershipId: nextId++,
			subjectKey,
			roleId,
			...storeSelector(scopes, selector),
			expiresAt,
		})
	}

	grant(1, 'report.*', 'allow')
	grant(2, actionName(0), 'deny')
	grant(3, actionName(0), 'allow')
	grant(3, actionName(37), 'deny', [guild])
	grant(4, actionName(37), 'allow', [channel])
	grant(4, actionName(7), 'deny', scoped, expires)
	grant('direct', actionName(0), 'allow')
	for (const id of [2, 3, 4]) {
		membership('global', id)
		membership('direct', id)
	}
	membership('scoped', 2, [guild])
	membership('scoped', 3, scoped, expires)
	membership('scoped', 4, [channel])

	const store: Pick<PolicyStore, 'activate' | 'readOwners'> = {
		async activate() {
			return {
				revision: 1,
				nextRoleId: 5,
				roles: [
					{ roleId: 1, name: '@everyone', rank: null, description: null },
					{ roleId: 2, name: 'Reader', rank: 2, description: null },
					{ roleId: 3, name: 'Editor', rank: 10, description: null },
					{ roleId: 4, name: 'Moderator', rank: 10, description: null },
				],
				roleParents: [],
			}
		},
		async readOwners(owners) {
			counters.reads++
			return { revision: 1, rows: owners.map((entry) => rows.get(ownerKey(entry)) ?? empty) }
		},
	}
	// These read-only workloads exercise exactly these two store methods.
	return store as PolicyStore
}

function kernelFixture() {
	const counters = { reads: 0, encodes: 0, descriptions: 0 }
	const catalog = new CatalogFixture()
	// Observe encoding on the native context, including newly created events.
	function observeEncoding<Definition extends object>(declaration: Definition): Definition {
		const meta = scopeDefinitions.get(declaration)!
		const { codec } = meta
		scopeDefinitions.set(declaration, {
			...meta,
			codec: {
				...codec,
				encodeText(value) {
					counters.encodes++
					return codec.encodeText(value)
				},
			},
		})
		return declaration
	}
	const guildKey = catalog.addScope(observeEncoding(fixtureScope({ key: 'guild', type: String })))
	const channelKey = catalog.addScope(
		observeEncoding(fixtureScope({ key: 'channel', type: Number })),
	)
	const resource = catalog.addScope(
		observeEncoding(fixtureScope({ key: 'resource', type: BigInt })),
	)
	const project = catalog.addScope(observeEncoding(fixtureScope({ key: 'scope', type: String })))
	const description = () => {
		counters.descriptions++
		return 'Report action'
	}
	const actions = Array.from({ length: 160 }, (_, i) =>
		catalog.addAction(definition, actionName(i), 'deny', description),
	)
	const { scopes } = catalog.publish()
	const runtime = new PermissionRuntime(memoryStore(scopes, counters), catalog, {})
	const event = (subjectKey = 'plain') =>
		createPermContext(subjectKey, {
			scopes: [guildKey.of(guildId), channelKey.of(channelId)],
		})
	return { runtime, counters, scopes, event, resource, project, actions }
}

// CatalogFixture uses the source context implementation with the installed engine's facade types.
function engineContext(event: ReturnType<typeof createPermContext>): Perm.Context {
	return event as unknown as Perm.Context
}

describe('warm policy kernel', () => {
	const { runtime, counters, scopes, event, resource, project, actions } = kernelFixture()
	const context = event()
	const prepare = (input: typeof context) => contextKeys(scopes, engineContext(input))
	const plain = prepare(context)
	const global = prepare(event('global'))
	const matching = prepare(event('scoped'))
	const direct = prepare(event('direct'))
	const handle = actions[0]!
	const twoWords = Array.from({ length: 16 }, (_, i) => actions[(i % 2) * 32 + ((i * 7) & 31)]!)
	const fiveWords = Array.from({ length: 16 }, (_, i) => actions[(i % 5) * 32 + ((i * 7) & 31)]!)
	runtime.catalog.refresh()
	const slot = runtime.catalog.slot(handle)!
	let view: AccessView
	let roleView: AccessView

	beforeAll(async () => {
		await runtime.start()
		const encodes = counters.encodes
		expect(context.toScopes()).toEqual([
			{ key: 'channel', value: String(channelId) },
			{ key: 'guild', value: guildId },
		])
		expect(counters.encodes).toBe(encodes + 2)
		for (const request of [plain, global, matching, direct]) {
			expect(await runtime.can(handle, request.event)).toBe(true)
			expect(runtime.evaluate(slot, request)).toBe(true)
			const binding = await runtime.bind(request)
			expect(binding.roleSummary()?.roles).toHaveLength(request === plain ? 1 : 4)
			expect(runtime.bind(request)).toBeInstanceOf(AccessView)
		}
		view = await runtime.bind(plain)
		roleView = await runtime.bind(matching)
		expect(roleView.can(actions[37]!)).toBe(false)
		expect(roleView.roleSummary(view)?.outranks).toBe(true)
		expect(new Set(twoWords.map((action) => runtime.catalog.slot(action)!.word)).size).toBe(2)
		expect(new Set(fiveWords.map((action) => runtime.catalog.slot(action)!.word)).size).toBe(5)
		for (const action of [...twoWords, ...fiveWords]) expect(view.can(action)).toBe(true)
		expect(twoWords.filter((action) => roleView.can(action))).toEqual(twoWords)
		expect(counters.descriptions).toBe(0)
	})
	afterAll(() => runtime.stop())

	const cases: [string, (index: number) => unknown][] = [
		['create context with 2 scopes', () => event()],
		[
			'create context with 2 scopes and append 2 more',
			() => event().with(resource.of(123456789123456789n), project.of('rooms')),
		],
		[
			'append one scope to an existing 2-scope context',
			() => context.with(resource, 123456789123456789n),
		],
		['validate existing context', () => prepare(context)],
		['evaluate one compiled action, base role', () => runtime.evaluate(slot, plain)],
		['evaluate one compiled action, 3 global roles', () => runtime.evaluate(slot, global)],
		['evaluate one compiled action, 3 scoped roles', () => runtime.evaluate(slot, matching)],
		[
			'evaluate one compiled action, direct grant with 3 roles',
			() => runtime.evaluate(slot, direct),
		],
		['bind one view, base role', () => runtime.bind(plain)],
		['bind one view, 3 global roles', () => runtime.bind(global)],
		['bind one view, 3 scoped roles', () => runtime.bind(matching)],
		[
			'create context, validate and evaluate one action',
			() => runtime.evaluate(slot, prepare(event())),
		],
		[
			'create context, validate, bind and check 4 actions',
			(index) => {
				// beforeAll verifies that a warm bind on this subject returns its view synchronously.
				const access = runtime.bind(prepare(event('scoped'))) as AccessView
				let allowed = 0
				for (let i = 0; i < 4; i++) allowed += Number(access.can(twoWords[(index + i) & 15]!))
				return allowed
			},
		],
		['reused view.can, one action', () => view.can(handle)],
		[
			'reused view, count 16 actions spanning 2 words',
			() => {
				let allowed = 0
				for (const action of twoWords) allowed += Number(view.can(action))
				return allowed
			},
		],
		[
			'reused view, map 16 actions spanning 2 words',
			() => twoWords.map((action) => view.can(action)),
		],
		[
			'reused view, count 16 actions spanning 5 words',
			() => {
				let allowed = 0
				for (const action of fiveWords) allowed += Number(view.can(action))
				return allowed
			},
		],
		[
			'reused view, map 16 actions spanning 5 words',
			() => fiveWords.map((action) => view.can(action)),
		],
		[
			'reused scoped view, filter 16 allowed actions spanning 2 words',
			() => twoWords.filter((action) => roleView.can(action)),
		],
		[
			'reused scoped view, role summary with base-role comparison',
			() => roleView.roleSummary(view),
		],
	]

	test.for(cases)('%s', async ([name, operation], { bench }) => {
		const before = { ...counters }
		await measureWarmKernel(bench, name, operation)
		expect(counters).toEqual(before)
	})
})

test('propagate generation cancellation into a new event', async ({ bench }) => {
	const owner = new AbortController()
	const provider = new AbortController()
	const lifetime = AbortSignal.any([owner.signal, provider.signal])
	const event = () => createPermContext('member:known', { signal: new AbortController().signal })
	let incoming = event()
	let forwarded = incoming
	const cases = [
		bench('create native event with independent signal', () => {
			incoming = event()
		}),
		bench('create native event with independent signal and forward generation cancellation', () => {
			forwarded = event().withSignal(lifetime)
		}),
	] as const
	const result = await bench.compare(...cases, benchmarkOptions)
	for (const entry of cases) reportBenchmark(result.get(entry.name))
	provider.abort('provider stopped')
	expect(incoming.signal!.aborted).toBe(false)
	expect(forwarded.signal!.reason).toBe('provider stopped')
})

test('cold subject, cached base role, in-memory store', async ({ bench, onTestFinished }) => {
	const { runtime, counters, event, actions } = kernelFixture()
	onTestFinished(() => runtime.stop())
	await runtime.start()
	const handle = actions[0]!
	expect(await runtime.can(handle, engineContext(event()))).toBe(true)
	const reads = counters.reads
	let subjects = 0
	let last: Promise<boolean> | undefined
	const result = await bench(
		'cold subject, cached base role, in-memory store',
		{ async: true },
		() => {
			last = runtime.can(handle, engineContext(event(`cold:${++subjects}`)))
			return last
		},
	).run(benchmarkOptions)
	expect(await last).toBe(true)
	expect(counters.reads - reads).toBe(subjects)
	reportBenchmark(result)
})
