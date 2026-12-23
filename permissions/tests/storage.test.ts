import { createHash } from 'node:crypto'
import { copyFile, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import {
	BasePlugin,
	definePluginRef,
	Plugin,
	formatPluginDefinitionReference,
	formatPluginNodeReference,
} from '@pluxel/core'
import { defineHostService, installScopeService } from '@pluxel/host/application'
import { readDatabaseHistory } from '@pluxel/rolldown/database'
import {
	allOfScopes,
	createPermContext,
	definePluginPermissions,
	Perm,
	permissions as installPermissions,
} from '@pluxel/services/permissions'
import { sqlite, Sqlite } from '@pluxel/services/sqlite'
import { d1 } from '@pluxel/services/sqlite/d1'
import { migrateD1 } from '@pluxel/services/sqlite/d1/migrate'
import { libsql } from '@pluxel/services/sqlite/libsql'
import { createTestHost } from '@pluxel/test'
import { createDiskFixture } from '@pluxel/test/fixtures'
import { Miniflare } from 'miniflare'
import { expect, it, vi } from 'vitest'
import { BASE_ROLE_ID, PermissionsPlugin } from '../src/index.ts'
import { PermissionsDatabase } from '../src/database.ts'
import { storeSelector } from '../src/policy-input.ts'
import {
	PolicyStore,
	roleOwner,
	StorageCommitUnknown,
	subjectOwner,
	type StoredBatch,
} from '../src/policy-store.ts'
import { OwnerCache, ReadQueue } from '../src/owner-cache.ts'
import { PermissionCatalog } from '../src/catalog.ts'
import { CatalogFixture } from './catalog-fixture.ts'

@Plugin()
class DatabaseProbe extends BasePlugin {
	handle() {
		return this.ctx.service(Sqlite).use(PermissionsDatabase)
	}

	async open(beforeBatch?: (call: number) => Promise<void>) {
		const handle = await this.handle()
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

@Plugin()
class D1Consumer extends BasePlugin {
	private readonly perm = this.ctx.service(Perm)
	protected override init() {
		this.perm.register(d1Perms)
	}
	readonly project = d1Perms.scopes.scope
	readonly domain = d1Perms.scopes.domain

	can(subjectKey: string, project: string) {
		return this.perm.can(
			d1Perms.actions['example.read'],
			createPermContext(subjectKey, { scopes: [this.project.of(project)] }),
		)
	}

	admin(subjectKey: string) {
		return this.perm.can(d1Perms.actions['example.admin'], createPermContext(subjectKey))
	}
}

const D1ConsumerRef = definePluginRef<D1Consumer>()

const d1Perms = definePluginPermissions(D1ConsumerRef, {
	scopes: {
		scope: { type: String },
		domain: { type: BigInt },
	},
	actions: {
		'example.read': {
			description: 'Read example',
			defaultEffect: 'deny',
			scopes: ['scope'],
		},
		'example.admin': { description: 'Administer example', defaultEffect: 'deny' },
	},
})

@Plugin()
class DuplicatePermissions extends PermissionsPlugin {}

it('boots the initial migration with base-role checks and confirms SQLite query plans', async () => {
	using db = new DatabaseSync(':memory:')
	const schema = await readFile(new URL('../drizzle/0000_permissions.sql', import.meta.url), 'utf8')
	db.exec(schema)
	expect(
		db.prepare('select name, rank, description from permission_roles where role_id = 1').get(),
	).toEqual({
		name: '@everyone',
		rank: null,
		description: null,
	})
	expect(
		db.prepare('select revision, writer_epoch, next_role_id from policy_state where id = 1').get(),
	).toEqual({
		revision: 0,
		writer_epoch: 0,
		next_role_id: 2,
	})
	expect(() => db.exec('update policy_state set next_role_id = 1 where id = 1')).toThrow(
		/constraint/i,
	)
	expect(() =>
		db.exec("insert into permission_roles (role_id, name, description) values (2, 'Bad', '')"),
	).toThrow(/constraint/i)
	expect(() =>
		db.exec('insert into permission_role_parents (child_role_id, parent_role_id) values (2, 2)'),
	).toThrow(/constraint/i)
	expect(() =>
		db.exec('insert into permission_role_parents (child_role_id, parent_role_id) values (1, 2)'),
	).toThrow(/constraint/i)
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
	// Plugin-owned single-term selectors require primary_scope_key = definition || '#' || key.
	const ownedSelectorJson = JSON.stringify([
		{ definition: 'package:chat::Chat', key: 'channel', values: ['42'] },
	])
	const ownedHash = createHash('sha256').update(ownedSelectorJson).digest('hex')
	expect(() =>
		db
			.prepare(
				`insert into permission_grants (owner_kind, owner_id, definition_key, pattern, effect, selector_json, selector_hash, primary_scope_key, primary_scope_val)
				values ('subject', 'u1', 'package:chat::Chat', 'send', 'allow', ?, ?, 'channel', '42')`,
			)
			.run(ownedSelectorJson, ownedHash),
	).toThrow(/constraint/i)
	expect(() =>
		db
			.prepare(
				`insert into permission_grants (owner_kind, owner_id, definition_key, pattern, effect, selector_json, selector_hash, primary_scope_key, primary_scope_val)
				values ('subject', 'u1', 'package:chat::Chat', 'send', 'allow', ?, ?, 'package:chat::Chat#channel', '42')`,
			)
			.run(ownedSelectorJson, ownedHash),
	).not.toThrow()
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
			"select * from permission_grants where owner_kind = 'subject' and owner_id = 'abc' and (primary_scope_key, primary_scope_val) in (select json_extract(fact.value, '$.scopeId'), json_extract(fact.value, '$.value') from json_each('[{\"scopeId\":\"scope\",\"value\":\"a\"}]') fact)",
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
		[
			'select child_role_id from permission_role_parents where parent_role_id = 2',
			/idx_role_parents_by_parent/,
		],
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
	const services = () => [sqlite(libsql({ directory: directory.path })), installPermissions()]
	{
		await using host = await createTestHost({ services: services() })
		await host.start(PermissionsPlugin)
	}
	const files = await readdir(directory.path)
	const databaseFiles = files.filter((path) => path.endsWith('.sqlite'))
	expect(databaseFiles).toHaveLength(1)
	{
		using db = new DatabaseSync(join(directory.path, databaseFiles[0]!))
		const definition = formatPluginDefinitionReference(D1Consumer.definitionAddress())
		db.exec(`
			update policy_state set revision = 19 where id = 1;
			insert into permission_roles(role_id, name, rank) values (41, 'Legacy', 5);
		`)
		const legacySelector = [{ definition, key: 'scope', values: ['legacy-project'] }]
		const offlineSelector = [{ key: 'offline.domain', values: ['old'] }]
		const canonical = (
			selector: readonly { definition?: string; key: string; values: string[] }[],
		) => {
			const json = JSON.stringify(selector)
			const term = selector[0]!
			return [
				json,
				createHash('sha256').update(json).digest('hex'),
				term.definition ? `${term.definition}#${term.key}` : term.key,
				term.values[0]!,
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
		const [permissions, consumer] = await host.start([PermissionsPlugin, D1Consumer])
		expect(permissions.getStatus()).toMatchObject({ policyRevision: 19, enforce: true })
		expect(await consumer.can('legacy:42', 'legacy-project')).toBe(true)
		expect(await consumer.can('legacy:42', 'other-project')).toBe(false)
		const { items } = await permissions.listGrants({
			owner: { kind: 'subject', subjectKey: 'legacy:42' },
		})
		expect(items.map(({ grantId, selector }) => [grantId, selector])).toEqual([
			[
				701,
				[{ definition: D1Consumer.definitionAddress(), key: 'scope', values: ['legacy-project'] }],
			],
			[702, [{ key: 'offline.domain', values: ['old'] }]],
		])
		const membership = await permissions.listSubjectRoles({ subjectKey: 'legacy:42' })
		expect(membership.items[0]?.membershipId).toBe(801)
		expect(
			await permissions.explain(d1Perms.actions['example.read'], {
				subjectKey: 'legacy:42',
				scopes: [
					{ definition: D1Consumer.definitionAddress(), key: 'scope', value: 'legacy-project' },
				],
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
		const retainedGrant = items[0]!
		const retained = await permissions.revokeGrant({
			owner: retainedGrant.owner,
			target:
				retainedGrant.definition === '*'
					? { definition: '*', pattern: '*' }
					: { definition: retainedGrant.definition, pattern: retainedGrant.pattern },
			selector: retainedGrant.selector,
			expectedRevision: 21,
		})
		expect(retained.isOk() && retained.value.policyRevision).toBe(22)
		expect(await consumer.can('legacy:42', 'legacy-project')).toBe(false)
	}
})

it('keeps the current SQLite writer after a duplicate official provider cannot reserve the slot', async () => {
	await using directory = await createDiskFixture({})
	await using backingHost = await createTestHost({
		services: [sqlite(libsql({ directory: directory.path }))],
	})
	const probe = await backingHost.start(DatabaseProbe)
	const sharedHandle = await probe.handle()
	const currentOwner = formatPluginNodeReference(PermissionsPlugin.nodeAddress())
	const duplicateOwner = formatPluginNodeReference(DuplicatePermissions.nodeAddress())
	const routed: string[] = []
	const sharedSqlite = defineHostService({
		name: 'Sqlite',
		provides: [
			installScopeService(Sqlite, {
				create(owner) {
					const ownerRef = formatPluginNodeReference(owner.pluginInfo!.nodeAddress)
					return Object.freeze({
						async use<Definition extends Sqlite.Definition>(definition: Definition) {
							expect(definition).toBe(PermissionsDatabase)
							routed.push(ownerRef)
							return sharedHandle as unknown as Sqlite.Handle<Definition>
						},
					})
				},
			}),
		],
	})
	await using host = await createTestHost({ services: [sharedSqlite, installPermissions()] })
	const [permissions, consumer] = await host.start([PermissionsPlugin, D1Consumer])
	const grant = {
		owner: { kind: 'subject', subjectKey: 'existing:writer' },
		target: { definition: D1Consumer.definitionAddress(), pattern: 'example.read' },
		effect: 'allow',
	} as const
	const initial = await permissions.setGrant({ ...grant, expectedRevision: 0 })
	expect(initial.isOk() && initial.value.policyRevision).toBe(1)
	expect(await consumer.can('existing:writer', 'any')).toBe(true)
	using activation = vi.spyOn(PolicyStore.prototype, 'activate')
	const failed = await host.commitExpectFail((change) => change.start(DuplicatePermissions))
	expect(failed.lifecycleReport.issues).toContainEqual(
		expect.objectContaining({ kind: 'start_failed' }),
	)
	expect(routed).toEqual([currentOwner, duplicateOwner])
	expect(activation).not.toHaveBeenCalled()
	expect(permissions.getStatus().policyRevision).toBe(1)
	const updated = await permissions.setGrant({ ...grant, effect: 'deny', expectedRevision: 1 })
	expect(updated.isOk() && updated.value.policyRevision).toBe(2)
	expect(await consumer.can('existing:writer', 'any')).toBe(false)
})

it('maps each old SQLite fork file to a separate default owner while retaining policy isolation', async () => {
	await using legacy = await createDiskFixture({})
	const node = PermissionsPlugin.nodeAddress()
	const defaultOwner = formatPluginNodeReference(node)
	const { lineage } = await readDatabaseHistory(
		fileURLToPath(new URL('../drizzle', import.meta.url)),
		'sqlite',
	)
	const diskFile = (owner: string) =>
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
		await using seed = await createDiskFixture({})
		{
			await using host = await createTestHost({
				services: [sqlite(libsql({ directory: seed.path })), installPermissions()],
			})
			const [permissions] = await host.start([PermissionsPlugin, D1Consumer])
			const grant = await permissions.applyChanges({
				expectedRevision: 0,
				changes: [
					{
						kind: 'set-grant',
						owner: { kind: 'role', roleId: BASE_ROLE_ID },
						target: { definition: D1Consumer.definitionAddress(), pattern: 'example.read' },
						effect,
					},
					{
						kind: 'set-membership',
						subjectKey: `legacy:${forkId}`,
						role: { kind: 'role', roleId: 2 },
					},
				],
			})
			expect(grant.isOk() && grant.value.policyRevision).toBe(1)
		}
		await copyFile(join(seed.path, diskFile(defaultOwner)), join(legacy.path, diskFile(oldOwner)))
		await using target = await createDiskFixture({})
		await copyFile(join(legacy.path, diskFile(oldOwner)), join(target.path, diskFile(defaultOwner)))
		await using host = await createTestHost({
			services: [sqlite(libsql({ directory: target.path })), installPermissions()],
		})
		const permissions = await host.start(PermissionsPlugin)
		const consumer = await host.start(D1Consumer)
		expect(permissions.getStatus().policyRevision).toBe(1)
		expect(
			await permissions.listGrants({ owner: { kind: 'role', roleId: BASE_ROLE_ID } }),
		).toMatchObject({
			items: [{ effect, selector: [] }],
		})
		expect(await consumer.can('legacy:ordinary', 'any')).toBe(forkId === 'east')
		expect(await consumer.admin('legacy:east')).toBe(forkId === 'east')
		expect(await consumer.admin('legacy:west')).toBe(forkId === 'west')
		expect(
			await permissions.getSubjectRoleSummary(
				{ subjectKey: 'legacy:east' },
				{ outranks: { subjectKey: 'legacy:west' } },
			),
		).toMatchObject({ maxRank: forkId === 'east' ? 100 : null, outranks: forkId === 'east' })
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
	const probe = await firstHost.start(DatabaseProbe)
	const first = await probe.open(async (batch) => {
		if (batch === 3) {
			reached.resolve()
			await release.promise
		}
	})
	const owner = roleOwner(BASE_ROLE_ID)
	const batch: StoredBatch = {
		roleInserts: [],
		roleUpdates: [],
		roleDeletes: [],
		parentDeletes: [],
		parentInserts: [],
		changes: [
			{
				kind: 'set-grant',
				row: {
					...owner,
					definitionKey: 'package:test::Notes',
					pattern: '*',
					effect: 'allow',
					...storeSelector(new CatalogFixture().catalog.scopes, undefined),
					expiresAt: null,
				},
			},
		],
	}
	const pending = first.applyChanges(batch, 0)
	try {
		await reached.promise
		const replacement = await secondHost.start(DatabaseProbe)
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
		expect(await second.applyChanges(batch, 0)).toMatchObject({ revision: 1 })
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
		await migrateD1(binding, {
			owner: PermissionsPlugin,
			migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)),
		})
		let now = Date.now()
		using _mockClock = vi.spyOn(Date, 'now').mockImplementation(() => now)
		await using host = await createTestHost({
			services: [
				sqlite(d1([{ owner: PermissionsPlugin, database: binding }])),
				installPermissions(),
			],
		})
		const [permissions, consumer] = await host.start([PermissionsPlugin, D1Consumer])
		const initial = await permissions.createRole({ name: 'Editor', rank: 7, expectedRevision: 0 })
		if (initial.isErr()) throw new Error(initial.error.message)
		const roleId = initial.value.roleId
		const definition = D1Consumer.definitionAddress()
		const { project, domain } = consumer
		const expiry = Date.now() + 60_000
		const result = await permissions.applyChanges({
			expectedRevision: 1,
			changes: [
				...Array.from({ length: 105 }, (_, i) => ({
					kind: 'set-grant' as const,
					owner: { kind: 'role' as const, roleId },
					target: { definition, pattern: 'example.read' },
					effect: 'allow' as const,
					selector: project.eq(`set-${i}`),
				})),
				...Array.from({ length: 101 }, (_, i) => ({
					kind: 'set-membership' as const,
					subjectKey: `member-${i}`,
					role: { kind: 'role' as const, roleId },
					selector: i
						? allOfScopes(project.eq(`set-${i}`), domain.eq(11122233344455566677n))
						: project.eq('set-0'),
				})),
				{
					kind: 'set-grant',
					owner: { kind: 'subject', subjectKey: 'member-0' },
					target: { definition, pattern: 'example.read' },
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
		const scoped = await permissions.listByScope({ scope: d1Perms.scopes.scope.of('set-0') })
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
		expect(await permissions.listGrants({ owner: { kind: 'role', roleId } })).toMatchObject({
			items: [],
		})
		expect(await permissions.listRoleMembers({ roleId })).toMatchObject({ items: [] })

		// Unified atomic D1 batch: create parent + child roles, wire inheritance, grant via new-role, assign via roleRef.
		const unified = await permissions.applyChanges({
			expectedRevision: 4,
			changes: [
				{
					kind: 'create-role',
					ref: 'helper',
					name: 'Helper',
					rank: 5,
					description: 'First responder',
				},
				{
					kind: 'create-role',
					ref: 'mod',
					name: 'Moderator',
					rank: 20,
					parents: [{ kind: 'new-role', ref: 'helper' }],
				},
				{
					kind: 'set-grant',
					owner: { kind: 'new-role', ref: 'helper' },
					target: { definition, pattern: 'example.read' },
					effect: 'allow',
					selector: project.eq('alpha'),
				},
				{
					kind: 'set-membership',
					subjectKey: 'd1:mod',
					role: { kind: 'new-role', ref: 'mod' },
					selector: project.eq('alpha'),
				},
			],
		})
		if (unified.isErr()) throw new Error(unified.error.message)
		expect(unified.value.policyRevision).toBe(5)
		const helperId = unified.value.createdRoles!.helper!
		const modId = unified.value.createdRoles!.mod!
		expect(helperId).toBeGreaterThan(roleId)
		expect(modId).toBe(helperId + 1)
		expect(await consumer.can('d1:mod', 'alpha')).toBe(true)
		expect(await consumer.can('d1:mod', 'beta')).toBe(false)

		// Verify update-grant & update-membership preserve IDs while moving selectors on D1.
		const helperGrants = await permissions.listGrants({ owner: { kind: 'role', roleId: helperId } })
		const modMemberships = await permissions.listSubjectRoles({ subjectKey: 'd1:mod' })
		const grantId = helperGrants.items[0]!.grantId
		const membershipId = modMemberships.items[0]!.membershipId
		const edited = await permissions.applyChanges({
			expectedRevision: 5,
			changes: [
				{ kind: 'update-grant', grantId, selector: project.eq('beta') },
				{ kind: 'update-membership', membershipId, selector: project.eq('beta') },
			],
		})
		if (edited.isErr()) throw new Error(edited.error.message)
		expect(edited.value.policyRevision).toBe(6)
		expect(await consumer.can('d1:mod', 'alpha')).toBe(false)
		expect(await consumer.can('d1:mod', 'beta')).toBe(true)
		const helperGrantsAfter = await permissions.listGrants({
			owner: { kind: 'role', roleId: helperId },
		})
		expect(helperGrantsAfter.items[0]!.grantId).toBe(grantId)
		const modRoles = await permissions.listSubjectRoles({ subjectKey: 'd1:mod' })
		expect(modRoles.items[0]!.membershipId).toBe(membershipId)

		// Verify read models on D1.
		const overview = await permissions.getWorkspaceOverview()
		expect(overview.roles.find((r) => r.roleId === helperId)).toMatchObject({
			name: 'Helper',
			description: 'First responder',
			grantCount: 1,
			memberCount: 0,
			parentIds: [],
		})
		expect(overview.roles.find((r) => r.roleId === modId)).toMatchObject({
			name: 'Moderator',
			grantCount: 0,
			memberCount: 1,
			parentIds: [helperId],
		})
		const modPolicy = await permissions.getOwnerPolicy({ owner: { kind: 'role', roleId: modId } })
		expect(modPolicy.inheritedGrants).toHaveLength(1)
		expect(modPolicy.inheritedGrants[0]).toMatchObject({
			fromRoleId: helperId,
			viaRoleId: helperId,
			grant: { grantId },
		})
		const helperPolicy = await permissions.getOwnerPolicy({
			owner: { kind: 'role', roleId: helperId },
		})
		expect(helperPolicy.childRoleIds).toEqual([modId])
		const subjectsPage = await permissions.listPolicySubjects({ roleId: modId })
		expect(subjectsPage.items).toEqual([{ subjectKey: 'd1:mod', grantCount: 0, roleIds: [modId] }])

		// Deleting parent cascades permission_role_parents cleanly on D1.
		const delParent = await permissions.deleteRole({ roleId: helperId, expectedRevision: 6 })
		expect(delParent.isOk() && delParent.value.policyRevision).toBe(7)
		expect(await consumer.can('d1:mod', 'beta')).toBe(false)
		const modPolicyAfterDelete = await permissions.getOwnerPolicy({
			owner: { kind: 'role', roleId: modId },
		})
		expect(modPolicyAfterDelete.role?.parentIds).toEqual([])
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
	await expect(reads.run(async () => {})).rejects.toMatchObject({ reason: 'overloaded' })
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
	await expect(reads.run(async () => {})).rejects.toMatchObject({ reason: 'not_ready' })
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
		expect(cache.get('guest-11')).toBeDefined()
		const recent = cache.get('guest-10')
		expect(recent).toBeDefined()

		await load(roleOwner(3))
		await load(roleOwner(4))
		expect(cache.get('guest-11')).toBeUndefined()
		expect(cache.get('guest-10')).toBe(recent)
		expect(cache.get(2)).toBeUndefined()
		expect(cache.get(BASE_ROLE_ID)).toBe(base)

		cache.invalidate(new Set([BASE_ROLE_ID, 3, 4]))
		for (let index = 0; index < 3; index++) await load(subjectOwner(`new-${index}`))
		expect(cache.get('guest-10')).toBe(recent)
		await reads.stop()
	},
)

it('publishes a role replacement only after commit and restores the same graph on restart', async () => {
	await using directory = await createDiskFixture({})
	await using host = await createTestHost({
		services: [sqlite(libsql({ directory: directory.path })), installPermissions()],
	})
	const child = { kind: 'new-role', ref: 'child' } as const
	const oldParent = { kind: 'new-role', ref: 'old' } as const
	const newParent = { kind: 'new-role', ref: 'next' } as const
	const target = { definition: D1Consumer.definitionAddress(), pattern: 'example.read' }
	const subjectKey = 'member:reader'
	const [permissions, consumer] = await host.start([PermissionsPlugin, D1Consumer])
	const seed = await permissions.applyChanges({
		expectedRevision: 0,
		changes: [
			{ kind: 'create-role', ref: child.ref, name: 'Reader', parents: [oldParent] },
			{ kind: 'create-role', ref: oldParent.ref, name: 'Old' },
			{ kind: 'set-grant', owner: oldParent, target, effect: 'allow' },
			{ kind: 'set-membership', subjectKey, role: child },
		],
	})
	if (seed.isErr()) throw new Error(seed.error.message)
	expect(seed.value.createdRoles).toEqual({ child: 3, old: 4 })
	const before = await permissions.listRoles()
	expect(await consumer.can(subjectKey, 'alpha')).toBe(true)

	const reader = { kind: 'role', roleId: 3 } as const
	const previous = { kind: 'role', roleId: 4 } as const
	const cycle = await permissions.applyChanges({
		expectedRevision: 1,
		changes: [
			{ kind: 'set-role-parents', role: reader, parents: [previous] },
			{ kind: 'set-role-parents', role: previous, parents: [reader] },
		],
	})
	expect(cycle.isErr() && cycle.error).toMatchObject({
		code: 'invalid_policy',
		field: 'changes[1].parents',
	})

	const replace = [
		{ kind: 'delete-role', roleId: 4 },
		{ kind: 'update-role', roleId: 3, name: 'Editor', rank: 10 },
		{ kind: 'create-role', ref: newParent.ref, name: 'Next' },
		{ kind: 'set-role-parents', role: reader, parents: [newParent, newParent] },
	] as const
	const failed = await permissions.applyChanges({
		expectedRevision: 1,
		changes: [...replace, { kind: 'update-grant', grantId: 99, effect: 'deny' }],
	})
	expect(failed.isErr() && failed.error).toMatchObject({
		code: 'invalid_policy',
		field: 'changes[4].grantId',
	})
	expect(await permissions.listRoles()).toEqual(before)
	expect(await consumer.can(subjectKey, 'alpha')).toBe(true)

	const written = await permissions.applyChanges({ expectedRevision: 1, changes: replace })
	expect(written.isOk() && written.value).toEqual({
		policyRevision: 2,
		createdRoles: { next: 5 },
	})
	expect(await consumer.can(subjectKey, 'alpha')).toBe(false)
	const after = await permissions.listRoles()
	expect(after.items[2]).toMatchObject({
		name: 'Editor',
		rank: 10,
		parentIds: [5],
	})
	expect(before.items[2]).toMatchObject({ name: 'Reader', rank: null, parentIds: [4] })
	const unchanged = await permissions.setRoleParents({
		roleId: 3,
		parentIds: [5, 5],
		expectedRevision: 2,
	})
	expect(unchanged.isOk() && unchanged.value.policyRevision).toBe(2)

	await host.stop(PermissionsPlugin)
	const restored = await host.start(PermissionsPlugin)
	expect(await restored.listRoles()).toEqual(after)
	expect(await consumer.can(subjectKey, 'alpha')).toBe(false)
	const next = await restored.createRole({ name: 'Next ID', expectedRevision: 2 })
	expect(next.isOk() && next.value.roleId).toBe(6)
})

it('rejects a deep forward-reference cycle as an atomic policy error', async () => {
	await using directory = await createDiskFixture({})
	await using host = await createTestHost({
		services: [sqlite(libsql({ directory: directory.path })), installPermissions()],
	})
	const permissions = await host.start(PermissionsPlugin)
	// A long prefix leads into a two-node cycle. No transitive lists need to be materialized.
	const count = 10_000
	const result = await permissions.applyChanges({
		expectedRevision: 0,
		changes: Array.from({ length: count }, (_, index) => ({
			kind: 'create-role' as const,
			ref: String(index),
			name: `Role ${index}`,
			parents: [
				{ kind: 'new-role' as const, ref: String(index === count - 1 ? count - 2 : index + 1) },
			],
		})),
	})
	expect(result.isErr() && result.error).toMatchObject({
		code: 'invalid_policy',
		field: `changes[${count - 2}].parents`,
	})
	const next = await permissions.createRole({ name: 'Reader', expectedRevision: 0 })
	expect(next.isOk() && next.value).toMatchObject({ roleId: 3, policyRevision: 1 })
})

it('rejects a persisted inheritance cycle when loading the policy', async () => {
	await using directory = await createDiskFixture({})
	const services = () => [sqlite(libsql({ directory: directory.path })), installPermissions()]
	{
		await using host = await createTestHost({ services: services() })
		await host.start(PermissionsPlugin)
	}
	const files = await readdir(directory.path)
	const database = files.find((path) => path.endsWith('.sqlite'))!
	{
		using db = new DatabaseSync(join(directory.path, database))
		db.exec(`
			insert into permission_roles(role_id, name) values (3, 'A'), (4, 'B');
			insert into permission_role_parents(child_role_id, parent_role_id) values (3, 4), (4, 3);
			update policy_state set next_role_id = 5 where id = 1;
		`)
	}
	await using host = await createTestHost({ services: services() })
	const failed = await host.commitExpectFail((change) => change.start(PermissionsPlugin))
	expect(failed.lifecycleReport.issues).toContainEqual(
		expect.objectContaining({
			kind: 'start_failed',
			message: expect.stringContaining('Role inheritance cycle'),
		}),
	)
})

it('rejects DAG cycles, base-role inheritance, duplicate refs, and update key collisions atomically', async () => {
	await using directory = await createDiskFixture({})
	await using host = await createTestHost({
		services: [sqlite(libsql({ directory: directory.path })), installPermissions()],
	})
	const [permissions, consumer] = await host.start([PermissionsPlugin, D1Consumer])
	const definition = D1Consumer.definitionAddress()

	// Create A -> B -> C chain atomically.
	const initial = await permissions.applyChanges({
		expectedRevision: 0,
		changes: [
			{ kind: 'create-role', ref: 'c', name: 'C', rank: 10 },
			{
				kind: 'create-role',
				ref: 'b',
				name: 'B',
				rank: 20,
				parents: [{ kind: 'new-role', ref: 'c' }],
			},
			{
				kind: 'create-role',
				ref: 'a',
				name: 'A',
				rank: 30,
				parents: [{ kind: 'new-role', ref: 'b' }],
			},
			{
				kind: 'set-grant',
				owner: { kind: 'new-role', ref: 'c' },
				target: { definition, pattern: 'example.read' },
				effect: 'allow',
			},
			{
				kind: 'set-grant',
				owner: { kind: 'new-role', ref: 'c' },
				target: { definition, pattern: 'example.admin' },
				effect: 'deny',
			},
		],
	})
	if (initial.isErr()) throw new Error(initial.error.message)
	const { a, b, c } = initial.value.createdRoles!
	expect(initial.value.policyRevision).toBe(1)

	// Reject 3-cycle: C -> A.
	const cycle3 = await permissions.setRoleParents({
		roleId: c!,
		parentIds: [a!],
		expectedRevision: 1,
	})
	expect(cycle3.isErr() && cycle3.error).toMatchObject({
		code: 'invalid_policy',
		field: 'parents',
	})

	// Reject 2-cycle created inside a single batch using new-role refs.
	const newCycle = await permissions.applyChanges({
		expectedRevision: 1,
		changes: [
			{ kind: 'create-role', ref: 'x', name: 'X', parents: [{ kind: 'new-role', ref: 'y' }] },
			{ kind: 'create-role', ref: 'y', name: 'Y', parents: [{ kind: 'new-role', ref: 'x' }] },
		],
	})
	expect(newCycle.isErr() && newCycle.error).toMatchObject({
		code: 'invalid_policy',
		field: 'changes[0].parents',
	})

	// Reject self-loop, base role parent, base role child, duplicate ref, unknown ref.
	for (const bad of [
		permissions.setRoleParents({ roleId: a!, parentIds: [a!], expectedRevision: 1 }),
		permissions.setRoleParents({ roleId: a!, parentIds: [BASE_ROLE_ID], expectedRevision: 1 }),
		permissions.setRoleParents({ roleId: BASE_ROLE_ID, parentIds: [a!], expectedRevision: 1 }),
		permissions.applyChanges({
			expectedRevision: 1,
			changes: [
				{ kind: 'create-role', ref: 'dup', name: 'D1' },
				{ kind: 'create-role', ref: 'dup', name: 'D2' },
			],
		}),
		permissions.applyChanges({
			expectedRevision: 1,
			changes: [
				{
					kind: 'set-grant',
					owner: { kind: 'new-role', ref: 'missing' },
					target: { definition, pattern: 'example.read' },
					effect: 'allow',
				},
			],
		}),
	]) {
		const res = await bad
		expect(res.isErr() && res.error.code).toBe('invalid_policy')
	}

	// Reject update-grant colliding with another existing grant on the same owner/pattern/selector.
	const cGrants = await permissions.listGrants({ owner: { kind: 'role', roleId: c! } })
	const readGrant = cGrants.items.find((g) => g.pattern === 'example.read')!
	const collision = await permissions.applyChanges({
		expectedRevision: 1,
		changes: [{ kind: 'update-grant', grantId: readGrant.grantId, pattern: 'example.admin' }],
	})
	expect(collision.isErr() && collision.error).toMatchObject({
		code: 'invalid_policy',
		field: 'changes[0]',
	})

	// Revision stayed untouched at 1 throughout all rejected mutations.
	expect(permissions.getStatus().policyRevision).toBe(1)

	// Populate > 50 subjects to verify listPolicySubjects keyset pagination, query, and roleId filter.
	const seedSubjects = await permissions.applyChanges({
		expectedRevision: 1,
		changes: [
			...Array.from({ length: 55 }, (_, i) => ({
				kind: 'set-membership' as const,
				subjectKey: `user:${String(i).padStart(2, '0')}`,
				role: { kind: 'role' as const, roleId: i % 2 === 0 ? a! : b! },
			})),
			{
				kind: 'set-grant',
				owner: { kind: 'subject', subjectKey: 'user:00' },
				target: { definition, pattern: 'example.read' },
				effect: 'allow',
			},
			{
				kind: 'set-grant',
				owner: { kind: 'subject', subjectKey: 'only-grant:1' },
				target: { definition, pattern: 'example.read' },
				effect: 'deny',
			},
		],
	})
	if (seedSubjects.isErr()) throw new Error(seedSubjects.error.message)

	const p1 = await permissions.listPolicySubjects()
	expect(p1.items).toHaveLength(50)
	expect(p1.nextCursor).not.toBeNull()
	const p2 = await permissions.listPolicySubjects({ cursor: p1.nextCursor! })
	expect(p2.items).toHaveLength(6)
	expect(p2.nextCursor).toBeNull()
	const allSubjects = [...p1.items, ...p2.items]
	expect(allSubjects.find((s) => s.subjectKey === 'only-grant:1')).toEqual({
		subjectKey: 'only-grant:1',
		grantCount: 1,
		roleIds: [],
	})
	expect(allSubjects.find((s) => s.subjectKey === 'user:00')).toEqual({
		subjectKey: 'user:00',
		grantCount: 1,
		roleIds: [a!],
	})

	const filteredByQuery = await permissions.listPolicySubjects({ query: 'GRANT' })
	expect(filteredByQuery.items.map((s) => s.subjectKey)).toEqual(['only-grant:1'])
	const filteredByRole = await permissions.listPolicySubjects({ roleId: b! })
	expect(filteredByRole.items).toHaveLength(27)
	expect(filteredByRole.items.every((s) => s.roleIds.includes(b!))).toBe(true)

	// Verify consumer sees multi-hop inheritance through A -> B -> C.
	expect(await consumer.can('user:02', 'any')).toBe(true)
	expect(await consumer.admin('user:02')).toBe(false)
})
