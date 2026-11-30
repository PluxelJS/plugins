import { createHash } from 'node:crypto'
import { copyFile, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import {
	BasePlugin,
	Plugin,
	formatPluginDefinitionReference,
	formatPluginNodeReference,
} from '@pluxel/core'
import {
	allOf,
	createContext,
	definePerm,
	Perm,
	permissions as installPermissions,
} from '@pluxel/services/permissions'
import { sqlite, Sqlite, type SqliteDriver } from '@pluxel/services/sqlite'
import { d1 } from '@pluxel/services/sqlite/d1'
import { migrateD1 } from '@pluxel/services/sqlite/d1/migrate'
import { libsql } from '@pluxel/services/sqlite/libsql'
import { createTestHost } from '@pluxel/test'
import { createDiskFixture } from '@pluxel/test/fixtures'
import { Miniflare } from 'miniflare'
import { expect, it, vi } from 'vitest'
import { BASE_ROLE_ID, Permissions } from '../src/index.ts'
import { PermissionsDatabase } from '../src/database.ts'
import { storeSelector } from '../src/policy-input.ts'
import {
	PolicyStore,
	roleOwner,
	StorageCommitUnknown,
	subjectOwner,
	type StoredChange,
} from '../src/policy-store.ts'
import { OwnerCache, ReadQueue } from '../src/owner-cache.ts'
import { PermissionCatalog } from '../src/catalog.ts'
import { CatalogFixture } from './catalog-fixture.ts'

@Plugin()
class DatabaseProbe extends BasePlugin {
	async open(beforeBatch?: (call: number) => Promise<void>) {
		const handle = await this.ctx.service(Sqlite).use(PermissionsDatabase)
		let calls = 0
		const store = new PolicyStore(
			beforeBatch
				? {
						supportsInteractiveTransactions: false,
						run: (use) =>
							handle.run((db) =>
								use(
									new Proxy(db, {
										get(target, key, receiver) {
											if (key !== 'batch') return Reflect.get(target, key, receiver)
											return async (queries: Parameters<typeof db.batch>[0]) => {
												await beforeBatch(++calls)
												return db.batch(queries)
											}
										},
									}),
								),
							),
					}
				: handle,
		)
		await store.activate()
		return store
	}
}

const projectDimension = definePerm.scope('scope', String)
const domainDimension = definePerm.scope('domain', BigInt)
const actions = definePerm.actions({
	read: { action: 'example.read', description: 'Read example', defaultEffect: 'deny' },
	admin: { action: 'example.admin', description: 'Administer example', defaultEffect: 'deny' },
})

@Plugin()
class D1Consumer extends BasePlugin {
	private readonly perm = this.ctx.service(Perm)
	readonly project = this.perm.registerScope(projectDimension)
	readonly domain = this.perm.registerScope(domainDimension)
	private readonly actions = this.perm.registerActions(actions)

	can(subjectKey: string, project: string) {
		return this.perm.can(
			this.actions.read,
			createContext(subjectKey, { scopes: [[this.project, project]] }),
		)
	}

	admin(subjectKey: string) {
		return this.perm.can(this.actions.admin, createContext(subjectKey))
	}
}

@Plugin()
class DuplicatePermissions extends Permissions {}

it('boots the initial migration with base-role checks and confirms SQLite query plans', async () => {
	using db = new DatabaseSync(':memory:')
	const schema = await readFile(new URL('../drizzle/0000_permissions.sql', import.meta.url), 'utf8')
	db.exec(schema)
	expect(db.prepare('select name, rank from permission_roles where role_id = 1').get()).toEqual({
		name: '@everyone',
		rank: null,
	})
	expect(() => db.exec('delete from permission_roles where role_id = 1')).toThrow(/base role/i)
	expect(() => db.exec('update permission_roles set role_id = 4 where role_id = 1')).toThrow(
		/base role ID/i,
	)
	expect(() => db.exec('update permission_roles set rank = 0 where role_id = 1')).toThrow(
		/constraint/i,
	)
	expect(() => db.exec("insert into permission_roles (name, rank) values ('Invalid', -1)")).toThrow(
		/constraint/i,
	)
	expect(() =>
		db.exec("insert into permission_roles (name, rank) values ('Invalid', 9007199254740992)"),
	).toThrow(/constraint/i)
	expect(() => db.exec("insert into permission_roles (name) values ('a' || char(0))")).toThrow(
		/constraint/i,
	)
	expect(() =>
		db.exec(
			"insert into permission_memberships (subject_key, role_id, selector_json, selector_hash) values ('user', 1, '[]', '')",
		),
	).toThrow(/constraint/i)
	for (const [query, expected] of [
		[
			"select * from permission_grants where owner_kind = 'role' and owner_id = '5'",
			/uq_grants_logical|idx_grants_by_owner_scope/,
		],
		[
			"select * from permission_grants where owner_kind = 'subject' and owner_id = 'abc' and primary_scope_key is null",
			/idx_grants_by_owner_scope/,
		],
		[
			"select * from permission_grants where owner_kind = 'subject' and owner_id = 'abc' and (primary_scope_key, primary_scope_val) in (select json_extract(fact.value, '$.key'), json_extract(fact.value, '$.value') from json_each('[{\"key\":\"scope\",\"value\":\"a\"}]') fact)",
			/idx_grants_by_owner_scope.*primary_scope_key.*primary_scope_val/,
		],
		[
			"select * from permission_grants where primary_scope_key = 'scope' and primary_scope_val = 'a' and grant_id > 42",
			/idx_grants_by_primary_scope/,
		],
		[
			"select * from permission_memberships where subject_key = 'user'",
			/uq_memberships_logical|idx_memberships_by_subject_scope/,
		],
		['select * from permission_memberships where role_id = 2', /idx_memberships_by_role/],
		[
			"select * from permission_memberships where primary_scope_key = 'scope' and primary_scope_val = 'a' and membership_id > 42",
			/idx_memberships_by_primary_scope/,
		],
		['delete from permission_grants where expires_at <= 100', /idx_grants_by_expiry/],
		['delete from permission_memberships where expires_at <= 100', /idx_memberships_by_expiry/],
	] as const) {
		const plan = db
			.prepare(`EXPLAIN QUERY PLAN ${query}`)
			.all()
			.map((row) => row.detail)
			.join('\n')
		expect(plan).toMatch(expected)
	}
})

it('reuses the default SQLite owner and preserves legacy row identities across Host restarts', async () => {
	await using directory = await createDiskFixture({})
	const node = Permissions.nodeAddress()
	const services = () => [sqlite(libsql({ directory: directory.path })), installPermissions()]
	{
		await using host = await createTestHost({ services: services() })
		await host.start(node)
	}
	const files = await readdir(directory.path)
	const databaseFiles = files.filter((path) => path.endsWith('.sqlite'))
	expect(databaseFiles).toHaveLength(1)
	{
		using db = new DatabaseSync(join(directory.path, databaseFiles[0]!))
		const definition = formatPluginDefinitionReference(D1Consumer.address())
		db.exec(`
			update policy_state set revision = 19 where id = 1;
			insert into permission_roles(role_id, name, rank) values (41, 'Legacy', 5);
		`)
		const legacySelector = [{ key: 'scope', values: ['legacy-project'] }]
		const offlineSelector = [{ key: 'offline.domain', values: ['old'] }]
		const canonical = (selector: typeof legacySelector) => {
			const json = JSON.stringify(selector)
			return [
				json,
				createHash('sha256').update(json).digest('hex'),
				selector[0]!.key,
				selector[0]!.values[0]!,
			] as const
		}
		const grant = db.prepare(`
			insert into permission_grants(grant_id, owner_kind, owner_id, definition_key, pattern, effect,
				selector_json, selector_hash, primary_scope_key, primary_scope_val)
			values (?, 'subject', 'legacy:42', ?, 'example.read', ?, ?, ?, ?, ?)
		`)
		grant.run(701, definition, 'allow', ...canonical(legacySelector))
		grant.run(702, definition, 'deny', ...canonical(offlineSelector))
		db.prepare(`
			insert into permission_memberships(membership_id, subject_key, role_id, selector_json, selector_hash,
				primary_scope_key, primary_scope_val)
			values (801, 'legacy:42', 41, ?, ?, ?, ?)
		`).run(...canonical(offlineSelector))
	}
	{
		await using host = await createTestHost({ services: services() })
		const [permissions, consumer] = await host.start([node, D1Consumer.nodeAddress()])
		expect(permissions.status()).toMatchObject({ policyRevision: 19, enforce: true })
		expect(await consumer.can('legacy:42', 'legacy-project')).toBe(true)
		expect(await consumer.can('legacy:42', 'other-project')).toBe(false)
		const { items } = await permissions.listGrants()
		expect(items.map(({ grantId, selector }) => [grantId, selector])).toEqual([
			[701, [{ key: 'scope', values: ['legacy-project'] }]],
			[702, [{ key: 'offline.domain', values: ['old'] }]],
		])
		const membership = await permissions.listSubjectRoles({ subjectKey: 'legacy:42' })
		expect(membership.items[0]?.membershipId).toBe(801)
		expect(
			await permissions.explain({
				definition: D1Consumer.address(),
				action: 'example.read',
				subjectKey: 'legacy:42',
				scopes: [{ key: 'scope', value: 'legacy-project' }],
			}),
		).toMatchObject({
			allowed: true,
			steps: expect.arrayContaining([
				expect.objectContaining({
					kind: 'grant',
					status: 'unregistered-scope',
					grant: expect.objectContaining({ grantId: 702 }),
				}),
				expect.objectContaining({
					kind: 'membership',
					status: 'unregistered-scope',
					membership: expect.objectContaining({ membershipId: 801 }),
				}),
			]),
		})
		const removedGrant = await permissions.revokeGrant({ grantId: 702, expectedRevision: 19 })
		expect(removedGrant.isOk() && removedGrant.value.policyRevision).toBe(20)
		const removedMembership = await permissions.revokeMembership({
			membershipId: 801,
			expectedRevision: 20,
		})
		expect(removedMembership.isOk() && removedMembership.value.policyRevision).toBe(21)
		expect(await permissions.listSubjectRoles({ subjectKey: 'legacy:42' })).toMatchObject({
			items: [],
		})
		const retained = await permissions.revokeGrant({
			owner: items[0]!.owner,
			definition: items[0]!.definition,
			pattern: items[0]!.pattern,
			selector: items[0]!.selector,
			expectedRevision: 21,
		})
		expect(retained.isOk() && retained.value.policyRevision).toBe(22)
		expect(await consumer.can('legacy:42', 'legacy-project')).toBe(false)
	}
})

it('keeps the current SQLite writer after a duplicate official provider cannot reserve the slot', async () => {
	await using directory = await createDiskFixture({})
	const node = Permissions.nodeAddress()
	const currentOwner = formatPluginNodeReference(node)
	const duplicate = DuplicatePermissions.nodeAddress()
	const duplicateOwner = formatPluginNodeReference(duplicate)
	const routed: string[] = []
	const open = libsql({ directory: directory.path })
	const sameStore: SqliteDriver = (owner, database, artifact) => {
		routed.push(owner)
		return open(currentOwner, database, artifact)
	}
	await using host = await createTestHost({ services: [sqlite(sameStore), installPermissions()] })
	const [permissions, consumer] = await host.start([node, D1Consumer.nodeAddress()])
	const grant = {
		owner: { kind: 'subject', subjectKey: 'existing:writer' },
		definition: D1Consumer.address(),
		pattern: 'example.read',
		effect: 'allow',
	} as const
	const initial = await permissions.setGrant({ ...grant, expectedRevision: 0 })
	expect(initial.isOk() && initial.value.policyRevision).toBe(1)
	expect(await consumer.can('existing:writer', 'any')).toBe(true)
	using activation = vi.spyOn(PolicyStore.prototype, 'activate')
	const failed = await host.commitExpectFail((change) => change.start(duplicate))
	expect(failed.lifecycleReport.issues).toContainEqual(
		expect.objectContaining({ kind: 'start-failed' }),
	)
	expect(routed).toEqual([currentOwner, duplicateOwner])
	expect(activation).not.toHaveBeenCalled()
	expect(permissions.status().policyRevision).toBe(1)
	const updated = await permissions.setGrant({ ...grant, effect: 'deny', expectedRevision: 1 })
	expect(updated.isOk() && updated.value.policyRevision).toBe(2)
	expect(await consumer.can('existing:writer', 'any')).toBe(false)
})

it('maps each old SQLite fork file to a separate default owner while retaining policy isolation', async () => {
	await using legacy = await createDiskFixture({})
	const node = Permissions.nodeAddress()
	const defaultOwner = formatPluginNodeReference(node)
	const library = libsql({ directory: legacy.path })
	const diskFile = (owner: string, lineage: string) =>
		createHash('sha256')
			.update(JSON.stringify([owner, lineage]))
			.digest('hex') + '.sqlite'
	for (const forkId of ['east', 'west']) {
		const oldOwner = formatPluginNodeReference({
			definition: node.definition,
			variant: 'fork',
			forkId,
		})
		const effect = forkId === 'east' ? 'allow' : 'deny'
		let lineage!: string
		const legacyOwner: SqliteDriver = (owner, database, artifact) => {
			expect(owner).toBe(defaultOwner)
			lineage = artifact.lineage
			return library(oldOwner, database, artifact)
		}
		{
			await using host = await createTestHost({
				services: [sqlite(legacyOwner), installPermissions()],
			})
			const [permissions] = await host.start([node, D1Consumer.nodeAddress()])
			const grant = await permissions.setGrant({
				owner: { kind: 'role', roleId: BASE_ROLE_ID },
				definition: D1Consumer.address(),
				pattern: 'example.read',
				effect,
				expectedRevision: 0,
			})
			expect(grant.isOk() && grant.value.policyRevision).toBe(1)
		}
		await using target = await createDiskFixture({})
		await copyFile(
			join(legacy.path, diskFile(oldOwner, lineage)),
			join(target.path, diskFile(defaultOwner, lineage)),
		)
		await using host = await createTestHost({
			services: [sqlite(libsql({ directory: target.path })), installPermissions()],
		})
		const permissions = await host.start(node, {
			initialConfig: { superSubjects: [`legacy:${forkId}`] },
		})
		const consumer = await host.start(D1Consumer.nodeAddress())
		expect(permissions.status().policyRevision).toBe(1)
		expect(await permissions.listGrants()).toMatchObject({
			items: [{ grantId: 1, effect, selector: [] }],
		})
		expect(await consumer.can('legacy:ordinary', 'any')).toBe(forkId === 'east')
		expect(await consumer.admin('legacy:east')).toBe(forkId === 'east')
		expect(await consumer.admin('legacy:west')).toBe(forkId === 'west')
		expect(
			await permissions.subjectRoleSummary({
				subjectKey: 'legacy:east',
				outranks: { subjectKey: 'legacy:west' },
			}),
		).toMatchObject({ maxRank: null, outranks: forkId === 'east' })
	}
	const legacyFiles = await readdir(legacy.path)
	expect(legacyFiles.filter((file) => file.endsWith('.sqlite'))).toHaveLength(2)
})

it('fences a delayed batch at the same revision after a new Host activates', async () => {
	await using directory = await createDiskFixture({})
	const install = () => sqlite(libsql({ directory: directory.path }))
	await using firstHost = await createTestHost({ services: [install()] })
	await using secondHost = await createTestHost({ services: [install()] })
	const reached = Promise.withResolvers<void>()
	const release = Promise.withResolvers<void>()
	const probe = await firstHost.start(DatabaseProbe.nodeAddress())
	const first = await probe.open(async (batch) => {
		if (batch === 3) {
			reached.resolve()
			await release.promise
		}
	})
	const owner = roleOwner(BASE_ROLE_ID)
	const change: StoredChange = {
		kind: 'set-grant',
		row: {
			...owner,
			definitionKey: 'package:test::Notes',
			pattern: '*',
			effect: 'allow',
			...storeSelector(new CatalogFixture().catalog.scopes, undefined),
			expiresAt: null,
		},
	}
	const pending = first.applyChanges([change], 0)
	try {
		await reached.promise
		const replacement = await secondHost.start(DatabaseProbe.nodeAddress())
		const second = await replacement.open()
		expect(await second.listGrants({ owner, after: 0, limit: 25 })).toEqual({
			revision: 0,
			rows: [],
		})
		release.resolve()
		await expect(pending).rejects.toBeInstanceOf(StorageCommitUnknown)
		expect(await second.listGrants({ owner, after: 0, limit: 25 })).toEqual({
			revision: 0,
			rows: [],
		})
		expect(await second.applyChanges([change], 0)).toMatchObject({ revision: 1 })
	} finally {
		release.resolve()
		await pending.catch(() => {})
	}
})

it('checks D1 binding limits, atomic chunks, typed selectors, expiry cleanup, and membership cascade on workerd SQLite', async () => {
	const runtime = new Miniflare({
		host: '127.0.0.1',
		port: 0,
		workers: [
			{
				config: {
					name: 'permissions-d1',
					compatibilityDate: '2026-11-03',
					manifest: {
						mainModule: 'worker.mjs',
						modules: {
							'worker.mjs': {
								type: 'esm',
								contents: 'export default { fetch() { return new Response(null) } }',
							},
						},
					},
					env: { DB: { type: 'd1', id: 'permissions' } },
				},
			},
		],
	})
	try {
		const binding = await runtime.getD1Database('DB')
		const node = Permissions.nodeAddress()
		const owner = formatPluginNodeReference(node)
		await migrateD1(binding, {
			owner,
			migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)),
		})
		let now = Date.now()
		using _mockClock = vi.spyOn(Date, 'now').mockImplementation(() => now)
		await using host = await createTestHost({
			services: [sqlite(d1({ [owner]: binding })), installPermissions()],
		})
		const [permissions, consumer] = await host.start([node, D1Consumer.nodeAddress()])
		const initial = await permissions.createRole({ name: 'Editor', rank: 7, expectedRevision: 0 })
		if (initial.isErr()) throw new Error(initial.error.message)
		const roleId = initial.value.roleId
		const definition = D1Consumer.address()
		const { project, domain } = consumer
		const expiry = Date.now() + 60_000
		const result = await permissions.applyChanges({
			expectedRevision: 1,
			changes: [
				...Array.from({ length: 105 }, (_, i) => ({
					kind: 'set-grant' as const,
					owner: { kind: 'role' as const, roleId },
					definition,
					pattern: 'example.read',
					effect: 'allow' as const,
					selector: project.eq(`set-${i}`),
				})),
				...Array.from({ length: 101 }, (_, i) => ({
					kind: 'assign-role' as const,
					subjectKey: `member-${i}`,
					roleId,
					selector: i
						? allOf(project.eq(`set-${i}`), domain.eq(11122233344455566677n))
						: project.eq('set-0'),
				})),
				{
					kind: 'set-grant',
					owner: { kind: 'subject', subjectKey: 'member-0' },
					definition,
					pattern: 'example.read',
					effect: 'deny',
					expiresAt: expiry,
				},
			],
		})
		if (result.isErr()) throw new Error(result.error.message)
		expect(result.value.policyRevision).toBe(2)
		expect(await consumer.can('member-0', 'set-0')).toBe(false)
		const bindingPage = await permissions.listRoleMembers({ roleId })
		expect(bindingPage.items).toHaveLength(50)
		const nextPage = await permissions.listRoleMembers({ roleId, cursor: bindingPage.nextCursor! })
		expect(nextPage.items).toHaveLength(50)
		const scoped = await permissions.listByScope({ key: 'scope', value: 'set-0' })
		expect(scoped.items).toHaveLength(2)

		now = expiry
		expect(await consumer.can('member-0', 'set-0')).toBe(true)
		const cleanup = await permissions.pruneExpired()
		expect(cleanup.isOk() && cleanup.value.policyRevision).toBe(3)
		expect(
			await permissions.listGrants({ owner: { kind: 'subject', subjectKey: 'member-0' } }),
		).toMatchObject({ items: [] })
		const deletion = await permissions.deleteRole({ roleId, expectedRevision: 3 })
		expect(deletion.isOk() && deletion.value.policyRevision).toBe(4)
		expect(await permissions.listGrants()).toMatchObject({ items: [] })
		expect(await permissions.listRoleMembers({ roleId })).toMatchObject({ items: [] })
	} finally {
		await runtime.dispose()
	}
}, 20_000)

it('limits read throughput and shares queue capacity with cancelable fence waiters', async () => {
	const reads = new ReadQueue()
	const done = Promise.withResolvers<void>()
	const fence = Promise.withResolvers<void>()
	let running = 0
	const active = Array.from({ length: 32 }, () =>
		reads.run(async () => {
			running++
			await done.promise
		}),
	)
	const aborter = new AbortController()
	const waiters = Array.from({ length: 1024 }, () =>
		reads.wait(fence.promise, aborter.signal).catch((error: unknown) => error),
	)
	expect(running).toBe(32)
	await expect(reads.run(async () => {})).rejects.toMatchObject({ code: 'OVERLOADED' })
	const reason = new Error('cancel read')
	aborter.abort(reason)
	expect(await Promise.all(waiters)).toEqual(waiters.map(() => reason))
	let queuedRan = false
	const queued = reads.run(async () => {
		queuedRan = true
	})
	expect(queuedRan).toBe(false)
	done.resolve()
	fence.resolve()
	await Promise.all([...active, queued])
	expect(queuedRan).toBe(true)
	await reads.stop()
	await expect(reads.run(async () => {})).rejects.toMatchObject({ code: 'NOT_READY' })
})

it('separates numeric role keys from subject keys even when only one entry fits', async () => {
	const reads = new ReadQueue()
	const catalog = new PermissionCatalog(new CatalogFixture())
	const cache = new OwnerCache(
		reads,
		catalog,
		() => 0,
		{ maxOwners: 1 },
		() => {},
	)
	const version = { policyRevision: 0, catalogRevision: catalog.revision, writeSeq: 0 }
	const read = async () => [{ grants: [], memberships: [] }]
	const verify = () => {}
	const [base] = await cache.load([roleOwner(BASE_ROLE_ID)], version, read, verify, undefined)
	expect(cache.get(BASE_ROLE_ID)).toBe(base)
	expect(cache.get('1')).toBeUndefined()
	const [subject] = await cache.load([subjectOwner('1')], version, read, verify, undefined)
	expect(cache.get('1')).toBe(subject)
	expect(cache.get(BASE_ROLE_ID)).toBeUndefined()
	await cache.load([roleOwner(BASE_ROLE_ID)], version, read, verify, undefined)
	cache.invalidate(new Set([BASE_ROLE_ID]))
	expect(cache.get(BASE_ROLE_ID)).toBeUndefined()
	await reads.stop()
})

it('charges a role replacement once when overlapping loads publish the same key', async () => {
	const reads = new ReadQueue()
	const catalog = new PermissionCatalog(new CatalogFixture())
	const cache = new OwnerCache(
		reads,
		catalog,
		() => 0,
		{ maxBytes: 4_500 },
		() => {},
	)
	const version = { policyRevision: 0, catalogRevision: catalog.revision, writeSeq: 0 }
	const read = async () => [{ grants: [], memberships: [] }]
	const verify = () => {}
	const base = roleOwner(BASE_ROLE_ID)
	const first = cache.load([base], version, read, verify, undefined)
	const second = cache.load([base], { ...version, writeSeq: 2 }, read, verify, undefined)
	const [initial] = await first
	const [replacement] = await second
	expect(replacement).not.toBe(initial)
	expect(cache.get(BASE_ROLE_ID)).toBe(replacement)

	const [visitor] = await cache.load([subjectOwner('visitor')], version, read, verify, undefined)
	expect(cache.get('visitor')).toBe(visitor)
	expect(cache.get(BASE_ROLE_ID)).toBe(replacement)
	await reads.stop()
})

it.each([{ maxOwners: 4 }, { maxBytes: 8_500 }])(
	'keeps roles warm through subject churn while enforcing the shared budget %j',
	async (budget) => {
		const reads = new ReadQueue()
		const catalog = new PermissionCatalog(new CatalogFixture())
		const cache = new OwnerCache(
			reads,
			catalog,
			() => 0,
			budget,
			() => {},
		)
		const version = { policyRevision: 0, catalogRevision: catalog.revision, writeSeq: 0 }
		const read = async () => [{ grants: [], memberships: [] }]
		const verify = () => {}
		const load = (owner: ReturnType<typeof roleOwner>) =>
			cache.load([owner], version, read, verify, undefined)
		const [base] = await load(roleOwner(BASE_ROLE_ID))
		const [editor] = await load(roleOwner(2))
		for (let index = 0; index < 12; index++) await load(subjectOwner(`guest-${index}`))
		expect(cache.get(BASE_ROLE_ID)).toBe(base)
		expect(cache.get(2)).toBe(editor)
		expect(cache.get('guest-9')).toBeUndefined()
		expect(cache.get('guest-10')).toBeDefined()
		const newest = cache.get('guest-11')
		expect(newest).toBeDefined()

		await load(roleOwner(3))
		await load(roleOwner(4))
		expect(cache.get('guest-10')).toBeUndefined()
		expect(cache.get('guest-11')).toBe(newest)
		expect(cache.get(2)).toBeUndefined()
		expect(cache.get(BASE_ROLE_ID)).toBe(base)

		cache.invalidate(new Set([BASE_ROLE_ID, 3, 4]))
		for (let index = 0; index < 3; index++) await load(subjectOwner(`new-${index}`))
		expect(cache.get('guest-11')).toBe(newest)
		await reads.stop()
	},
)
