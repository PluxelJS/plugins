import assert from 'node:assert/strict'
import os from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { CatalogFixture, createContext, fixtureScope } from '../tests/catalog-fixture.ts'

// The optional source directory lets the same fixture measure a different checkout.
const root = process.argv[2] ?? fileURLToPath(new URL('../src', import.meta.url))
const modules = (name) => import(pathToFileURL(join(root, name + '.ts')).href)
const [{ PermissionRuntime }, { contextKeys }] = await Promise.all([
	modules('runtime'),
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
let dto = 0
let translations = 0
const catalog = new CatalogFixture()
const guildKey = catalog.addScope(fixtureScope('guild', String))
const channelKey = catalog.addScope(fixtureScope('channel', Number))
const resource = catalog.addScope(fixtureScope('resource', BigInt))
const project = catalog.addScope(fixtureScope('scope', String))
const describe = () => {
	translations++
	return 'Report action'
}
const descriptors = Array.from({ length: 160 }, (_, i) =>
	catalog.addAction(definition, pattern(i), 'deny', describe),
)
catalog.publish()
const runtime = new PermissionRuntime(
	{
		async activate() {
			return { revision: 1, roles }
		},
		async readOwners(owners, options) {
			reads++
			if (options.context) dto++
			return { revision: 1, rows: owners.map(({ ownerId }) => records.get(ownerId) ?? empty) }
		},
	},
	catalog,
	{},
)
await runtime.start()

const scopes = catalog.catalog.scopes
const newContext = (subjectKey = 'plain') =>
	createContext(subjectKey, {
		scopes: [
			[guildKey, guildId],
			[channelKey, channelId],
		],
	})
const context = newContext()
const longContext = () => newContext().with([resource, 123456789123456789n], [project, 'rooms'])
const prepare = (event) => contextKeys(scopes, event)
const preparedWithEncodeCounter = (event) => ({
	...prepare(event),
	event: {
		toScopes: () => {
			dto++
			return event.toScopes()
		},
	},
})
const plain = preparedWithEncodeCounter(context)
const global = preparedWithEncodeCounter(newContext('global'))
const matching = preparedWithEncodeCounter(newContext('scoped'))
const direct = preparedWithEncodeCounter(newContext('direct'))
const handle = descriptors[0]
const twoWords = Array.from({ length: 16 }, (_, i) => descriptors[(i & 1) * 32 + ((i * 7) & 31)])
const manyWords = Array.from({ length: 16 }, (_, i) => descriptors[(i % 5) * 32 + ((i * 7) & 31)])

for (const input of [context, newContext('global'), newContext('scoped'), newContext('direct')])
	assert.equal(await runtime.can(handle, input), true)
const compiled = runtime.catalog.slot(handle)
const view = await runtime.access(context)
const roleView = await runtime.access(newContext('scoped'))
const hotReads = reads
const hotDto = dto
assert.equal(runtime.evaluate(compiled, plain), true)
assert.equal(roleView.can(descriptors[37]), false)
assert.deepEqual(
	twoWords.map((action) => view.can(action)),
	Array(16).fill(true),
)

const retained = Array.from({ length: 128 })
const use = (index, value) => (retained[index & 127] = value)
let sink = 0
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
		'append scope to 2 keys',
		(i) => {
			use(i, context.with(resource, 123456789123456789n))
		},
	],
	[
		'request validation',
		(i) => {
			use(i, prepare(context))
		},
	],
	[
		'hot can, no roles',
		() => {
			sink += Number(runtime.evaluate(compiled, plain))
		},
	],
	[
		'hot can, 3 global roles',
		() => {
			sink += Number(runtime.evaluate(compiled, global))
		},
	],
	[
		'hot can, 3 scoped roles',
		() => {
			sink += Number(runtime.evaluate(compiled, matching))
		},
	],
	[
		'hot can, direct grant and 3 roles',
		() => {
			sink += Number(runtime.evaluate(compiled, direct))
		},
	],
	[
		'hot access, no roles',
		(i) => {
			use(i, runtime.bind(plain))
		},
	],
	[
		'hot access, 3 global roles',
		(i) => {
			use(i, runtime.bind(global))
		},
	],
	[
		'hot access, 3 scoped roles',
		(i) => {
			use(i, runtime.bind(matching))
		},
	],
	[
		'context + validation + can',
		() => {
			sink += Number(runtime.evaluate(compiled, prepare(newContext())))
		},
	],
	[
		'context + validation + access + 4 can',
		(i) => {
			const access = runtime.bind(prepare(newContext('scoped')))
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
		'view.can batch, 16 in 2 words',
		(i) => {
			use(
				i,
				twoWords.map((action) => view.can(action)),
			)
		},
	],
	[
		'view.can, 16 in 5 words',
		() => {
			for (let i = 0; i < 16; i++) sink += Number(view.can(manyWords[i]))
		},
	],
	[
		'view.can batch, 16 in 5 words',
		(i) => {
			use(
				i,
				manyWords.map((action) => view.can(action)),
			)
		},
	],
	[
		'view.can filter, 16 in 2 words',
		(i) => {
			use(
				i,
				twoWords.filter((action) => roleView.can(action)),
			)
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
const warmSqlReads = reads - hotReads
const warmDtoOperations = dto - hotDto
assert.equal(warmSqlReads, 0, 'Every timed operation must hit the warm cache')
assert.equal(warmDtoOperations, 0, 'Warm checks must avoid DTO encoding and reads')
assert.equal(translations, 0, 'Warm checks must avoid description evaluation')
// A fresh subject forces a cache miss for each observation; the store is in-memory.
const coldSamples = []
for (let i = 0; i < 30; i++) {
	const start = performance.now()
	assert.equal(await runtime.can(handle, newContext(`cold:${i}`)), true)
	coldSamples.push((performance.now() - start) * 1e6)
}
coldSamples.sort((a, b) => a - b)

await runtime.stop()
console.log(
	JSON.stringify(
		{
			node: process.version,
			cpu: os.cpus()[0]?.model,
			sink,
			unit: 'ns/op',
			coldReadMedian: +coldSamples[15].toFixed(1),
			warmSqlReads,
			warmDtoOperations,
			warmDescriptionCalls: translations,
			results: output,
		},
		null,
		2,
	),
)
