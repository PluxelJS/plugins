import { BasePlugin, Plugin } from '@pluxel/core'
import { libsql } from '@pluxel/services/sqlite/libsql'
import { createTestHost } from '@pluxel/test'
import { createDiskFixture } from '@pluxel/test/fixtures'
import { afterEach, expect, it, vi } from 'vitest'
import {
	Permissions,
	PermissionPageError,
	type PermissionEditReceipt,
	type PermissionEditResult,
	type PermissionHandle,
	type PermissionRequest,
} from '../src/index.ts'
import { PermissionStorage, StorageCommitUnknown } from '../src/storage.ts'

@Plugin({ forkable: true })
class Reports extends BasePlugin {
	exportAction!: PermissionHandle
	viewAction!: PermissionHandle
	constructor(readonly permissions: Permissions) {
		super()
	}

	protected override init() {
		this.exportAction = this.permissions.declare({ action: 'report.export' })
		this.viewAction = this.permissions.declare({ action: 'report.read', defaultEffect: 'allow' })
	}

	checkExport(request: PermissionRequest, handle = this.exportAction) {
		return this.permissions.check(handle, request)
	}
}

@Plugin()
class Broken extends BasePlugin {
	constructor(private readonly permissions: Permissions) {
		super()
	}
	protected override init() {
		this.permissions.declare({ action: 'broken.action' })
		throw new Error('broken init')
	}
}

@Plugin()
class ManyActions extends BasePlugin {
	constructor(private readonly permissions: Permissions) {
		super()
	}
	protected override init() {
		for (let i = 0; i < 52; i++) this.permissions.declare({ action: `test.action.${i}` })
	}
}

const subjectKey = 'chatbot:42'
const a = { subjectKey, scopeKey: 'project:A' } as const
const b = { subjectKey, scopeKey: 'project:B' } as const

function saved<T extends PermissionEditReceipt>(result: PermissionEditResult<T>): T {
	if (result.isErr()) throw new Error(result.error.message)
	return result.value
}

async function hostFor(directory: string) {
	return createTestHost({ services: [libsql({ directory })] })
}

afterEach(() => vi.restoreAllMocks())

it('exposes real scoped checks, inherited sources and direct override revocation across restart', async () => {
	await using dir = await createDiskFixture({})
	let groupId: number
	{
		await using host = await hostFor(dir.path)
		await host.start([Permissions.nodeAddress(), Reports.nodeAddress()])
		const permissions = host.require(Permissions.nodeAddress())
		const reports = host.require(Reports.nodeAddress())
		const definition = Reports.address()
		const catalog = await permissions.listActions({ definition })
		expect(catalog.items.map(({ action }) => action)).toEqual(['report.export', 'report.read'])
		expect(await reports.checkExport(a)).toBe(false)
		expect(await reports.permissions.check(reports.viewAction, b)).toBe(true)

		const parent = saved(await permissions.createGroup({ name: 'Review', expectedRevision: 0 }))
		const child = saved(
			await permissions.createGroup({
				name: 'Project review',
				rank: 20,
				parentGroupId: parent.groupId,
				expectedRevision: parent.policyRevision,
			}),
		)
		groupId = child.groupId
		const grant = saved(
			await permissions.setRule({
				owner: { kind: 'group', groupId: parent.groupId },
				definition,
				pattern: 'report.*',
				effect: 'allow',
				expectedRevision: child.policyRevision,
			}),
		)
		const binding = saved(
			await permissions.addGroupMember({ ...a, groupId, expectedRevision: grant.policyRevision }),
		)
		expect(await reports.checkExport(a)).toBe(true)
		expect(await reports.checkExport(b)).toBe(false)
		const explanation = await permissions.explain({ ...a, definition, action: 'report.export' })
		expect(explanation.source).toMatchObject({
			kind: 'group-rule',
			group: { groupId, rank: 20, bindingScopeKey: a.scopeKey, implicit: false },
			rule: {
				owner: { kind: 'group', groupId: parent.groupId },
				pattern: 'report.*',
				effect: 'allow',
			},
			inheritance: [groupId, parent.groupId],
		})
		const direct = {
			owner: { kind: 'subject', subjectKey } as const,
			definition,
			scopeKey: a.scopeKey,
			pattern: 'report.export',
		}
		const blocked = saved(
			await permissions.setRule({
				...direct,
				effect: 'deny',
				expectedRevision: binding.policyRevision,
			}),
		)
		expect(await reports.checkExport(a)).toBe(false)
		expect(await permissions.explain({ ...a, definition, action: 'report.export' })).toMatchObject({
			effect: 'deny',
			source: { kind: 'subject-rule', rule: direct },
		})
		saved(await permissions.revokeRule({ ...direct, expectedRevision: blocked.policyRevision }))
		expect(await reports.checkExport(a)).toBe(true)
		const members = await permissions.listGroupMembers({ groupId })
		expect(members.items).toEqual([{ ...a, groupId }])
	}
	{
		await using host = await hostFor(dir.path)
		await host.start([Permissions.nodeAddress(), Reports.nodeAddress()])
		const permissions = host.require(Permissions.nodeAddress())
		const reports = host.require(Reports.nodeAddress())
		expect(await reports.checkExport(a)).toBe(true)
		expect(await reports.checkExport(b)).toBe(false)
		const groups = await permissions.listSubjectGroups(a)
		expect(groups.items).toEqual([{ ...a, groupId }])
		saved(
			await permissions.clearSubjectPolicy({ subjectKey, expectedRevision: groups.policyRevision }),
		)
		expect(await reports.checkExport(a)).toBe(false)
	}
})

it('pins handles to their caller and generation and retains offline rules for editing', async () => {
	await using dir = await createDiskFixture({})
	await using host = await hostFor(dir.path)
	const fork = Reports.nodeAddress('second')
	await host.start([Permissions.nodeAddress(), Reports.nodeAddress(), fork])
	const permissions = host.require(Permissions.nodeAddress())
	const reports = host.require(Reports.nodeAddress())
	const second = host.require(fork)
	const definition = Reports.address()
	const owner = { kind: 'subject', subjectKey } as const
	const rule = { owner, definition, pattern: 'report.export' }
	const grant = saved(await permissions.setRule({ ...rule, effect: 'allow', expectedRevision: 0 }))
	expect(await reports.checkExport(a)).toBe(true)
	expect(await second.checkExport(a)).toBe(true)
	await expect(second.checkExport(a, reports.exportAction)).rejects.toThrow(/caller/)
	await expect(reports.checkExport(a, {} as PermissionHandle)).rejects.toThrow(/caller/)
	await expect(reports.checkExport({ ...a, scopeKey: '' })).rejects.toThrow(/scopeKey/)
	await expect(reports.checkExport({ ...a, subjectKey: 'a\0b' })).rejects.toThrow(/subjectKey/)
	const typo = { subjectKey, scope: a.scopeKey }
	await expect(reports.checkExport(typo)).rejects.toThrow(/field: scope/)

	await host.stop(Reports.nodeAddress())
	await expect(async () => reports.checkExport(a)).rejects.toThrow(
		/stopped|drain|unavailable|admission|generation/i,
	)
	expect(await second.checkExport(a)).toBe(true)
	await host.stop(fork)
	const offline = await permissions.listActions({ definition })
	expect(offline.items).toEqual([])
	expect(await permissions.explain({ ...a, definition, action: 'report.export' })).toMatchObject({
		effect: 'deny',
		source: { kind: 'undeclared-action' },
	})
	const retained = await permissions.listRules({ owner })
	expect(retained.items).toHaveLength(1)
	saved(await permissions.revokeRule({ ...rule, expectedRevision: grant.policyRevision }))

	const fresh = await host.start(Reports.nodeAddress())
	await expect(fresh.checkExport(a, reports.exportAction)).rejects.toThrow(/caller/)
	expect(await fresh.checkExport(a)).toBe(false)
	const oldHandle = fresh.exportAction
	await host.stop(Permissions.nodeAddress())
	await expect(async () => fresh.checkExport(a)).rejects.toThrow(
		/stopped|drain|unavailable|admission|generation/i,
	)
	await host.start([Permissions.nodeAddress(), Reports.nodeAddress()])
	const replacement = host.require(Reports.nodeAddress())
	await expect(replacement.checkExport(a, oldHandle)).rejects.toThrow(/caller/)
	expect(await replacement.checkExport(a)).toBe(false)
	await expect(host.start(Broken.nodeAddress())).rejects.toThrow(/broken init|failed|Broken/i)
	const failed = await host
		.require(Permissions.nodeAddress())
		.listActions({ definition: Broken.address() })
	expect(failed.items).toEqual([])
})

it('reuses global group bits across scopes and invalidates the first scoped exception', async () => {
	await using dir = await createDiskFixture({})
	await using host = await hostFor(dir.path)
	await host.start([Permissions.nodeAddress(), Reports.nodeAddress()])
	const permissions = host.require(Permissions.nodeAddress())
	const reports = host.require(Reports.nodeAddress())
	const group = saved(await permissions.createGroup({ name: 'Review', expectedRevision: 0 }))
	const owner = { kind: 'group', groupId: group.groupId } as const
	const key = { owner, definition: Reports.address(), pattern: 'report.export' }
	const grant = saved(
		await permissions.setRule({ ...key, effect: 'allow', expectedRevision: group.policyRevision }),
	)
	const bound = saved(
		await permissions.addGroupMember({
			subjectKey,
			groupId: group.groupId,
			expectedRevision: grant.policyRevision,
		}),
	)
	const subjects = vi.spyOn(PermissionStorage.prototype, 'readSubject')
	const rules = vi.spyOn(PermissionStorage.prototype, 'readGroupRules')
	expect(await reports.checkExport(a)).toBe(true)
	expect(await reports.checkExport(b)).toBe(true)
	expect(rules).toHaveBeenCalledTimes(1)
	expect(subjects).toHaveBeenCalledTimes(2)
	expect(await reports.checkExport(a)).toBe(true)
	expect(subjects).toHaveBeenCalledTimes(2)

	const unrelated = saved(
		await permissions.setRule({
			...key,
			owner: { kind: 'subject', subjectKey: 'someone-else' },
			effect: 'deny',
			expectedRevision: bound.policyRevision,
		}),
	)
	expect(await reports.checkExport(a)).toBe(true)
	expect(subjects).toHaveBeenCalledTimes(2)
	expect(rules).toHaveBeenCalledTimes(1)

	const change = saved(
		await permissions.setRule({
			...key,
			scopeKey: a.scopeKey,
			effect: 'deny',
			expectedRevision: unrelated.policyRevision,
		}),
	)
	expect(await reports.checkExport(a)).toBe(false)
	expect(await reports.checkExport(b)).toBe(true)
	saved(
		await permissions.revokeRule({
			...key,
			scopeKey: a.scopeKey,
			expectedRevision: change.policyRevision,
		}),
	)
	expect(await reports.checkExport(a)).toBe(true)
})

it('shares cold loads and discards facts collected before a completed revocation', async () => {
	await using dir = await createDiskFixture({})
	await using host = await hostFor(dir.path)
	await host.start([Permissions.nodeAddress(), Reports.nodeAddress()])
	const permissions = host.require(Permissions.nodeAddress())
	const reports = host.require(Reports.nodeAddress())
	const rule = {
		owner: { kind: 'subject', subjectKey } as const,
		definition: Reports.address(),
		pattern: 'report.export',
	}
	const grant = saved(await permissions.setRule({ ...rule, effect: 'allow', expectedRevision: 0 }))
	const read = PermissionStorage.prototype.readSubject
	const started = Promise.withResolvers<void>()
	const release = Promise.withResolvers<void>()
	const mocked = vi
		.spyOn(PermissionStorage.prototype, 'readSubject')
		.mockImplementationOnce(async function (this: PermissionStorage, input) {
			const captured = await read.call(this, input)
			started.resolve()
			await release.promise
			return captured
		})
	const controller = new AbortController()
	const first = reports.checkExport({ ...a, signal: controller.signal })
	await started.promise
	const second = reports.checkExport(a)
	controller.abort()
	await expect(first).rejects.toMatchObject({ name: 'AbortError' })
	expect(mocked).toHaveBeenCalledTimes(1)
	saved(await permissions.revokeRule({ ...rule, expectedRevision: grant.policyRevision }))
	release.resolve()
	expect(await second).toBe(false)
	expect(await reports.checkExport(a)).toBe(false)
})

it('keeps batch edits atomic, reports conflicts, and reloads after uncertain storage outcomes', async () => {
	await using dir = await createDiskFixture({})
	await using host = await hostFor(dir.path)
	await host.start([Permissions.nodeAddress(), Reports.nodeAddress()])
	const permissions = host.require(Permissions.nodeAddress())
	const reports = host.require(Reports.nodeAddress())
	const owner = { kind: 'subject', subjectKey } as const
	const rule = { definition: Reports.address(), pattern: 'report.export' }
	const initial = await permissions.applyRuleChanges({
		owner,
		expectedRevision: 0,
		changes: [
			{ ...rule, kind: 'set', effect: 'allow' },
			{ ...rule, kind: 'set', effect: 'allow', pattern: 'missing.action' },
		],
	})
	expect(initial.isErr() && initial.error.code).toBe('INVALID_POLICY')
	const afterInvalid = await permissions.listRules({ owner })
	expect(afterInvalid.items).toEqual([])
	const edits = await Promise.all([
		permissions.setRule({ owner, ...rule, effect: 'allow', expectedRevision: 0 }),
		permissions.setRule({ owner, ...rule, effect: 'deny', expectedRevision: 0 }),
	])
	expect(edits[0].isOk()).toBe(true)
	expect(edits[1].isErr() && edits[1].error).toMatchObject({
		code: 'REVISION_CONFLICT',
		currentRevision: 1,
	})
	expect(await reports.checkExport(a)).toBe(true)

	const change = PermissionStorage.prototype.changeRules
	vi.spyOn(PermissionStorage.prototype, 'changeRules').mockImplementationOnce(async function (
		this: PermissionStorage,
		...args
	) {
		await change.apply(this, args)
		throw new StorageCommitUnknown(new Error('response lost'))
	})
	const revoked = await permissions.revokeRule({ owner, ...rule, expectedRevision: 1 })
	expect(revoked.isErr() && revoked.error.code).toBe('COMMIT_UNKNOWN')
	vi.spyOn(PermissionStorage.prototype, 'activate').mockRejectedValueOnce(
		new Error('writer fence unavailable'),
	)
	await expect(reports.checkExport(a)).rejects.toThrow('writer fence unavailable')
	expect(await reports.checkExport(a)).toBe(false)
	expect(await permissions.listRules({ owner })).toMatchObject({ items: [], policyRevision: 2 })
})

it('discards captured group rules after a completed revocation', async () => {
	await using dir = await createDiskFixture({})
	await using host = await hostFor(dir.path)
	await host.start([Permissions.nodeAddress(), Reports.nodeAddress()])
	const permissions = host.require(Permissions.nodeAddress())
	const reports = host.require(Reports.nodeAddress())
	const groups = await permissions.listGroups()
	const defaultGroup = groups.items.find((group) => group.isDefault)!
	const rule = {
		owner: { kind: 'group', groupId: defaultGroup.groupId } as const,
		definition: Reports.address(),
		pattern: 'report.export',
	}
	const grant = saved(
		await permissions.setRule({
			...rule,
			effect: 'allow',
			expectedRevision: groups.policyRevision,
		}),
	)
	const read = PermissionStorage.prototype.readGroupRules
	const started = Promise.withResolvers<void>()
	const release = Promise.withResolvers<void>()
	vi.spyOn(PermissionStorage.prototype, 'readGroupRules').mockImplementationOnce(async function (
		this: PermissionStorage,
		input,
	) {
		const captured = await read.call(this, input)
		started.resolve()
		await release.promise
		return captured
	})
	const check = reports.checkExport(a)
	await started.promise
	saved(await permissions.revokeRule({ ...rule, expectedRevision: grant.policyRevision }))
	release.resolve()
	expect(await check).toBe(false)
	expect(await reports.checkExport(b)).toBe(false)
})

it('paginates catalog rows and rejects a cursor after registering a new definition', async () => {
	await using dir = await createDiskFixture({})
	await using host = await hostFor(dir.path)
	await host.start([Permissions.nodeAddress(), ManyActions.nodeAddress()])
	const permissions = host.require(Permissions.nodeAddress())
	const first = await permissions.listActions()
	expect(first.items).toHaveLength(50)
	const cursor = first.nextCursor!
	const next = await permissions.listActions({ cursor })
	expect(next.items).toHaveLength(2)
	expect(next.nextCursor).toBeNull()
	expect(new Set(first.items.concat(next.items).map((row) => row.action)).size).toBe(52)
	await host.start(Reports.nodeAddress())
	await expect(permissions.listActions({ cursor })).rejects.toBeInstanceOf(PermissionPageError)
})
