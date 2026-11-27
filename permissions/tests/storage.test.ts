import { BasePlugin, Plugin } from '@pluxel/core'
import { Sqlite } from '@pluxel/services/sqlite'
import { libsql } from '@pluxel/services/sqlite/libsql'
import { createTestHost } from '@pluxel/test'
import { createDiskFixture } from '@pluxel/test/fixtures'
import { expect, it } from 'vitest'
import { DEFAULT_GROUP_ID, PermissionsDatabase } from '../src/database.ts'
import { PermissionStorage, StorageCommitUnknown, StorageRevisionConflict } from '../src/storage.ts'

@Plugin()
class DatabaseProbe extends BasePlugin {
	async storage(beforeBatch?: (call: number) => Promise<void>) {
		const handle = await this.ctx.service(Sqlite).use(PermissionsDatabase)
		let calls = 0
		const store = new PermissionStorage(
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

const definitionKey = 'source:permissions-test/reports.ts::Reports'
const report = { definitionKey, scopeKey: '', pattern: 'report.read' }

it('fences an earlier writer at the unchanged policy revision after a new Host activates', async () => {
	await using directory = await createDiskFixture({})
	const install = () => libsql({ directory: directory.path })
	await using initialHost = await createTestHost({ services: [install()] })
	await using replacementHost = await createTestHost({ services: [install()] })

	const reachedCommit = Promise.withResolvers<void>()
	const releaseCommit = Promise.withResolvers<void>()
	const initial = await initialHost.start(DatabaseProbe.nodeAddress())
	const first = await initial.storage(async (batch) => {
		// Activation and the rule preflight have already run. Pause just before the write batch.
		if (batch === 3) {
			reachedCommit.resolve()
			await releaseCommit.promise
		}
	})
	const owner = { kind: 'group', groupId: DEFAULT_GROUP_ID } as const
	const allow = { kind: 'set', ...report, effect: 'allow' } as const
	const pending = first.changeRules(owner, [allow], 0)
	try {
		await reachedCommit.promise
		const replacement = await replacementHost.start(DatabaseProbe.nodeAddress())
		const second = await replacement.storage()
		expect(await second.listRules(owner)).toEqual({ revision: 0, items: [] })

		releaseCommit.resolve()
		await expect(pending).rejects.toBeInstanceOf(StorageCommitUnknown)
		await expect(first.changeRules(owner, [], 0)).rejects.toBeInstanceOf(StorageCommitUnknown)
		expect(await second.listRules(owner)).toEqual({ revision: 0, items: [] })

		const deny = { ...allow, effect: 'deny' } as const
		expect(await second.changeRules(owner, [deny], 0)).toEqual({ revision: 1, changed: true })
		expect(await second.listRules(owner)).toEqual({
			revision: 1,
			items: [{ ...report, effect: 'deny' }],
		})
	} finally {
		releaseCommit.resolve()
		await pending.catch(() => {})
	}
})

it('fences rule changes with one revision and reads only applicable scopes', async () => {
	await using directory = await createDiskFixture({})
	await using host = await createTestHost({ services: [libsql({ directory: directory.path })] })
	const probe = await host.start(DatabaseProbe.nodeAddress())
	const store = await probe.storage()
	const owner = { kind: 'group', groupId: DEFAULT_GROUP_ID } as const
	const unrelatedScope = { ...report, scopeKey: 'B' }
	const allow = { kind: 'set', ...report, effect: 'allow' } as const
	const deny = { kind: 'set', ...unrelatedScope, effect: 'deny' } as const
	expect(await store.loadTopology()).toMatchObject({
		revision: 0,
		groups: [{ groupId: owner.groupId }],
	})
	expect(await store.changeRules(owner, [allow, deny], 0)).toEqual({ revision: 1, changed: true })
	expect(await store.changeRules(owner, [allow, deny], 1)).toEqual({ revision: 1, changed: false })
	await expect(store.changeRules(owner, [{ kind: 'revoke', ...report }], 0)).rejects.toBeInstanceOf(
		StorageRevisionConflict,
	)

	const query = { groupIds: [owner.groupId], definitionKey, scopeKey: 'A' }
	expect(await store.readGroupRules(query)).toEqual({
		revision: 1,
		rules: [{ ...report, groupId: owner.groupId, effect: 'allow' }],
		scopedGroupIds: [owner.groupId],
	})
	const first = await store.listRules(owner, { definitionKey, limit: 1 })
	expect(first).toEqual({ revision: 1, items: [{ ...report, effect: 'allow' }] })
	expect(await store.listRules(owner, { after: first.items[0] })).toEqual({
		revision: 1,
		items: [{ ...unrelatedScope, effect: 'deny' }],
	})

	expect(
		await store.changeRules(
			owner,
			[
				{ kind: 'revoke', ...report },
				{ ...deny, effect: 'allow' },
			],
			1,
		),
	).toEqual({ revision: 2, changed: true })
	expect(await store.readGroupRules(query)).toEqual({
		revision: 2,
		rules: [],
		scopedGroupIds: [owner.groupId],
	})
})

it('commits membership replacements and cascades as one revision', async () => {
	await using directory = await createDiskFixture({})
	await using host = await createTestHost({ services: [libsql({ directory: directory.path })] })
	const probe = await host.start(DatabaseProbe.nodeAddress())
	const store = await probe.storage()
	const parent = await store.createGroup(
		{ name: 'Editor', parentGroupId: DEFAULT_GROUP_ID, rank: 10 },
		0,
	)
	const child = await store.createGroup(
		{ name: 'Reviewer', parentGroupId: parent.groupId, rank: 0 },
		1,
	)
	const subjectKey = 'account:42'
	const local = { subjectKey, scopeKey: 'A', groupId: parent.groupId }
	const global = { ...local, scopeKey: '' }
	expect(await store.addMember(global, 2)).toEqual({ revision: 3, changed: true })
	expect(await store.addMember(local, 3)).toEqual({ revision: 4, changed: true })
	expect(await store.addMember(local, 4)).toEqual({ revision: 4, changed: false })
	const first = await store.listGroupMembers(parent.groupId, undefined, 1)
	expect(first.items).toEqual([global])
	const second = await store.listGroupMembers(parent.groupId, first.items[0])
	expect(second.items).toEqual([local])

	let failure: unknown
	try {
		await store.replaceSubjectGroups(subjectKey, 'A', [child.groupId, 999], 4)
	} catch (error) {
		failure = error
	}
	expect(failure).toBeInstanceOf(Error)
	expect(failure).not.toBeInstanceOf(StorageCommitUnknown)
	expect(await store.listSubjectGroups(subjectKey, 'A')).toEqual({ revision: 4, items: [local] })

	expect(await store.replaceSubjectGroups(subjectKey, 'A', [child.groupId], 4)).toEqual({
		revision: 5,
		changed: true,
	})
	const owner = { kind: 'subject', subjectKey } as const
	expect(
		await store.changeRules(
			owner,
			[
				{ kind: 'set', ...report, effect: 'allow' },
				{ kind: 'set', ...report, scopeKey: 'A', effect: 'deny' },
			],
			5,
		),
	).toEqual({ revision: 6, changed: true })
	expect(await store.deleteGroup(parent.groupId, 6)).toEqual({ revision: 7, changed: true })
	expect(await store.loadTopology()).toMatchObject({
		revision: 7,
		groups: [
			{ groupId: DEFAULT_GROUP_ID },
			{ groupId: child.groupId, parentGroupId: DEFAULT_GROUP_ID },
		],
	})
	const request = { subjectKey, definitionKey, scopeKey: 'A', patterns: ['report.read'] }
	expect(await store.readSubject(request)).toEqual({
		revision: 7,
		memberships: [{ ...local, groupId: child.groupId }],
		rules: [
			{ ...report, effect: 'allow' },
			{ ...report, scopeKey: 'A', effect: 'deny' },
		],
	})
	expect(await store.clearSubjectPolicy(subjectKey, 7)).toEqual({ revision: 8, changed: true })
	expect(await store.readSubject(request)).toEqual({ revision: 8, memberships: [], rules: [] })
})
