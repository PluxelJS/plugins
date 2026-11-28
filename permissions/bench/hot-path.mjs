import assert from 'node:assert/strict'
import os from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// The optional source directory lets the same fixture measure a different checkout.
const root = process.argv[2] ?? fileURLToPath(new URL('../src', import.meta.url))
const modules = (name) => import(pathToFileURL(join(root, name + '.ts')).href)
const [{ PermissionRuntime }, { codecs, defineScopeKey }, inputs] = await Promise.all([
	modules('runtime'),
	modules('scope'),
	modules('input'),
])
const base = { roleId: 1, name: '@everyone', rank: null }
const roles = [
	base,
	{ roleId: 2, name: 'Reader', rank: 2 },
	{ roleId: 3, name: 'Editor', rank: 10 },
	{ roleId: 4, name: 'Moderator', rank: 10 },
]
const definition = {
	entry: { kind: 'package-root', packageName: 'permissions-bench' },
	exportName: 'Bench',
}
const caller = { pluginInfo: { definitionAddress: definition }, effects: { defer() {} } }
const pattern = (ordinal) => `report.action-${ordinal}`
const definitionKey = 'package:permissions-bench::Bench'
const until = Date.now() + 3_600_000
const guildId = 'guild:11001234567890123456789'
const channelId = 78901234555
const guild = { key: 'guild', values: [guildId] }
const channel = { key: 'channel', values: [String(channelId)] }
const scoped = [channel, guild]
const grant = (actionPattern, effect, terms = [], expiresAt = null) => ({
	definitionKey,
	pattern: actionPattern,
	effect,
	selectorJson: JSON.stringify(terms),
	expiresAt,
})
const membership = (roleId, terms = [], expiresAt = null) => ({
	roleId,
	selectorJson: JSON.stringify(terms),
	expiresAt,
})
const globalMemberships = [membership(2), membership(3), membership(4)]
const records = new Map([
	['1', { grants: [grant('report.*', 'allow')], memberships: [] }],
	['2', { grants: [grant(pattern(0), 'deny')], memberships: [] }],
	[
		'3',
		{ grants: [grant(pattern(0), 'allow'), grant(pattern(37), 'deny', [guild])], memberships: [] },
	],
	[
		'4',
		{
			grants: [grant(pattern(37), 'allow', [channel]), grant(pattern(7), 'deny', scoped, until)],
			memberships: [],
		},
	],
	['global', { grants: [], memberships: globalMemberships }],
	['direct', { grants: [grant(pattern(0), 'allow')], memberships: globalMemberships }],
	[
		'scoped',
		{
			grants: [],
			memberships: [membership(2, [guild]), membership(3, scoped, until), membership(4, [channel])],
		},
	],
])
const empty = { grants: [], memberships: [] }
let reads = 0
const runtime = new PermissionRuntime(
	{
		async activate() {
			return { revision: 1, roles }
		},
		async readOwners(owners) {
			reads++
			return { revision: 1, rows: owners.map(({ ownerId }) => records.get(ownerId) ?? empty) }
		},
	},
	{},
)
await runtime.start()

const scopes = runtime.catalog.scopes
const guildKey = scopes.register(defineScopeKey('guild', codecs.stringId))
const channelKey = scopes.register(defineScopeKey('channel', codecs.integerId))
const resource = scopes.register(defineScopeKey('resource', codecs.bigintId))
function newContext() {
	return scopes.context([guildKey.value(guildId), channelKey.value(channelId)])
}
const context = newContext()
const longContext = () =>
	scopes.context([
		guildKey.value(guildId),
		channelKey.value(channelId),
		resource.value(123456789123456789n),
		scopes.defaultScope.value('rooms'),
	])
// The reference revision validated requests inline in the plugin entry.
const prepare =
	inputs.requestKeys ??
	((registry, input) => {
		inputs.fields(input, ' subjectKey context signal ')
		return {
			subjectKey: inputs.textKey(input.subjectKey, 'subjectKey'),
			context: registry.contextValues(input.context),
			signal: inputs.requestSignal(input.signal),
		}
	})
const request = { subjectKey: 'plain', context }
const plain = prepare(scopes, request)
const global = prepare(scopes, { subjectKey: 'global', context })
const matching = prepare(scopes, { subjectKey: 'scoped', context })
const direct = prepare(scopes, { subjectKey: 'direct', context })
const handles = Array.from({ length: 160 }, (_, i) =>
	runtime.catalog.declare(caller, pattern(i), 'deny'),
)
const handle = handles[0]
const registration = runtime.catalog.registration(handle, caller)
const twoWords = Array.from({ length: 16 }, (_, i) => handles[(i & 1) * 32 + ((i * 7) & 31)])
const manyWords = Array.from({ length: 16 }, (_, i) => handles[(i % 5) * 32 + ((i * 7) & 31)])

for (const input of [plain, global, matching, direct])
	assert.equal(await runtime.can(registration, input), true)
const view = await runtime.access(plain, caller)
const roleView = await runtime.access(matching, caller)
const hotReads = reads
assert.equal(runtime.can(registration, plain), true)
assert.equal(roleView.decide(handles[37]).reason, 'explicit-deny')
assert.deepEqual(view.checkMany(twoWords), Array(16).fill(true))
assert.deepEqual(
	roleView.filterAllowed(twoWords, (item) => item),
	twoWords.filter((item) => roleView.can(item)),
)

const retained = Array.from({ length: 128 })
const use = (index, value) => (retained[index & 127] = value)
let sink = 0
const mapHandle = (item) => item
const cases = [
	[
		'context, 2 keys',
		(i) => {
			use(i, newContext())
		},
	],
	[
		'context, 4 keys',
		(i) => {
			use(i, longContext())
		},
	],
	[
		'request validation',
		(i) => {
			use(i, prepare(scopes, request))
		},
	],
	[
		'hot can, no roles',
		() => {
			sink += Number(runtime.can(registration, plain))
		},
	],
	[
		'hot can, 3 global roles',
		() => {
			sink += Number(runtime.can(registration, global))
		},
	],
	[
		'hot can, 3 scoped roles',
		() => {
			sink += Number(runtime.can(registration, matching))
		},
	],
	[
		'hot can, direct grant and 3 roles',
		() => {
			sink += Number(runtime.can(registration, direct))
		},
	],
	[
		'hot access, no roles',
		(i) => {
			use(i, runtime.access(plain, caller))
		},
	],
	[
		'hot access, 3 global roles',
		(i) => {
			use(i, runtime.access(global, caller))
		},
	],
	[
		'hot access, 3 scoped roles',
		(i) => {
			use(i, runtime.access(matching, caller))
		},
	],
	[
		'context + validation + can',
		() => {
			sink += Number(
				runtime.can(registration, prepare(scopes, { subjectKey: 'plain', context: newContext() })),
			)
		},
	],
	[
		'context + validation + access + 4 can',
		(i) => {
			const access = runtime.access(
				prepare(scopes, { subjectKey: 'scoped', context: newContext() }),
				caller,
			)
			for (let j = 0; j < 4; j++) sink += Number(access.can(twoWords[(i + j) & 15]))
		},
	],
	[
		'view.can, one cached word',
		() => {
			sink += Number(view.can(handle))
		},
	],
	[
		'view.can, 16 in 2 words',
		() => {
			for (let i = 0; i < 16; i++) sink += Number(view.can(twoWords[i]))
		},
	],
	[
		'view.checkMany, 16 in 2 words',
		(i) => {
			use(i, view.checkMany(twoWords))
		},
	],
	[
		'view.can, 16 in 5 words',
		() => {
			for (let i = 0; i < 16; i++) sink += Number(view.can(manyWords[i]))
		},
	],
	[
		'view.checkMany, 16 in 5 words',
		(i) => {
			use(i, view.checkMany(manyWords))
		},
	],
	[
		'view.filterAllowed, 16 in 2 words',
		(i) => {
			use(i, roleView.filterAllowed(twoWords, mapHandle))
		},
	],
	[
		'view.decide, scoped deny',
		(i) => {
			use(i, roleView.decide(handles[37]))
		},
	],
	[
		'view.outranks',
		() => {
			sink += Number(roleView.outranks(view))
		},
	],
]

const output = {}
const selected = process.env.PERMISSION_BENCH_CASE
for (const [name, invoke] of cases) {
	if (selected && name !== selected) continue
	// Give each case a separate call site so the driver can inline its operation.
	const run = Function(
		'invoke',
		'return function run(iterations) { for (let i = 0; i < iterations; i++) invoke(i) }',
	)(invoke)
	run(80_000)
	run(80_000)
	const sample = (iterations) => {
		const started = performance.now()
		run(iterations)
		return ((performance.now() - started) * 1e6) / iterations
	}
	const iterations = Math.max(80_000, Math.min(1_500_000, Math.round(30e6 / sample(100_000))))
	const samples = Array.from({ length: 9 }, () => sample(iterations)).sort((a, b) => a - b)
	output[name] = {
		median: +samples[4].toFixed(1),
		min: +samples[0].toFixed(1),
		max: +samples[8].toFixed(1),
		iterations,
	}
}
assert.ok(Object.keys(output).length > 0, 'No matching benchmark case')
assert.equal(reads, hotReads, 'Every timed operation must hit the warm cache')
await runtime.stop()
console.log(
	JSON.stringify(
		{ node: process.version, cpu: os.cpus()[0]?.model, sink, unit: 'ns/op', results: output },
		null,
		2,
	),
)
