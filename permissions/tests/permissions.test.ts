import { BasePlugin, definePluginRef, Plugin } from '@pluxel/core'
import {
	allOfScopes,
	createPermContext,
	definePluginPermissions,
	defineRootPermissionScope,
	formatPermissionScopeId,
	Perm,
	permissions as installPermissions,
} from '@pluxel/services/permissions'
import { sqlite } from '@pluxel/services/sqlite'
import { libsql } from '@pluxel/services/sqlite/libsql'
import { createTestHost } from '@pluxel/test'
import { createDiskFixture } from '@pluxel/test/fixtures'
import { afterEach, expect, it, vi } from 'vitest'
import {
	BASE_ROLE_ID,
	PermissionsPlugin,
	PermissionCursorStaleError,
	type PermissionEditReceipt,
	type PermissionEditResult,
} from '../src/index.ts'
import { PolicyStore, StorageCommitUnknown } from '../src/policy-store.ts'

vi.mock('../src/workbench-target.ts', () => {
	throw new Error('A headless Permissions node loaded the Workbench RPC target')
})

const guildDefinition = defineRootPermissionScope({ key: 'discord.guild', type: BigInt })
const projectDefinition = defineRootPermissionScope({ key: 'scope', type: String })
const describeRead = vi.fn(() => 'Read summary')
const guildId = 99123456789123456789123n
const subjectKey = 'member:A'
const subject = { kind: 'subject', subjectKey } as const
const base = { kind: 'role', roleId: BASE_ROLE_ID } as const

@Plugin()
class Reports extends BasePlugin {
	static readonly forkable = true
	private readonly perm = this.ctx.service(Perm)
	protected override init() {
		this.perm.register(reportPerms)
	}

	can(event: Perm.Context, action: Perm.Action = reportPerms.actions['report.export']) {
		return this.perm.can(action, event)
	}

	access(event: Perm.Context) {
		return this.perm.access(event)
	}
}

const ReportsRef = definePluginRef<Reports>()

const reportPerms = definePluginPermissions(ReportsRef, {
	actions: {
		'report.export': { description: 'Export details', defaultEffect: 'deny' },
		'report.read': { description: describeRead, defaultEffect: 'allow' },
	},
})

@Plugin()
class AnotherReports extends BasePlugin {
	private readonly perm = this.ctx.service(Perm)
	protected override init() {
		this.perm.register(anotherReportPerms)
	}

	can(key: string) {
		return this.perm.can(anotherReportPerms.actions['report.export'], createPermContext(key))
	}
}

const AnotherReportsRef = definePluginRef<AnotherReports>()

const anotherReportPerms = definePluginPermissions(AnotherReportsRef, {
	actions: {
		'report.export': { description: 'Export details', defaultEffect: 'deny' },
		'report.read': { description: describeRead, defaultEffect: 'allow' },
	},
})

@Plugin()
class DiscordScopes extends BasePlugin {
	readonly guild = discordPerms.scopes['discord.guild']

	protected override init() {
		this.ctx.service(Perm).register(discordPerms)
	}
}

const DiscordScopesRef = definePluginRef<DiscordScopes>()

const discordPerms = definePluginPermissions(DiscordScopesRef, {
	scopes: { 'discord.guild': { type: BigInt } },
})
const discordPluginGuild = discordPerms.scopes['discord.guild']

@Plugin()
class ManyActions extends BasePlugin {
	protected override init() {
		this.ctx.service(Perm).register(manyPerms)
	}
}

const ManyActionsRef = definePluginRef<ManyActions>()

const manyPerms = definePluginPermissions(ManyActionsRef, {
	actions: Object.fromEntries(
		Array.from({ length: 55 }, (_, index) => [
			`more.action.${index}`,
			{
				description: `Other action ${index}`,
				defaultEffect: 'deny' as const,
			},
		]),
	),
})

const definition = () => Reports.definitionAddress()
const request = { subjectKey }
const event = createPermContext(subjectKey)

function saved<T extends PermissionEditReceipt>(result: PermissionEditResult<T>): T {
	if (result.isErr()) throw new Error(result.error.message)
	return result.value
}

function hostFor(directory: string) {
	return createTestHost({
		services: [
			sqlite(libsql({ directory })),
			installPermissions({ scopes: [guildDefinition, projectDefinition] }),
		],
	})
}

afterEach(() => vi.restoreAllMocks())

it('isolates definition identity and policy across Host roots and keeps forks generation-owned', async () => {
	await using dir = await createDiskFixture({})
	await using otherDir = await createDiskFixture({})
	await using host = await hostFor(dir.path)
	await using second = await hostFor(otherDir.path)
	const peer = Reports.fork('peer')
	await host.start([PermissionsPlugin, Reports, peer, AnotherReports])
	const secondPermissions = await second.start(PermissionsPlugin)
	const isolated = await second.start(Reports)
	saved(
		await secondPermissions.setMembership({
			subjectKey: 'island:admin',
			roleId: 2,
			expectedRevision: 0,
		}),
	)
	expect('workbench' in host).toBe(false)
	const permissions = host.require(PermissionsPlugin)
	const principal = { provider: 'local', subject: 'operator' }
	expect(permissions.workbenchAccess(principal)).toBe('write')
	expect(permissions.workbenchAccess({ ...principal, subject: '' })).toBe('none')
	const reports = host.require(Reports)
	const sibling = host.require(peer)
	const other = host.require(AnotherReports)
	const address = { definition: definition(), action: 'report.export' }
	const edit = {
		owner: subject,
		target: { definition: definition(), pattern: 'report.export' },
		effect: 'allow',
	} as const
	saved(await permissions.setGrant({ ...edit, expectedRevision: 0 }))
	expect(await reports.can(event)).toBe(true)
	expect(await sibling.can(event)).toBe(true)
	expect(await isolated.can(event)).toBe(false)
	expect(await reports.can(createPermContext('island:admin'))).toBe(false)
	expect(await isolated.can(createPermContext('island:admin'))).toBe(true)
	expect(await other.can(subjectKey)).toBe(false)
	expect(await sibling.can(event, reportPerms.actions['report.export'])).toBe(true)
	expect(
		await isolated.can(createPermContext('island:admin'), reportPerms.actions['report.export']),
	).toBe(true)
	await expect(async () => reports.can(event, Object.freeze({}) as Perm.Action)).rejects.toThrow(
		TypeError,
	)
	const foreign = await second.start(DiscordScopes)
	const otherContext = event.with(foreign.guild, guildId)
	await expect(reports.can(otherContext)).resolves.toBe(true)
	await expect(isolated.can(otherContext)).resolves.toBe(false)
	await expect(permissions.can(address, otherContext)).resolves.toBe(true)
	const otherAccess = await permissions.access(otherContext)
	expect(otherAccess.can(address)).toBe(true)
	const view = await reports.access(event)
	const byAddress = await permissions.access(event)
	const siblingView = await sibling.access(event)
	expect(view.can(reportPerms.actions['report.export'])).toBe(true)
	expect(view.can(reportPerms.actions['report.export'])).toBe(true)
	expect(byAddress.can(address)).toBe(true)
	expect(byAddress.can({ ...address, definition: AnotherReports.definitionAddress() })).toBe(false)

	const action = reportPerms.actions['report.export']
	await host.stop(Reports)
	expect(await reports.can(event)).toBe(false)
	expect(await sibling.can(event, action)).toBe(true)
	expect(siblingView.isFresh).toBe(true)
	expect(siblingView.can(reportPerms.actions['report.export'])).toBe(true)
	expect(view.isFresh).toBe(false)
	expect(() => view.can(action)).toThrow(expect.objectContaining({ reason: 'stale_view' }))
	expect(await permissions.can(address, event)).toBe(true) // The sibling still contributes it.
	await host.stop(peer)
	expect(byAddress.isFresh).toBe(false)
	expect(() => byAddress.can(address)).toThrow(expect.objectContaining({ reason: 'stale_view' }))
	expect(await permissions.can(address, event)).toBe(false)
	expect(await permissions.listActions({ plugin: definition() })).toMatchObject({ items: [] })
	const fresh = await host.start(Reports)
	expect(await fresh.can(event, action)).toBe(true)
	expect(await fresh.can(event)).toBe(true)
	const returned = await permissions.access(event)
	expect(returned.can(address)).toBe(true)
	await host.stop(PermissionsPlugin)
	expect(returned.isFresh).toBe(false)
	expect(() => returned.can(address)).toThrow(expect.objectContaining({ reason: 'stale_view' }))
})

it('checks address batches against one scoped, cancellable policy revision until it expires', async () => {
	let now = Date.now()
	using clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
	await using dir = await createDiskFixture({})
	await using host = await hostFor(dir.path)
	const [permissions, reports] = await host.start([PermissionsPlugin, Reports])
	const guild = guildDefinition
	const context = event.with(guild, guildId)
	const dto = { subjectKey, scopes: [{ key: 'discord.guild', value: String(guildId) }] }
	const target = { definition: definition(), action: 'report.export' }
	const missing = { ...target, action: 'report.missing' }
	const invalid = { ...target, action: 'report.*' }
	await expect(permissions.can(target, Object.create(context))).rejects.toThrow(TypeError)
	// @ts-expect-error A decision takes either the native context or subject data.
	await expect(permissions.access({ ...dto, context })).rejects.toThrow(TypeError)
	const old = await permissions.access(context)
	expect(old.can(target)).toBe(false)

	const expiresAt = now + 60_000
	const receipt = saved(
		await permissions.setGrant({
			owner: subject,
			target: { definition: target.definition, pattern: target.action },
			selector: guild.eq(guildId),
			effect: 'allow',
			expiresAt,
			expectedRevision: old.policyRevision,
		}),
	)
	expect(() => old.can(target)).toThrow(expect.objectContaining({ reason: 'stale_view' }))
	expect(await reports.can(context)).toBe(true)
	expect(await permissions.can(target, dto)).toBe(true)
	expect(await permissions.can(target, event)).toBe(false)
	const view = await permissions.access(dto)
	expect(view).toMatchObject({
		subjectKey,
		policyRevision: receipt.policyRevision,
		catalogRevision: old.catalogRevision,
		expiresAt,
		isFresh: true,
	})
	clock.mockClear()
	const allowed = view.can(target)
	const deadlineChecks = clock.mock.calls.length
	expect(allowed).toBe(true)
	// The Host checks the deadline once before reading the bound view.
	expect(deadlineChecks).toBe(1)
	expect(view.checkMany([target, missing, target])).toEqual([true, false, true])
	const mutable = { definition: { ...target.definition }, action: target.action }
	expect(view.can(mutable)).toBe(true)
	mutable.definition.exportName = 'MissingReports'
	expect(view.can(mutable)).toBe(false)
	expect(await permissions.can(mutable, context)).toBe(false)
	mutable.definition = target.definition
	mutable.action = missing.action
	expect(view.can(mutable)).toBe(false)
	mutable.action = invalid.action
	expect(() => view.can(mutable)).toThrow(TypeError)
	expect(view.canAll([target, missing])).toBe(false)
	expect(view.canAny([missing, target])).toBe(true)
	const items = [{ address: missing }, { address: target }]
	expect(view.filterAllowed(items, (item) => item.address)).toEqual([items[1]])
	expect(() => view.canAll([missing, invalid])).toThrow(TypeError)
	expect(() => view.canAny([target, invalid])).toThrow(TypeError)
	const sparse = Array<typeof target>(2)
	sparse[0] = target
	expect(() => view.canAny(sparse)).toThrow(TypeError)

	const controller = new AbortController()
	const cancellable = await permissions.access({ ...dto, signal: controller.signal })
	const reason = new Error('request cancelled')
	controller.abort(reason)
	expect(cancellable.isFresh).toBe(false)
	expect(() => cancellable.canAll([])).toThrow(reason)
	await expect(permissions.can(missing, context.withSignal(controller.signal))).rejects.toBe(reason)

	now = expiresAt
	expect(view.isFresh).toBe(false)
	expect(() => view.can(target)).toThrow(expect.objectContaining({ reason: 'stale_view' }))
	expect(await permissions.can(target, context)).toBe(false)
	expect(await reports.can(context)).toBe(false)
})

it('persists rules across Hosts and selectively recompiles offline actions and offline scopes', async () => {
	await using dir = await createDiskFixture({})
	{
		await using host = await hostFor(dir.path)
		await host.start([PermissionsPlugin, Reports, DiscordScopes])
		const permissions = host.require(PermissionsPlugin)
		const guild = discordPluginGuild
		const role = saved(
			await permissions.createRole({ name: 'Moderator', rank: 42, expectedRevision: 0 }),
		)
		saved(
			await permissions.applyChanges({
				expectedRevision: role.policyRevision,
				changes: [
					{
						kind: 'set-grant',
						owner: base,
						target: { definition: definition(), pattern: 'report.export' },
						effect: 'allow',
					},
					{
						kind: 'set-grant',
						owner: { kind: 'role', roleId: role.roleId },
						target: { definition: definition(), pattern: 'report.*' },
						effect: 'deny',
					},
					{
						kind: 'set-membership',
						subjectKey,
						role: { kind: 'role', roleId: role.roleId },
						selector: guild.eq(guildId),
					},
					{
						kind: 'set-grant',
						owner: subject,
						target: { definition: definition(), pattern: 'report.read' },
						effect: 'deny',
						selector: guild.eq(guildId),
					},
				],
			}),
		)
	}
	{
		await using host = await hostFor(dir.path)
		const permissions = await host.start(PermissionsPlugin)
		const retained = await permissions.listGrants({ plugin: Reports })
		expect(retained.items).toHaveLength(3)
		const dormant = await permissions.getSubjectRoleSummary(request) // Warm both base and subject before declarations.
		const offline = await permissions.explain(
			{ definition: definition(), action: 'report.read' },
			request,
		)
		expect(offline.decision).toEqual({ allowed: false, reason: 'undeclared' })
		expect(offline.steps).toContainEqual(
			expect.objectContaining({ kind: 'grant', status: 'unregistered-scope' }),
		)
		const reports = await host.start(Reports)
		expect(permissions.getStatus().catalogRevision).toBeGreaterThan(dormant.catalogRevision)
		expect(await reports.can(event)).toBe(true) // Resolved dormant exact rule on base.
		expect(await reports.can(event, reportPerms.actions['report.read'])).toBe(true)
		const read = vi.spyOn(PolicyStore.prototype, 'readOwners')
		const offlineScopeRows = await permissions.listByScope({
			scope: discordPluginGuild.of(guildId),
		})
		expect(offlineScopeRows.items.map((entry) => entry.kind)).toEqual(['grant', 'membership'])
		const discord = await host.start(DiscordScopes)
		const context = event.with(discord.guild, guildId)
		expect(await reports.can(context)).toBe(false)
		expect(await reports.can(context, reportPerms.actions['report.read'])).toBe(false)
		const rereads = read.mock.calls.flatMap(([owners]) => owners)
		expect(rereads).toContainEqual({ ownerKind: 'subject', ownerId: subjectKey })
		expect(rereads).not.toContainEqual({ ownerKind: 'role', ownerId: String(BASE_ROLE_ID) })
		await host.stop(DiscordScopes)
		expect(await reports.can(context)).toBe(false)
		saved(
			await permissions.clearScopePolicy({
				scope: discordPluginGuild.of(guildId),
				expectedRevision: 2,
			}),
		)
		expect(await reports.can(context)).toBe(true)
	}
})

it('rebinds a warm subject comparison after a catalog publication without rereading policy', async () => {
	await using dir = await createDiskFixture({})
	await using host = await hostFor(dir.path)
	const permissions = await host.start(PermissionsPlugin)
	saved(
		await permissions.setMembership({
			subjectKey,
			roleId: 2,
			expectedRevision: 0,
		}),
	)
	const before = await permissions.getSubjectRoleSummary(
		{ subjectKey },
		{ outranks: { subjectKey: 'member:B' } },
	)
	expect(before.outranks).toBe(true)
	const reads = vi.spyOn(PolicyStore.prototype, 'readOwners')

	await host.start(DiscordScopes)
	await expect(
		permissions.getSubjectRoleSummary({ subjectKey }, { outranks: { subjectKey: 'member:B' } }),
	).resolves.toEqual({
		...before,
		catalogRevision: before.catalogRevision + 1,
	})
	expect(reads).not.toHaveBeenCalled()
})

it('checks cancellation and snapshot validity after rendering effective action descriptions', async () => {
	let now = Date.now()
	using _clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
	await using dir = await createDiskFixture({})
	await using host = await hostFor(dir.path)
	const [permissions] = await host.start([PermissionsPlugin, Reports])
	const expiresAt = now + 60_000
	saved(
		await permissions.setGrant({
			expectedRevision: 0,
			owner: subject,
			target: { definition: definition(), pattern: 'report.export' },
			effect: 'allow',
			expiresAt,
		}),
	)

	const controller = new AbortController()
	const reason = new Error('cancelled during translation')
	describeRead.mockImplementationOnce(() => {
		controller.abort(reason)
		return 'Read summary'
	})
	await expect(
		permissions.getEffectivePermissions(event.withSignal(controller.signal)),
	).rejects.toBe(reason)
	describeRead.mockImplementationOnce(() => {
		now = expiresAt
		return 'Read summary'
	})
	await expect(permissions.getEffectivePermissions(request)).rejects.toMatchObject({
		reason: 'stale_view',
	})
})

it('publishes rank changes without evicting Owners and removes all polymorphic role grants and member caches on deletion', async () => {
	await using dir = await createDiskFixture({})
	await using host = await hostFor(dir.path)
	await host.start([PermissionsPlugin, Reports])
	const permissions = host.require(PermissionsPlugin)
	const reports = host.require(Reports)
	const role = saved(
		await permissions.createRole({ name: 'Responder', rank: 0, expectedRevision: 0 }),
	)
	const owner = { kind: 'role', roleId: role.roleId } as const
	const changed = saved(
		await permissions.applyChanges({
			expectedRevision: role.policyRevision,
			changes: [
				{
					kind: 'set-grant',
					owner,
					target: { definition: definition(), pattern: 'report.export' },
					effect: 'allow',
				},
				{ kind: 'set-membership', subjectKey, role: { kind: 'role', roleId: role.roleId } },
			],
		}),
	)
	const view = await reports.access(event)
	const beforeRankChange = await permissions.getSubjectRoleSummary(request)
	expect(beforeRankChange.maxRank).toBe(0)
	expect(view.can(reportPerms.actions['report.export'])).toBe(true)
	const read = vi.spyOn(PolicyStore.prototype, 'readOwners')
	const updated = saved(
		await permissions.updateRole({
			roleId: role.roleId,
			rank: null,
			expectedRevision: changed.policyRevision,
		}),
	)
	expect(view.isFresh).toBe(false)
	const afterRankChange = await permissions.getSubjectRoleSummary(request)
	expect(afterRankChange.maxRank).toBeNull()
	expect(await reports.can(event)).toBe(true)
	expect(read).not.toHaveBeenCalled()

	const removed = saved(
		await permissions.deleteRole({ roleId: role.roleId, expectedRevision: updated.policyRevision }),
	)
	expect(await reports.can(event)).toBe(false)
	const withoutRole = await permissions.getSubjectRoleSummary(request)
	expect(withoutRole.roles.map(({ roleId }) => roleId)).toEqual([1])
	expect(read.mock.calls.flatMap(([owners]) => owners)).toContainEqual({
		ownerKind: 'subject',
		ownerId: subjectKey,
	})
	expect(await permissions.listGrants({ owner })).toMatchObject({ items: [] })
	expect(await permissions.listRoleMembers({ roleId: role.roleId })).toMatchObject({ items: [] })
	const next = saved(
		await permissions.createRole({ name: 'Next', expectedRevision: removed.policyRevision }),
	)
	expect(next.roleId).toBeGreaterThan(role.roleId)
})

it('rejects invalid batches without changing state, preserves stable IDs and enforces base-role guards', async () => {
	await using dir = await createDiskFixture({})
	await using host = await hostFor(dir.path)
	await host.start([PermissionsPlugin, Reports])
	const permissions = host.require(PermissionsPlugin)
	const rule = {
		owner: subject,
		target: { definition: definition(), pattern: 'report.export' },
		effect: 'allow',
	} as const
	const set = { kind: 'set-grant', ...rule } as const
	for (const edit of [
		permissions.applyChanges({ expectedRevision: 0, changes: [set, set] }),
		permissions.applyChanges({
			expectedRevision: 0,
			changes: [set, { ...set, target: { ...set.target, pattern: 'not.live' } }],
		}),
		permissions.setGrant({ ...rule, expiresAt: 1, expectedRevision: 0 }),
		permissions.setMembership({ subjectKey, roleId: 1, expectedRevision: 0 }),
		permissions.revokeMembership({ subjectKey, roleId: 1, expectedRevision: 0 }),
		permissions.replaceSubjectRoles({ subjectKey, roleIds: [1], expectedRevision: 0 }),
		permissions.updateRole({ roleId: 1, rank: 0, expectedRevision: 0 }),
		permissions.deleteRole({ roleId: 1, expectedRevision: 0 }),
		permissions.createRole({ name: 'Wrong rank', rank: -1, expectedRevision: 0 }),
	]) {
		const result = await edit
		expect(result.isErr()).toBe(true)
	}
	expect(await permissions.listGrants({ owner: subject })).toMatchObject({
		items: [],
		policyRevision: 0,
	})
	const [a, b] = await Promise.all([
		permissions.setGrant({ ...rule, expectedRevision: 0 }),
		permissions.setGrant({ ...rule, effect: 'deny', expectedRevision: 0 }),
	])
	expect(saved(a).policyRevision).toBe(1)
	expect(b.isErr() && b.error).toMatchObject({ code: 'revision_conflict', currentRevision: 1 })
	const before = await permissions.listGrants({ owner: subject })
	const grantId = before.items[0]!.grantId
	expect(saved(await permissions.setGrant({ ...rule, expectedRevision: 1 })).policyRevision).toBe(1)
	expect(
		saved(await permissions.revokeGrant({ grantId: 999, expectedRevision: 1 })).policyRevision,
	).toBe(1)
	const duplicate = await permissions.applyChanges({
		expectedRevision: 1,
		changes: [set, { kind: 'revoke-grant', grantId }],
	})
	expect(duplicate.isErr() && duplicate.error).toMatchObject({
		code: 'invalid_policy',
		field: 'changes[1]',
	})
	saved(await permissions.setGrant({ ...rule, expectedRevision: 1, effect: 'deny' }))
	expect(await permissions.listGrants({ owner: subject })).toMatchObject({
		items: [{ grantId, effect: 'deny' }],
		policyRevision: 2,
	})
})

it('requires an active action by default and supports an explicit offline pregrant', async () => {
	await using dir = await createDiskFixture({})
	await using host = await hostFor(dir.path)
	const permissions = await host.start(PermissionsPlugin)
	const grant = {
		owner: subject,
		target: { definition: definition(), pattern: 'report.export' },
		effect: 'allow',
		expectedRevision: 0,
	} as const
	const inactive = await permissions.setGrant(grant)
	expect(inactive.isErr() && inactive.error).toMatchObject({
		code: 'invalid_policy',
		field: 'changes[0].target',
		message: expect.stringMatching(/no active actions/),
	})
	const invalidWire = await permissions.setGrant({
		...grant,
		allowInactive: true,
		selector: [{ key: 'unknown', values: ['x'] }],
	})
	expect(invalidWire.isErr() && invalidWire.error).toMatchObject({
		code: 'invalid_policy',
		field: 'changes[0].selector',
	})
	const pregrant = await permissions.applyChanges({
		expectedRevision: 0,
		changes: [
			{
				kind: 'set-grant',
				owner: subject,
				target: { definition: definition(), pattern: 'report.export' },
				effect: 'allow',
				allowInactive: true,
			},
		],
	})
	expect(saved(pregrant).policyRevision).toBe(1)
	const reports = await host.start(Reports)
	expect(await reports.can(event)).toBe(true)
	const miss = await permissions.setGrant({
		...grant,
		target: { ...grant.target, pattern: 'other.action' },
		expectedRevision: 1,
	})
	expect(miss.isErr() && miss.error).toMatchObject({
		code: 'invalid_policy',
		field: 'changes[0].target',
		message: expect.stringMatching(/Pattern matches no active action/),
	})
})

it('lets hot requests use the stable revision while cold and half-hot requests rebind after a write', async () => {
	await using dir = await createDiskFixture({})
	await using host = await hostFor(dir.path)
	await host.start([PermissionsPlugin, Reports])
	const permissions = host.require(PermissionsPlugin)
	const reports = host.require(Reports)
	const role = saved(
		await permissions.createRole({ name: 'Editor', rank: 10, expectedRevision: 0 }),
	)
	const roleGrant = {
		owner: { kind: 'role', roleId: role.roleId },
		target: { definition: definition(), pattern: 'report.export' },
	} as const
	saved(
		await permissions.applyChanges({
			expectedRevision: 1,
			changes: [
				{ kind: 'set-grant', ...roleGrant, effect: 'allow' },
				{ kind: 'set-membership', subjectKey, role: { kind: 'role', roleId: role.roleId } },
				{
					kind: 'set-grant',
					...roleGrant,
					owner: { kind: 'subject', subjectKey: 'hot' },
					effect: 'allow',
				},
			],
		}),
	)
	await reports.can(createPermContext('hot'))
	await reports.can(event)
	saved(await permissions.setGrant({ ...roleGrant, effect: 'deny', expectedRevision: 2 })) // Role miss, subject hit.
	const read = vi.spyOn(PolicyStore.prototype, 'readOwners')
	const original = PolicyStore.prototype.applyChanges
	const started = Promise.withResolvers<void>()
	const release = Promise.withResolvers<void>()
	vi.spyOn(PolicyStore.prototype, 'applyChanges').mockImplementationOnce(async function (
		this: PolicyStore,
		...args
	) {
		const result = await original.apply(this, args)
		started.resolve()
		await release.promise
		return result
	})
	const writing = permissions.setGrant({ ...roleGrant, effect: 'allow', expectedRevision: 3 })
	try {
		await started.promise
		const halfHot = reports.access(event)
		const halfHotCan = reports.can(event)
		const cold = reports.access(createPermContext('cold'))
		expect(await reports.access(createPermContext('hot'))).toMatchObject({ policyRevision: 3 })
		expect(await reports.can(createPermContext('hot'))).toBe(true)
		expect(read).not.toHaveBeenCalled()
		release.resolve()
		expect(saved(await writing).policyRevision).toBe(4)
		const rebound = await halfHot
		expect(rebound.can(reportPerms.actions['report.export'])).toBe(true)
		expect(await halfHotCan).toBe(true)
		expect(await cold).toMatchObject({ policyRevision: 4 })
	} finally {
		release.resolve()
		await writing
	}
})

it('keeps decisive subject rules independent of cold role indexes', async () => {
	await using dir = await createDiskFixture({})
	await using host = await hostFor(dir.path)
	await host.start([PermissionsPlugin, Reports])
	const permissions = host.require(PermissionsPlugin)
	const reports = host.require(Reports)
	const role = saved(await permissions.createRole({ name: 'Reader', rank: 0, expectedRevision: 0 }))
	const rule = { target: { definition: definition(), pattern: 'report.export' } } as const
	saved(
		await permissions.applyChanges({
			expectedRevision: 1,
			changes: [
				{ kind: 'set-membership', subjectKey, role: { kind: 'role', roleId: role.roleId } },
				{ kind: 'set-grant', ...rule, owner: subject, effect: 'allow' },
				{
					kind: 'set-grant',
					...rule,
					owner: { kind: 'role', roleId: role.roleId },
					effect: 'deny',
				},
			],
		}),
	)
	const read = vi.spyOn(PolicyStore.prototype, 'readOwners')
	expect(await reports.can(event)).toBe(true)
	expect(read.mock.calls.map(([owners]) => owners)).toEqual([
		[{ ownerKind: 'subject', ownerId: subjectKey }],
	])
	read.mockClear()
	expect(await reports.can(event)).toBe(true)
	expect(read).not.toHaveBeenCalled()

	const view = await reports.access(event)
	expect(view.can(reportPerms.actions['report.export'])).toBe(true)
	const ranked = await permissions.getSubjectRoleSummary(request, { outranks: { rank: null } })
	expect(ranked.roles.map(({ roleId }) => roleId)).toEqual([role.roleId, BASE_ROLE_ID])
	expect(ranked).toMatchObject({ maxRank: 0, outranks: true })
	expect(read.mock.calls.flatMap(([owners]) => owners).map(({ ownerKind }) => ownerKind)).toEqual([
		'role',
		'role',
	])
})

it('reads a cold role only when it can change the winning decision', async () => {
	await using dir = await createDiskFixture({})
	await using host = await hostFor(dir.path)
	await host.start([PermissionsPlugin, Reports])
	const permissions = host.require(PermissionsPlugin)
	const reports = host.require(Reports)
	const revision = () => permissions.getStatus().policyRevision
	const create = async (name: string, rank: number) =>
		saved(await permissions.createRole({ name, rank, expectedRevision: revision() })).roleId
	const low = await create('Low', 0)
	const winner = await create('Moderator', 5)
	const peer = await create('Peer', 5)
	const high = await create('High', 8)
	const grant = (roleId: number, effect: 'allow' | 'deny') =>
		({
			kind: 'set-grant',
			owner: { kind: 'role', roleId },
			target: { definition: definition(), pattern: 'report.export' },
			effect,
		}) as const
	saved(
		await permissions.applyChanges({
			expectedRevision: revision(),
			changes: [
				...[low, winner, peer, high].map(
					(roleId) =>
						({ kind: 'set-membership', subjectKey, role: { kind: 'role', roleId } }) as const,
				),
				grant(BASE_ROLE_ID, 'allow'),
				grant(low, 'deny'),
				grant(winner, 'allow'),
			],
		}),
	)
	const read = vi.spyOn(PolicyStore.prototype, 'readOwners')
	async function check(
		roleId: number,
		effect: 'allow' | 'deny',
		allowed: boolean,
		reads: number[],
	) {
		await reports.access(event)
		saved(
			await permissions.applyChanges({
				expectedRevision: revision(),
				changes: [grant(roleId, effect)],
			}),
		)
		read.mockClear()
		expect(await reports.can(event)).toBe(allowed)
		expect(read.mock.calls.flatMap(([owners]) => owners)).toEqual(
			reads.map((id) => ({ ownerKind: 'role', ownerId: String(id) })),
		)
	}
	await check(BASE_ROLE_ID, 'deny', true, [])
	await check(low, 'allow', true, [])
	await check(peer, 'deny', false, [peer])
	await check(winner, 'deny', false, [])
	await check(high, 'allow', true, [high])
})

it('cancels one subscriber, discards an old single-flight across a commit, and drains an admitted read on stop', async () => {
	await using dir = await createDiskFixture({})
	await using host = await hostFor(dir.path)
	await host.start([PermissionsPlugin, Reports])
	const permissions = host.require(PermissionsPlugin)
	const reports = host.require(Reports)
	const rule = {
		owner: subject,
		target: { definition: definition(), pattern: 'report.export' },
	} as const
	saved(await permissions.setGrant({ ...rule, effect: 'allow', expectedRevision: 0 }))
	const read = PolicyStore.prototype.readOwners
	const entered = Promise.withResolvers<void>()
	const release = Promise.withResolvers<void>()
	const spy = vi.spyOn(PolicyStore.prototype, 'readOwners').mockImplementationOnce(async function (
		this: PolicyStore,
		...args
	) {
		const result = await read.apply(this, args)
		entered.resolve()
		await release.promise
		return result
	})
	const cancellation = new AbortController()
	const first = reports.can(event.withSignal(cancellation.signal))
	await entered.promise
	const second = reports.can(event)
	const reason = new Error('request canceled')
	cancellation.abort(reason)
	try {
		await expect(first).rejects.toBe(reason)
		expect(spy).toHaveBeenCalledTimes(1)
		saved(await permissions.revokeGrant({ ...rule, expectedRevision: 1 }))
	} finally {
		release.resolve()
	}
	expect(await second).toBe(false)
	expect(await reports.can(event)).toBe(false)

	const reading = Promise.withResolvers<void>()
	const finish = Promise.withResolvers<void>()
	spy.mockImplementationOnce(async function (this: PolicyStore, ...args) {
		const result = await read.apply(this, args)
		reading.resolve()
		await finish.promise
		return result
	})
	const admitted = reports.can(createPermContext('draining')).catch((error: unknown) => error)
	await reading.promise
	let stopped = false
	const stopping = (async () => {
		await host.stop(PermissionsPlugin)
		stopped = true
	})()
	try {
		await Promise.resolve()
		expect(stopped).toBe(false)
	} finally {
		finish.resolve()
	}
	expect(await admitted).toBeInstanceOf(Error)
	await stopping
	expect(host.isRunning(PermissionsPlugin)).toBe(false)
})

it('enters not_ready after an ambiguous commit and recovers the committed revision', async () => {
	await using dir = await createDiskFixture({})
	await using host = await hostFor(dir.path)
	await host.start([PermissionsPlugin, Reports])
	const permissions = host.require(PermissionsPlugin)
	const reports = host.require(Reports)
	const change = PolicyStore.prototype.applyChanges
	const activate = PolicyStore.prototype.activate
	const started = Promise.withResolvers<void>()
	const recover = Promise.withResolvers<void>()
	vi.spyOn(PolicyStore.prototype, 'activate').mockImplementationOnce(async function (
		this: PolicyStore,
	) {
		started.resolve()
		await recover.promise
		return activate.call(this)
	})
	vi.spyOn(PolicyStore.prototype, 'applyChanges').mockImplementationOnce(async function (
		this: PolicyStore,
		...args
	) {
		await change.apply(this, args)
		throw new StorageCommitUnknown(new Error('response lost'))
	})
	const old = await reports.access(event)
	const edited = await permissions.setGrant({
		owner: subject,
		target: { definition: definition(), pattern: 'report.export' },
		effect: 'allow',
		expectedRevision: 0,
	})
	try {
		await started.promise
		expect(edited.isErr() && edited.error.code).toBe('commit_unknown')
		expect(old.isFresh).toBe(false)
		await expect(reports.can(event)).rejects.toMatchObject({ reason: 'not_ready' })
		await expect(permissions.access(event)).rejects.toMatchObject({ reason: 'not_ready' })
		for (const action of ['report.export', 'report.missing']) {
			await expect(
				permissions.can({ definition: definition(), action }, event),
			).rejects.toMatchObject({
				reason: 'not_ready',
			})
		}
		await expect(permissions.listRoles()).rejects.toMatchObject({ reason: 'not_ready' })
	} finally {
		recover.resolve()
	}
	await vi.waitFor(async () => expect(await reports.can(event)).toBe(true))
	expect(await permissions.listGrants()).toMatchObject({ policyRevision: 1 })
})

it('filters oversized owners in SQL for both direct and view binding and keeps exact scope cleanup indexed', async () => {
	await using dir = await createDiskFixture({})
	await using host = await hostFor(dir.path)
	await host.start([PermissionsPlugin, Reports])
	const permissions = host.require(PermissionsPlugin)
	const reports = host.require(Reports)
	const scope = projectDefinition
	const guild = guildDefinition
	const key = {
		owner: subject,
		target: { definition: definition(), pattern: 'report.export' },
	} as const
	const changes = Array.from({ length: 2001 }, (_, i) => ({
		kind: 'set-grant' as const,
		...key,
		effect: 'allow' as const,
		selector: scope.eq(`p${i}`),
	}))
	saved(
		await permissions.applyChanges({
			expectedRevision: 0,
			changes: [
				...changes,
				{
					kind: 'set-grant',
					...key,
					effect: 'deny',
					selector: allOfScopes(scope.oneOf(['p1', 'p2']), guild.eq(guildId)),
				},
			],
		}),
	)
	const original = PolicyStore.prototype.readOwners
	const targeted: number[] = []
	const read = vi.spyOn(PolicyStore.prototype, 'readOwners').mockImplementation(async function (
		this: PolicyStore,
		...args
	) {
		const result = await original.apply(this, args)
		if (args[1].context) targeted.push(result.rows[0]!.grants.length)
		return result
	})
	const local = event.with(scope, 'p1')
	const narrow = local.with(guild, guildId)
	expect(await reports.can(local)).toBe(true)
	const view = await reports.access(narrow)
	expect(
		view.checkMany([reportPerms.actions['report.export'], reportPerms.actions['report.read']]),
	).toEqual([false, true])
	expect(targeted).toEqual([1, 2])
	expect(
		read.mock.calls.filter(
			([owners, options]) => owners[0]?.ownerId === subjectKey && !options.context,
		),
	).toHaveLength(1)
	const trace = await permissions.explain(
		{ definition: definition(), action: 'report.export' },
		narrow,
	)
	expect(trace).toMatchObject({
		allowed: false,
		decision: { allowed: false, reason: 'explicit_deny' },
		source: { kind: 'grant', grant: { effect: 'deny' } },
		truncated: true,
	})
	expect(trace.steps).toHaveLength(32)
	expect(trace.steps).toContainEqual(
		expect.objectContaining({
			kind: 'grant',
			status: 'matched',
			grant: expect.objectContaining({ effect: 'deny' }),
		}),
	)

	const resource = { scopeId: projectDefinition.scopeId, value: 'p1' }
	const scopePage = await permissions.listByScope(resource)
	expect(scopePage.items).toHaveLength(1)
	saved(await permissions.clearScopePolicy({ ...resource, expectedRevision: 1 }))
	expect(await permissions.listByScope(resource)).toMatchObject({ items: [] })
	expect(await reports.can(local)).toBe(false)
	const remaining = await permissions.listGrants({ owner: subject })
	expect(remaining.items[0]?.selector).toBeDefined()
})

it('invalidates versioned cursors after policy and catalog publications', async () => {
	await using dir = await createDiskFixture({})
	await using host = await hostFor(dir.path)
	await host.start([PermissionsPlugin, ManyActions])
	const permissions = host.require(PermissionsPlugin)
	const first = await permissions.listActions()
	expect(first.items).toHaveLength(50)
	const next = await permissions.listActions({ cursor: first.nextCursor! })
	expect(next.items).toHaveLength(5)
	const names = [...first.items, ...next.items].map((row) => row.action)
	expect(names).toEqual(Array.from({ length: 55 }, (_, index) => `more.action.${index}`).sort())
	await host.start(Reports)
	await expect(permissions.listActions({ cursor: first.nextCursor! })).rejects.toBeInstanceOf(
		PermissionCursorStaleError,
	)
	const scoped = projectDefinition
	const selector = (i: number) => scoped.eq(String(i))
	const edit = {
		owner: subject,
		target: { definition: definition(), pattern: 'report.export' },
		effect: 'allow',
	} as const
	saved(
		await permissions.applyChanges({
			expectedRevision: 0,
			changes: Array.from({ length: 52 }, (_, i) => ({
				...edit,
				kind: 'set-grant',
				selector: selector(i),
			})),
		}),
	)
	const firstGrant = await permissions.listGrants()
	saved(
		await permissions.revokeGrant({ grantId: firstGrant.items[0]!.grantId, expectedRevision: 1 }),
	)
	await expect(permissions.listGrants({ cursor: firstGrant.nextCursor! })).rejects.toBeInstanceOf(
		PermissionCursorStaleError,
	)
})

it('renders current descriptions and withdraws actions from cached catalog listings', async () => {
	await using dir = await createDiskFixture({})
	await using host = await hostFor(dir.path)
	const [permissions] = await host.start([PermissionsPlugin, Reports])
	const scope = { plugin: definition() }
	const search = { ...scope, query: 'READ', locale: 'en' }
	const first = await permissions.listActions(search)
	expect(first.items.map((item) => item.action)).toEqual(['report.read'])
	const all = await permissions.listActions(scope)
	expect(all.items.map((item) => item.action)).toEqual(['report.export', 'report.read'])
	describeRead.mockReturnValueOnce('Updated translation')
	const next = await permissions.listActions(search)
	expect(next.items[0]?.description).toBe('Updated translation')
	expect(describeRead).toHaveBeenLastCalledWith('en')
	await host.stop(Reports)
	const stopped = await permissions.listActions(scope)
	expect(stopped.items).toEqual([])
})

it('keeps resolved exact owners hot across catalog publication and rebuilds wildcard owners', async () => {
	await using dir = await createDiskFixture({})
	await using host = await hostFor(dir.path)
	await host.start(PermissionsPlugin)
	const reports = await host.start(Reports)
	const permissions = host.require(PermissionsPlugin)
	saved(
		await permissions.applyChanges({
			expectedRevision: 0,
			changes: [
				{
					kind: 'set-grant',
					owner: subject,
					target: { definition: definition(), pattern: 'report.*' },
					effect: 'allow',
				},
				{
					kind: 'set-grant',
					owner: { kind: 'subject', subjectKey: 'exact' },
					target: { definition: definition(), pattern: 'report.export' },
					effect: 'allow',
				},
				{
					kind: 'set-membership',
					subjectKey: 'root',
					role: { kind: 'role', roleId: 2 },
				},
			],
		}),
	)
	expect(await reports.can(event)).toBe(true)
	expect(await reports.can(createPermContext('exact'))).toBe(true)
	expect(await reports.can(createPermContext('root'))).toBe(true)
	const read = vi.spyOn(PolicyStore.prototype, 'readOwners')
	const rootView = await reports.access(createPermContext('root'))
	expect(rootView.expiresAt).toBeNull()
	expect(rootView.can(reportPerms.actions['report.export'])).toBe(true)
	expect(
		await permissions.can(
			{ definition: definition(), action: 'report.offline' },
			createPermContext('cold:offline'),
		),
	).toBe(false)
	expect(read).not.toHaveBeenCalled()
	await expect(async () =>
		reports.can(createPermContext('root'), Object.create(null)),
	).rejects.toThrow(TypeError)
	await host.start(ManyActions)
	expect(await reports.can(createPermContext('exact'))).toBe(true)
	expect(read).not.toHaveBeenCalled()
	expect(await reports.can(event)).toBe(true)
	expect(read.mock.calls.flatMap(([owners]) => owners)).toEqual([
		{ ownerKind: 'subject', ownerId: subjectKey },
	])
	// Global wildcard on default admin role automatically covers newly registered actions too.
	expect(
		await permissions.can(
			{ definition: ManyActions.definitionAddress(), action: 'more.action.0' },
			createPermContext('root'),
		),
	).toBe(true)
})

it('rechecks an action address withdrawn while its decision is loading', async () => {
	await using dir = await createDiskFixture({})
	await using host = await hostFor(dir.path)
	const [permissions] = await host.start([PermissionsPlugin, Reports])
	const readOwners = PolicyStore.prototype.readOwners
	vi.spyOn(PolicyStore.prototype, 'readOwners').mockImplementationOnce(async function (
		this: PolicyStore,
		...args
	) {
		const result = await readOwners.apply(this, args)
		await host.stop(Reports)
		return result
	})
	expect(await permissions.can({ definition: definition(), action: 'report.read' }, event)).toBe(
		false,
	)
	expect(host.isRunning(Reports)).toBe(false)
})

it('retries crossed catalog loads three times and preserves unrelated storage failures', async () => {
	await using dir = await createDiskFixture({})
	await using host = await hostFor(dir.path)
	const [, reports] = await host.start([PermissionsPlugin, Reports])
	const original = PolicyStore.prototype.readOwners
	const read = vi.spyOn(PolicyStore.prototype, 'readOwners').mockImplementation(async function (
		this: PolicyStore,
		...args
	) {
		const result = await original.apply(this, args)
		if (host.isRunning(ManyActions)) await host.stop(ManyActions)
		else await host.start(ManyActions)
		return result
	})
	await expect(reports.can(event)).rejects.toMatchObject({ reason: 'policy_busy' })
	expect(read).toHaveBeenCalledTimes(3)
	const failure = new Error('read transport unavailable')
	read.mockRejectedValueOnce(failure)
	await expect(reports.can(event)).rejects.toBe(failure)
	read.mockRestore()
	expect(await reports.can(event)).toBe(false)
})

it('replaces a selector’s memberships with permanent bindings and leaves other selectors independent', async () => {
	await using dir = await createDiskFixture({})
	await using host = await hostFor(dir.path)
	const permissions = await host.start(PermissionsPlugin)
	const first = saved(await permissions.createRole({ name: 'First', expectedRevision: 0 }))
	const second = saved(await permissions.createRole({ name: 'Second', expectedRevision: 1 }))
	const scope = projectDefinition
	saved(
		await permissions.applyChanges({
			expectedRevision: 2,
			changes: [
				{
					kind: 'set-membership',
					subjectKey,
					role: { kind: 'role', roleId: first.roleId },
					selector: scope.eq('a'),
					expiresAt: Date.now() + 20_000,
				},
				{
					kind: 'set-membership',
					subjectKey,
					role: { kind: 'role', roleId: second.roleId },
					selector: scope.eq('b'),
				},
			],
		}),
	)
	const before = await permissions.listSubjectRoles(request)
	const changed = saved(
		await permissions.replaceSubjectRoles({
			subjectKey,
			selector: scope.eq('a'),
			roleIds: [first.roleId],
			expectedRevision: 3,
		}),
	)
	expect(changed.policyRevision).toBe(4)
	const after = await permissions.listSubjectRoles(request)
	expect(after.items).toEqual([{ ...before.items[0], expiresAt: null }, before.items[1]])
	const same = saved(
		await permissions.replaceSubjectRoles({
			subjectKey,
			selector: scope.eq('a'),
			roleIds: [first.roleId],
			expectedRevision: 4,
		}),
	)
	expect(same.policyRevision).toBe(4)
})

let labeledScopeCalls = 0

@Plugin()
class LabeledMod extends BasePlugin {
	private readonly perm = this.ctx.service(Perm)
	protected override init() {
		this.perm.register(labeledModPerms)
	}
	canKick(user: string, targetGuildId: bigint) {
		return this.perm.can(
			labeledModPerms.actions['mod.kick'],
			createPermContext(user, {
				scopes: [labeledModPerms.scopes['labeled.guild'].of(targetGuildId)],
			}),
		)
	}
}

const LabeledModRef = definePluginRef<LabeledMod>()

const labeledModPerms = definePluginPermissions(LabeledModRef, {
	scopes: {
		'labeled.guild': {
			type: BigInt,
			label: (locale?: string) => {
				labeledScopeCalls++
				return locale === 'zh-CN' ? '服务器' : 'Guild'
			},
			description: 'Discord server identifier',
		},
	},
	actions: {
		'mod.kick': {
			defaultEffect: 'deny',
			description: 'Kick a member',
			scopes: ['labeled.guild'],
		},
	},
})

it('evicts only subjects affected by role inheritance changes, tracks inheritedFromRoleId in explain, and keeps cold metadata off the hot path', async () => {
	labeledScopeCalls = 0
	await using dir = await createDiskFixture({})
	await using host = await hostFor(dir.path)
	const [permissions, mod] = await host.start([PermissionsPlugin, LabeledMod])
	const modDef = LabeledMod.definitionAddress()
	expect(labeledScopeCalls).toBe(1)
	const registrationCalls = labeledScopeCalls

	const setup = saved(
		await permissions.applyChanges({
			expectedRevision: 0,
			changes: [
				{ kind: 'create-role', ref: 'parent', name: 'Parent', rank: 10 },
				{ kind: 'create-role', ref: 'child', name: 'Child', rank: 20 },
				{ kind: 'create-role', ref: 'other', name: 'Other', rank: 5 },
				{
					kind: 'set-grant',
					owner: { kind: 'new-role', ref: 'parent' },
					target: { definition: modDef, pattern: 'mod.kick' },
					effect: 'allow',
				},
				{
					kind: 'set-membership',
					subjectKey: 'user:child',
					role: { kind: 'new-role', ref: 'child' },
				},
				{
					kind: 'set-membership',
					subjectKey: 'user:other',
					role: { kind: 'new-role', ref: 'other' },
				},
			],
		}),
	)
	const { parent, child } = setup.createdRoles!

	// Warm both subjects and verify cold scope label is NOT evaluated on hot path.
	expect(await mod.canKick('user:child', 1n)).toBe(false)
	expect(await mod.canKick('user:other', 1n)).toBe(false)
	expect(labeledScopeCalls).toBe(registrationCalls)

	// Wire child -> parent. Only user:child should be evicted; user:other stays hot!
	const readSpy = vi.spyOn(PolicyStore.prototype, 'readOwners')
	saved(
		await permissions.setRoleParents({
			roleId: child!,
			parentIds: [parent!],
			expectedRevision: setup.policyRevision,
		}),
	)
	expect(await mod.canKick('user:other', 1n)).toBe(false)
	expect(readSpy).not.toHaveBeenCalled()

	expect(await mod.canKick('user:child', 1n)).toBe(true)
	expect(readSpy).toHaveBeenCalled()
	expect(labeledScopeCalls).toBe(registrationCalls)

	// Explain shows inheritedFromRoleId pointing to child while grant owner is parent.
	const trace = await permissions.explain(labeledModPerms.actions['mod.kick'], {
		subjectKey: 'user:child',
		scopes: [labeledModPerms.scopes['labeled.guild'].of(1n)],
	})
	expect(trace.allowed).toBe(true)
	expect(trace.source).toMatchObject({
		kind: 'grant',
		tier: 'role',
		rank: 10,
		inheritedFromRoleId: child,
		grant: { owner: { kind: 'role', roleId: parent } },
		membership: { roleId: child },
	})

	// Cold inspection resolves localized scope label/description and exposes canonical action scopeIds.
	const expectedScopeId = formatPermissionScopeId({ definition: modDef, key: 'labeled.guild' })
	expect(labeledModPerms.scopes['labeled.guild'].scopeId).toBe(expectedScopeId)
	const actionsPage = await permissions.listActions({ plugin: modDef })
	expect(actionsPage.items).toEqual([
		expect.objectContaining({
			action: 'mod.kick',
			scopes: [expectedScopeId],
		}),
	])
	const scopesZh = await permissions.listScopes({ locale: 'zh-CN' })
	expect(scopesZh.items).toContainEqual({
		scopeId: expectedScopeId,
		definition: modDef,
		key: 'labeled.guild',
		codec: 'bigintId',
		label: '服务器',
		description: 'Discord server identifier',
	})
	const overviewEn = await permissions.getWorkspaceOverview({ locale: 'en-US' })
	expect(overviewEn.scopes).toContainEqual({
		scopeId: expectedScopeId,
		definition: modDef,
		key: 'labeled.guild',
		codec: 'bigintId',
		label: 'Guild',
		description: 'Discord server identifier',
	})
	expect(labeledScopeCalls).toBe(registrationCalls + 2)
})

@Plugin()
class ChatPlugin extends BasePlugin {
	private readonly perm = this.ctx.service(Perm)
	protected override init() {
		this.perm.register(chatPerms)
	}

	canSend(user: string, channelId: bigint) {
		return this.perm.can(
			chatPerms.actions['chat.send'],
			createPermContext(user, { scopes: [chatPerms.scopes.channel.of(channelId)] }),
		)
	}

	canModMute(user: string, channelId: bigint) {
		return this.perm.can(
			chatPerms.actions['mod.mute'],
			createPermContext(user, { scopes: [chatPerms.scopes.channel.of(channelId)] }),
		)
	}
}

const ChatPluginRef = definePluginRef<ChatPlugin>()

const chatPerms = definePluginPermissions(ChatPluginRef, {
	scopes: {
		channel: { type: BigInt, label: 'Chat Channel' },
	},
	actions: {
		'chat.send': {
			defaultEffect: 'deny',
			description: 'Send chat message',
			scopes: ['channel'],
		},
		'mod.mute': {
			defaultEffect: 'deny',
			description: 'Mute in chat',
			scopes: ['channel'],
		},
	},
})

@Plugin()
class VoicePlugin extends BasePlugin {
	private readonly perm = this.ctx.service(Perm)
	protected override init() {
		this.perm.register(voicePerms)
	}

	canJoin(user: string, channelId: bigint) {
		return this.perm.can(
			voicePerms.actions['voice.join'],
			createPermContext(user, { scopes: [voicePerms.scopes.channel.of(channelId)] }),
		)
	}
}

const VoicePluginRef = definePluginRef<VoicePlugin>()

const voicePerms = definePluginPermissions(VoicePluginRef, {
	scopes: {
		channel: { type: BigInt, label: 'Voice Channel' },
	},
	actions: {
		'voice.join': {
			defaultEffect: 'deny',
			description: 'Join voice channel',
			scopes: ['channel'],
		},
	},
})

@Plugin()
class BridgeConsumer extends BasePlugin {
	private readonly perm = this.ctx.service(Perm)

	checkChatAndVoice(user: string, channelId: bigint) {
		const ctx = createPermContext(user, {
			scopes: [chatPerms.scopes.channel.of(channelId), voicePerms.scopes.channel.of(channelId)],
		})
		return Promise.all([
			this.perm.can(chatPerms.actions['chat.send'], ctx),
			this.perm.can(voicePerms.actions['voice.join'], ctx),
		])
	}

	async checkBatchAccess(user: string, channelId: bigint) {
		const view = await this.perm.access(
			createPermContext(user, {
				scopes: [chatPerms.scopes.channel.of(channelId)],
			}),
		)
		return view.checkMany([
			chatPerms.actions['chat.send'],
			chatPerms.actions['mod.mute'],
			voicePerms.actions['voice.join'],
		])
	}
}

it('isolates identical local scope keys across plugins in grants, listByScope, clearScopePolicy, and cross-plugin checks', async () => {
	await using dir = await createDiskFixture({})
	await using host = await hostFor(dir.path)
	const [permissions, chat, voice, bridge] = await host.start([
		PermissionsPlugin,
		ChatPlugin,
		VoicePlugin,
		BridgeConsumer,
	])

	// Two plugins share the same local key "channel", with distinct canonical scopeIds.
	expect(chatPerms.scopes.channel.scopeId).not.toBe(voicePerms.scopes.channel.scopeId)
	const listedScopes = await permissions.listScopes()
	expect(listedScopes.items.filter((s) => s.key === 'channel')).toHaveLength(2)

	const alice = { kind: 'subject', subjectKey: 'user:alice' } as const
	// Grant chat.send on chat#channel=1001 and voice.join on voice#channel=1001 using static Perm.Action/Perm.Scope directly.
	saved(
		await permissions.setGrant({
			expectedRevision: 0,
			owner: alice,
			target: chatPerms.actions['chat.send'],
			selector: chatPerms.scopes.channel.eq(1001n),
			effect: 'allow',
		}),
	)
	saved(
		await permissions.setGrant({
			expectedRevision: 1,
			owner: alice,
			target: voicePerms.actions['voice.join'],
			selector: voicePerms.scopes.channel.eq(1001n),
			effect: 'deny',
		}),
	)

	// Zero collision between chat#channel=1001 and voice#channel=1001!
	expect(await chat.canSend('user:alice', 1001n)).toBe(true)
	expect(await voice.canJoin('user:alice', 1001n)).toBe(false)
	expect(await bridge.checkChatAndVoice('user:alice', 1001n)).toEqual([true, false])
	expect(await bridge.checkBatchAccess('user:alice', 1001n)).toEqual([true, false, false])

	// Native scope entries, canonical scope IDs, and ScopeResources isolate each plugin owner.
	const byChatEntry = await permissions.listByScope({ scope: chatPerms.scopes.channel.of(1001n) })
	const byChatScopeId = await permissions.listByScope({
		scopeId: chatPerms.scopes.channel.scopeId,
		value: '1001',
	})
	const byChatResource = await permissions.listByScope(
		createPermContext('user:alice', {
			scopes: [chatPerms.scopes.channel.of(1001n)],
		}).toScopes()[0]!,
	)
	expect(byChatEntry.items).toHaveLength(1)
	expect(byChatEntry.items[0]).toMatchObject({
		kind: 'grant',
		grant: {
			definition: ChatPlugin.definitionAddress(),
			pattern: 'chat.send',
			selector: [{ definition: ChatPlugin.definitionAddress(), key: 'channel', values: ['1001'] }],
		},
	})
	expect(byChatScopeId.items).toEqual(byChatEntry.items)
	expect(byChatResource.items).toEqual(byChatEntry.items)

	const byVoiceEntry = await permissions.listByScope({ scope: voicePerms.scopes.channel.of(1001n) })
	expect(byVoiceEntry.items).toHaveLength(1)
	expect(byVoiceEntry.items[0]).toMatchObject({
		kind: 'grant',
		grant: {
			definition: VoicePlugin.definitionAddress(),
			pattern: 'voice.join',
			selector: [{ definition: VoicePlugin.definitionAddress(), key: 'channel', values: ['1001'] }],
		},
	})

	// clearScopePolicy on voice#channel=1001 does NOT touch chat#channel=1001!
	saved(
		await permissions.clearScopePolicy({
			scope: voicePerms.scopes.channel.of(1001n),
			expectedRevision: 2,
		}),
	)
	const voiceAfterClear = await permissions.listByScope({
		scope: voicePerms.scopes.channel.of(1001n),
	})
	expect(voiceAfterClear.items).toEqual([])
	const chatAfterClear = await permissions.listByScope({
		scope: chatPerms.scopes.channel.of(1001n),
	})
	expect(chatAfterClear.items).toHaveLength(1)
	expect(await chat.canSend('user:alice', 1001n)).toBe(true)
})

it('supports static Perm.Action, Perm.ActionPattern, Perm.Scope selectors/entries directly and rejects mixed target inputs', async () => {
	await using dir = await createDiskFixture({})
	await using host = await hostFor(dir.path)
	const [permissions, chat] = await host.start([PermissionsPlugin, ChatPlugin])

	const bob = { kind: 'subject', subjectKey: 'user:bob' } as const
	// applyChanges with Perm.ActionPattern (.pattern('mod.*'), .all) and Perm.Scope.oneOf
	saved(
		await permissions.applyChanges({
			expectedRevision: 0,
			changes: [
				{
					kind: 'set-grant',
					owner: bob,
					target: chatPerms.pattern('mod.*'),
					selector: chatPerms.scopes.channel.oneOf([10n, 20n]),
					effect: 'allow',
				},
				{
					kind: 'set-grant',
					owner: bob,
					target: chatPerms.all,
					selector: chatPerms.scopes.channel.eq(99n),
					effect: 'allow',
				},
			],
		}),
	)

	expect(await chat.canModMute('user:bob', 10n)).toBe(true)
	expect(await chat.canModMute('user:bob', 20n)).toBe(true)
	expect(await chat.canSend('user:bob', 10n)).toBe(false)
	expect(await chat.canSend('user:bob', 99n)).toBe(true)
	expect(await chat.canModMute('user:bob', 99n)).toBe(true)

	// explain, batchExplain, effectivePermissions, subjectRoleSummary, can, access all accept ScopeEntry + Perm.Action
	const explained = await permissions.explain(chatPerms.actions['mod.mute'], {
		subjectKey: 'user:bob',
		scopes: [chatPerms.scopes.channel.of(10n)],
	})
	expect(explained.allowed).toBe(true)
	expect(explained.source).toMatchObject({ kind: 'grant', grant: { pattern: 'mod.*' } })

	const batched = await permissions.batchExplain(
		[chatPerms.actions['chat.send'], chatPerms.actions['mod.mute']],
		{ subjectKey: 'user:bob', scopes: [chatPerms.scopes.channel.of(10n)] },
	)
	expect(batched.results.map((r) => r.allowed)).toEqual([false, true])

	const effective = await permissions.getEffectivePermissions({
		subjectKey: 'user:bob',
		scopes: [chatPerms.scopes.channel.of(10n)],
	})
	expect(effective.map((a) => a.action)).toEqual(['mod.mute'])

	expect(
		await permissions.can(chatPerms.actions['mod.mute'], {
			subjectKey: 'user:bob',
			scopes: [chatPerms.scopes.channel.of(20n)],
		}),
	).toBe(true)

	// Revoke by key using Perm.ActionPattern target
	saved(
		await permissions.revokeGrant({
			expectedRevision: 1,
			owner: bob,
			target: chatPerms.all,
			selector: chatPerms.scopes.channel.eq(99n),
		}),
	)
	expect(await chat.canSend('user:bob', 99n)).toBe(false)

	// Reject mixed or missing grant targets
	expect(() =>
		permissions.setGrant({
			expectedRevision: 2,
			owner: bob,
			target: chatPerms.actions['chat.send'],
			definition: ChatPlugin.definitionAddress(),
			pattern: 'chat.send',
			effect: 'allow',
		} as unknown as Parameters<PermissionsPlugin['setGrant']>[0]),
	).toThrow(/definition/)

	const emptyGrant = await permissions.setGrant({
		expectedRevision: 2,
		owner: bob,
		effect: 'allow',
	} as unknown as Parameters<PermissionsPlugin['setGrant']>[0])
	expect(emptyGrant.isErr() && emptyGrant.error).toMatchObject({
		code: 'invalid_policy',
		field: 'changes[0].target',
	})

	// Reject mixed explain / listByScope inputs
	expect(() =>
		permissions.explain(
			{
				definition: ChatPlugin.definitionAddress(),
				action: chatPerms.actions['chat.send'],
			} as unknown as Parameters<PermissionsPlugin['explain']>[0],
			{ subjectKey: 'user:bob' },
		),
	).toThrow(TypeError)

	expect(() =>
		permissions.listByScope({
			scope: chatPerms.scopes.channel.of(10n),
			scopeId: chatPerms.scopes.channel.scopeId,
			value: '10',
		} as unknown as Parameters<PermissionsPlugin['listByScope']>[0]),
	).toThrow(TypeError)
})

it('filters oversized owners by canonical plugin-owned scopeId in SQL without colliding on identical local keys', async () => {
	await using dir = await createDiskFixture({})
	await using host = await hostFor(dir.path)
	const [permissions, chat, voice] = await host.start([PermissionsPlugin, ChatPlugin, VoicePlugin])
	const guild = guildDefinition
	const heavy = { kind: 'subject', subjectKey: 'user:heavy' } as const
	saved(
		await permissions.applyChanges({
			expectedRevision: 0,
			changes: [
				...Array.from({ length: 2001 }, (_, i) => ({
					kind: 'set-grant' as const,
					owner: heavy,
					target: chatPerms.actions['chat.send'],
					effect: 'allow' as const,
					selector: chatPerms.scopes.channel.eq(BigInt(i + 1)),
				})),
				{
					kind: 'set-grant',
					owner: heavy,
					target: chatPerms.actions['chat.send'],
					effect: 'deny',
					selector: allOfScopes(chatPerms.scopes.channel.oneOf([1n, 2n]), guild.eq(guildId)),
				},
			],
		}),
	)

	// Single-term exact match on chat#channel=1 succeeds; voice#channel=1 does NOT collide.
	expect(await chat.canSend('user:heavy', 1n)).toBe(true)
	expect(await voice.canJoin('user:heavy', 1n)).toBe(false)
	// Multi-term SQL json_each filter matches chat#channel=1 + root guild=guildId and denies.
	const narrowed = createPermContext('user:heavy', {
		scopes: [chatPerms.scopes.channel.of(1n), guild.of(guildId)],
	})
	expect(await permissions.can(chatPerms.actions['chat.send'], narrowed)).toBe(false)
})

it('supports Perm.Action targets, updateGrant/updateMembership, plugin definition filters, ScopeResource filters, and management AbortSignal', async () => {
	await using dir = await createDiskFixture({})
	await using host = await hostFor(dir.path)
	const [permissions, reports, chat, voice] = await host.start([
		PermissionsPlugin,
		Reports,
		ChatPlugin,
		VoicePlugin,
	])
	const alice = { kind: 'subject', subjectKey: 'user:alice' } as const

	// 1. Perm.Action works directly as a grant target in setGrant / updateGrant / revokeGrant.
	let rev = saved(
		await permissions.setGrant({
			expectedRevision: 0,
			owner: alice,
			target: reportPerms.actions['report.export'],
			effect: 'allow',
		}),
	).policyRevision
	expect(await reports.can(createPermContext('user:alice'))).toBe(true)

	// 2. definition filter accepts Plugin class and static Perm.PluginDeclaration.
	const reportActions = await permissions.listActions({ plugin: Reports })
	expect(reportActions.items.map((a) => a.action)).toEqual(['report.export', 'report.read'])
	const chatActions = await permissions.listActions({ plugin: chatPerms })
	expect(chatActions.items.map((a) => a.action)).toEqual(['chat.send', 'mod.mute'])
	const reportGrants = await permissions.listGrants({ plugin: Reports })
	expect(reportGrants.items).toHaveLength(1)
	const grantId = reportGrants.items[0]!.grantId
	const effectiveReports = await permissions.getEffectivePermissions(
		createPermContext('user:alice'),
		{
			plugin: Reports,
		},
	)
	expect(effectiveReports.map((a) => a.action)).toEqual(['report.export', 'report.read'])

	// 3. updateGrant accepts typed target (Perm.Action / Perm.ActionPattern) and rejects wrong plugin definition.
	const crossUpdate = await permissions.updateGrant({
		expectedRevision: rev,
		grantId,
		target: chatPerms.actions['chat.send'],
	})
	expect(crossUpdate.isErr() && crossUpdate.error).toMatchObject({
		code: 'invalid_policy',
		field: 'target',
	})

	rev = saved(
		await permissions.updateGrant({
			expectedRevision: rev,
			grantId,
			target: reportPerms.actions['report.read'],
			effect: 'deny',
		}),
	).policyRevision
	expect(await reports.can(createPermContext('user:alice'))).toBe(false)
	expect(
		await reports.can(createPermContext('user:alice'), reportPerms.actions['report.read']),
	).toBe(false)

	// 4. updateMembership single-step method updates selector in place.
	const role = saved(await permissions.createRole({ expectedRevision: rev, name: 'Mods', rank: 5 }))
	rev = role.policyRevision
	rev = saved(
		await permissions.setMembership({
			expectedRevision: rev,
			subjectKey: 'user:alice',
			roleId: role.roleId,
			selector: chatPerms.scopes.channel.eq(10n),
		}),
	).policyRevision
	const aliceRolesBefore = await permissions.listSubjectRoles({ subjectKey: 'user:alice' })
	const membership = aliceRolesBefore.items[0]!
	rev = saved(
		await permissions.updateMembership({
			expectedRevision: rev,
			membershipId: membership.membershipId,
			selector: chatPerms.scopes.channel.eq(20n),
		}),
	).policyRevision
	const aliceRolesAfter = await permissions.listSubjectRoles({ subjectKey: 'user:alice' })
	expect(aliceRolesAfter.items[0]!.selector).toEqual([
		{ definition: ChatPlugin.definitionAddress(), key: 'channel', values: ['20'] },
	])

	// 5. ScopeResource from context.toScopes() passes directly into listByScope and clearScopePolicy.
	const scopeResource = createPermContext('user:alice', {
		scopes: [chatPerms.scopes.channel.of(20n)],
	}).toScopes()[0]!
	const byScopeBefore = await permissions.listByScope(scopeResource)
	expect(byScopeBefore.items).toHaveLength(1)
	rev = saved(
		await permissions.clearScopePolicy({
			...scopeResource,
			expectedRevision: rev,
		}),
	).policyRevision
	const byScopeAfter = await permissions.listByScope(scopeResource)
	expect(byScopeAfter.items).toHaveLength(0)

	// 6. AbortSignal cancels management reads and queued writes before execution without losing in-flight commits.
	const aborted = AbortSignal.abort(new Error('caller cancelled'))
	await expect(permissions.getWorkspaceOverview({ signal: aborted })).rejects.toThrow(
		'caller cancelled',
	)
	await expect(permissions.getOwnerPolicy({ owner: alice, signal: aborted })).rejects.toThrow(
		'caller cancelled',
	)
	await expect(permissions.listGrants({ signal: aborted })).rejects.toThrow('caller cancelled')
	await expect(
		permissions.applyChanges({
			expectedRevision: rev,
			signal: aborted,
			changes: [{ kind: 'revoke-grant', grantId }],
		}),
	).rejects.toThrow('caller cancelled')

	// Queued write aborted while waiting behind an in-flight write does not execute.
	const entered = Promise.withResolvers<void>()
	const release = Promise.withResolvers<void>()
	const realApply = PolicyStore.prototype.applyChanges
	using _spy = vi
		.spyOn(PolicyStore.prototype, 'applyChanges')
		.mockImplementationOnce(async function (this: PolicyStore, ...args) {
			entered.resolve()
			await release.promise
			return realApply.apply(this, args)
		})
	const inFlight = permissions.setGrant({
		expectedRevision: rev,
		owner: alice,
		target: voicePerms.actions['voice.join'],
		effect: 'allow',
	})
	await entered.promise
	const queuedController = new AbortController()
	const queued = permissions.revokeGrant({
		expectedRevision: rev + 1,
		grantId,
		signal: queuedController.signal,
	})
	queuedController.abort(new Error('queued write cancelled'))
	await expect(queued).rejects.toThrow('queued write cancelled')
	release.resolve()
	rev = saved(await inFlight).policyRevision
	// First write committed; aborted queued write did not revoke grantId (which denies report.read).
	expect(await voice.canJoin('user:alice', 1n)).toBe(true)
	expect(
		await reports.can(createPermContext('user:alice'), reportPerms.actions['report.read']),
	).toBe(false)
	expect(await chat.canSend('user:alice', 20n)).toBe(false)
})

it('seeds a deletable default admin role with scoped global wildcard precedence and keeps @everyone immutable', async () => {
	await using dir = await createDiskFixture({})
	await using host = await hostFor(dir.path)
	const [permissions, reports] = await host.start([PermissionsPlugin, Reports])

	// 1. Default admin role exists alongside @everyone, carries rank 100 and global wildcard (*, *).
	const initialRoles = await permissions.listRoles()
	expect(initialRoles.items).toMatchObject([
		{ roleId: BASE_ROLE_ID, name: '@everyone', rank: null, isBase: true },
		{ roleId: 2, name: 'admin', rank: 100, isBase: false },
	])
	const adminPolicy = await permissions.getOwnerPolicy({ owner: { kind: 'role', roleId: 2 } })
	expect(adminPolicy.directGrants).toMatchObject([
		{ definition: '*', pattern: '*', effect: 'allow', selector: [] },
	])

	// 2. Deny report.read on @everyone, bind alice to admin ONLY on project 'A'.
	let rev = saved(
		await permissions.applyChanges({
			expectedRevision: 0,
			changes: [
				{
					kind: 'set-grant',
					owner: base,
					target: reportPerms.actions['report.read'],
					effect: 'deny',
				},
				{
					kind: 'set-membership',
					subjectKey: 'user:alice',
					role: { kind: 'role', roleId: 2 },
					selector: projectDefinition.eq('A'),
				},
			],
		}),
	).policyRevision

	const aliceA = createPermContext('user:alice', { scopes: [projectDefinition.of('A')] })
	const aliceB = createPermContext('user:alice', { scopes: [projectDefinition.of('B')] })
	expect(await reports.can(aliceA, reportPerms.actions['report.export'])).toBe(true)
	expect(await reports.can(aliceA, reportPerms.actions['report.read'])).toBe(true)
	// Outside the scoped admin membership, @everyone deny still applies!
	expect(await reports.can(aliceB, reportPerms.actions['report.export'])).toBe(false)
	expect(await reports.can(aliceB, reportPerms.actions['report.read'])).toBe(false)

	const explained = await permissions.explain(reportPerms.actions['report.export'], aliceA)
	expect(explained).toMatchObject({
		allowed: true,
		decision: { allowed: true, reason: 'rule' },
		source: { kind: 'grant', tier: 'role', grant: { definition: '*', pattern: '*' } },
	})

	// 3. Within the same role bucket, plugin wildcard (*) beats global wildcard (*, *).
	rev = saved(
		await permissions.setGrant({
			expectedRevision: rev,
			owner: { kind: 'role', roleId: 2 },
			target: reportPerms.all,
			effect: 'deny',
		}),
	).policyRevision
	expect(await reports.can(aliceA, reportPerms.actions['report.export'])).toBe(false)

	// 4. Default admin role can be deleted cleanly and stays deleted across restart; @everyone cannot.
	const deleteBase = await permissions.deleteRole({
		roleId: BASE_ROLE_ID,
		expectedRevision: rev,
	})
	expect(deleteBase.isErr() && deleteBase.error.code).toBe('invalid_policy')

	rev = saved(await permissions.deleteRole({ roleId: 2, expectedRevision: rev })).policyRevision
	const rolesAfterDelete = await permissions.listRoles()
	expect(rolesAfterDelete.items).toMatchObject([{ roleId: BASE_ROLE_ID, name: '@everyone' }])

	await host.stop(PermissionsPlugin)
	const restarted = await host.start(PermissionsPlugin)
	const rolesAfterRestart = await restarted.listRoles()
	expect(rolesAfterRestart.items).toMatchObject([{ roleId: BASE_ROLE_ID, name: '@everyone' }])
	expect(await reports.can(aliceA, reportPerms.actions['report.export'])).toBe(false)
})
