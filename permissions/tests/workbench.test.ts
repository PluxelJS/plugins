import { BasePlugin, Plugin } from '@pluxel/core'
import { elysia } from '@pluxel/services/elysia'
import { sqlite } from '@pluxel/services/sqlite'
import { libsql } from '@pluxel/services/sqlite/libsql'
import { createTestHost, type TestHost } from '@pluxel/test'
import { createDiskFixture } from '@pluxel/test/fixtures'
import type { WorkbenchPrincipal } from '@pluxel/workbench'
import { expect, it } from 'vitest'
import {
	Permissions,
	codecs,
	defineScopeKey,
	type PermissionHandle,
	type PermissionRequest,
} from '../src/index.ts'
import { PermissionsWorkbench, type PermissionWriteDto } from '../src/workbench.ts'
import { workbenchAccess } from '../src/workbench-target.ts'

const reader = { provider: 'auth', subject: 'reader' } as const
const writer = { provider: 'auth', subject: 'writer' } as const
const whitelist = { readers: [reader], writers: [writer] }
const guild = defineScopeKey('discord.guild', codecs.bigintId)
const channel = defineScopeKey('discord.channel', codecs.integerId)
const bigId = 91023456789012345678901234n

@Plugin()
class WorkbenchReports extends BasePlugin {
	private exportAction!: PermissionHandle
	constructor(private readonly permissions: Permissions) {
		super()
	}

	protected override init() {
		this.permissions.registerScope(guild)
		this.permissions.registerScope(channel)
		this.exportAction = this.permissions.declare({ action: 'report.export' })
		this.permissions.declare({ action: 'report.read', defaultEffect: 'allow' })
	}

	can(request: PermissionRequest) {
		return this.permissions.can(this.exportAction, request)
	}
}

function openPermissions(host: TestHost<true>, principal: WorkbenchPrincipal = writer) {
	return host.workbench.open({
		target: Permissions.nodeAddress(),
		entry: PermissionsWorkbench.manager,
		principal,
		location: '/permissions',
	})
}

function saved<T extends { readonly policyRevision: number }>(dto: PermissionWriteDto<T>): T {
	if (!dto.ok) throw new Error(dto.error.message)
	return dto.value
}

it('selects read and write access by exact authenticated principal', () => {
	expect(workbenchAccess(writer, undefined)).toBe('write')
	expect(workbenchAccess(writer, whitelist)).toBe('write')
	expect(workbenchAccess(reader, whitelist)).toBe('read')
	expect(workbenchAccess({ ...reader, provider: 'another' }, whitelist)).toBe('none')
	expect(workbenchAccess(writer, {})).toBe('none')
})

it('round-trips multidimensional typed selectors, edits by stable IDs, and renders the decision facts through real RPC', async () => {
	await using directory = await createDiskFixture({})
	await using host = await createTestHost({
		workbench: true,
		services: [elysia(), sqlite(libsql({ directory: directory.path }))],
	})
	const permissions = await host.start(Permissions.nodeAddress(), {
		initialConfig: { workbench: whitelist },
	})
	const reports = await host.start(WorkbenchReports.nodeAddress())
	using reading = await openPermissions(host, reader)
	using editing = await openPermissions(host)

	const api = editing.api
	const read = reading.api
	expect(await api.accessDto()).toEqual({ writable: true })
	expect(await read.accessDto()).toEqual({ writable: false })
	await expect(
		read.createRoleDto({ name: 'Unauthorised', expectedRevision: 0 }),
	).resolves.toMatchObject({
		ok: false,
		error: { code: 'FORBIDDEN' },
	})
	const scopes = await read.listScopesDto({})
	expect(scopes.items).toEqual([
		{ key: 'discord.channel', codec: 'integerId' },
		{ key: 'discord.guild', codec: 'bigintId' },
		{ key: 'scope', codec: 'stringId' },
	])
	expect(await read.listRolesDto({})).toMatchObject({
		policyRevision: 0,
		items: [{ roleId: 1, rank: null, isBase: true, name: '@everyone' }],
	})
	const role = saved(await api.createRoleDto({ name: 'Editor', rank: 12, expectedRevision: 0 }))
	const owner = { kind: 'role', roleId: role.roleId } as const
	const definition = WorkbenchReports.address()
	const context = [
		{ key: 'discord.guild', values: [String(bigId)] },
		{ key: 'discord.channel', values: ['5'] },
	]
	const input = { definition, subjectKey: 'member:A', action: 'report.export', context }
	const badInput = { ...input, scopeKey: 'old' }
	await expect(read.explainDto(badInput)).rejects.toThrow(/Unexpected.*scopeKey/)
	await expect(
		read.explainDto({ ...input, context: [{ key: 'discord.guild', values: ['01'] }] }),
	).rejects.toThrow(/canonical decimal/)
	await expect(
		read.explainDto({ ...input, context: [{ key: 'discord.guild', values: ['1', '2'] }] }),
	).rejects.toThrow(/one value/)
	await expect(read.explainDto(input)).resolves.toMatchObject({
		decision: { allowed: false, reason: 'default-deny' },
	})

	const assigned = saved(
		await api.applyChangesDto({
			expectedRevision: role.policyRevision,
			changes: [
				{
					kind: 'assign-role',
					subjectKey: input.subjectKey,
					roleId: role.roleId,
					selector: [context[0]!],
				},
				{
					kind: 'set-grant',
					owner,
					definition,
					pattern: 'report.*',
					effect: 'allow',
					selector: [context[1]!],
				},
			],
		}),
	)
	const explanation = await read.explainDto(input)
	expect(explanation).toMatchObject({
		policyRevision: assigned.policyRevision,
		maxRank: 12,
		expiresAt: null,
		decision: { allowed: true, reason: 'rule' },
		source: {
			kind: 'grant',
			tier: 'role',
			rank: 12,
			grant: { owner, selector: [context[1]!], pattern: 'report.*', effect: 'allow' },
			membership: { subjectKey: input.subjectKey, selector: [context[0]!] },
		},
	})
	expect(
		explanation.steps.slice(0, 6).map((step) => (step.kind === 'tier' ? step.tier : step.kind)),
	).toEqual(['catalog', 'super-subject', 'subject', 'role', 'base', 'default'])
	if (explanation.source.kind !== 'grant') throw new Error('Expected the winning grant')
	const { grantId } = explanation.source.grant
	const { membershipId } = explanation.source.membership!
	const snapshot = await read.subjectAccessDto({ subjectKey: input.subjectKey, context })
	expect(snapshot.roles).toEqual([
		{ roleId: role.roleId, rank: 12, expiresAt: null, isBase: false },
		{ roleId: 1, rank: null, expiresAt: null, isBase: true },
	])
	expect(snapshot.maxRank).toBe(12)
	const rawContext = permissions.context(
		permissions.registerScope(guild).value(bigId),
		permissions.registerScope(channel).value(5),
	)
	expect(await reports.can({ subjectKey: input.subjectKey, context: rawContext })).toBe(true)
	const effective = await permissions.effectivePermissions({
		subjectKey: input.subjectKey,
		context: rawContext,
	})
	expect(effective.map(({ action }) => action)).toEqual(['report.export', 'report.read'])
	expect(await read.listByScopeDto({ key: 'discord.guild', value: String(bigId) })).toMatchObject({
		items: [{ kind: 'membership', membership: { membershipId, selector: [context[0]!] } }],
	})
	expect(await read.listGrantsDto({ owner })).toMatchObject({ items: [{ grantId }] })

	const expiresAt = Date.now() + 30_000
	const withMute = saved(
		await api.applyChangesDto({
			expectedRevision: 2,
			changes: [
				{
					kind: 'set-grant',
					owner: { kind: 'subject', subjectKey: input.subjectKey },
					definition,
					pattern: 'report.export',
					effect: 'deny',
					selector: context,
					expiresAt,
				},
			],
		}),
	)
	const blocked = await read.explainDto(input)
	expect(blocked.decision).toEqual({ allowed: false, reason: 'explicit-deny', until: expiresAt })
	expect(blocked.source).toMatchObject({
		kind: 'grant',
		tier: 'subject',
		grant: { selector: context.toReversed() },
	})
	expect(await reports.can({ subjectKey: input.subjectKey, context: rawContext })).toBe(false)
	if (blocked.source.kind !== 'grant') throw new Error('Expected the subject denial')
	const { policyRevision } = saved(
		await api.applyChangesDto({
			expectedRevision: withMute.policyRevision,
			changes: [{ kind: 'revoke-grant', grantId: blocked.source.grant.grantId }],
		}),
	)
	saved(
		await api.clearScopePolicyDto({
			key: 'discord.guild',
			value: String(bigId),
			expectedRevision: policyRevision,
		}),
	)
	expect(await read.listRoleMembersDto({ roleId: role.roleId })).toMatchObject({ items: [] })
	expect(await reports.can({ subjectKey: input.subjectKey, context: rawContext })).toBe(false)
	reading[Symbol.dispose]()
	await expect(Promise.resolve().then(() => read.explainDto(input))).rejects.toThrow(
		/disposed|clos|abort/i,
	)
})

it('keeps local administration usable when Workbench denies every principal', async () => {
	await using directory = await createDiskFixture({})
	await using host = await createTestHost({
		workbench: true,
		services: [elysia(), sqlite(libsql({ directory: directory.path }))],
	})
	const permissions = await host.start(Permissions.nodeAddress(), {
		initialConfig: { workbench: {} },
	})
	await expect(permissions.listRoles()).resolves.toMatchObject({ policyRevision: 0 })
	await expect(openPermissions(host)).rejects.toThrow('openEntry rejected the request')
})
