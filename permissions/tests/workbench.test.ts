import { BasePlugin, Plugin } from '@pluxel/core'
import { elysia } from '@pluxel/services/elysia'
import {
	createContext,
	definePerm,
	Perm,
	permissions as installPermissions,
} from '@pluxel/services/permissions'
import { sqlite } from '@pluxel/services/sqlite'
import { libsql } from '@pluxel/services/sqlite/libsql'
import { createTestHost, type TestHost } from '@pluxel/test'
import { createDiskFixture } from '@pluxel/test/fixtures'
import type { WorkbenchPrincipal } from '@pluxel/workbench'
import { expect, it } from 'vitest'
import { Permissions } from '../src/index.ts'
import { PermissionsWorkbench, type PermissionWriteDto } from '../src/workbench.ts'
import { workbenchAccess } from '../src/workbench-target.ts'

const reader = { provider: 'auth', subject: 'reader' } as const
const writer = { provider: 'auth', subject: 'writer' } as const
const whitelist = { readers: [reader], writers: [writer] }
const guild = definePerm.scope('discord.guild', BigInt)
const channel = definePerm.scope('discord.channel', Number)
const bigId = 91023456789012345678901234n

let translated = 0
const actions = definePerm.actions({
	export: {
		action: 'report.export',
		description: (locale) => {
			translated++
			if (locale === 'bad') throw new Error('invalid translation')
			if (locale === 'malformed') return '\ud800'
			return locale === 'zh-TW' ? '匯出報表' : 'Export reports'
		},
		defaultEffect: 'deny',
	},
	read: { action: 'report.read', description: 'Read\0summary', defaultEffect: 'allow' },
})
const project = definePerm.scope('scope', String)

@Plugin()
class WorkbenchReports extends BasePlugin {
	private readonly perm = this.ctx.service(Perm)
	private readonly targetGuild = this.perm.registerScope(guild)
	private readonly targetChannel = this.perm.registerScope(channel)
	readonly project = this.perm.registerScope(project)
	private readonly actions = this.perm.registerActions(actions)

	event(subjectKey: string) {
		return createContext(subjectKey, {
			scopes: [
				[this.targetGuild, bigId],
				[this.targetChannel, 5],
			],
		})
	}

	can(context: Perm.Context) {
		return this.perm.can(this.actions.export, context)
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
		services: [elysia(), sqlite(libsql({ directory: directory.path })), installPermissions()],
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
	const availableScopes = await read.listScopesDto({})
	expect(availableScopes.items).toEqual([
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
	const selector = [
		{ key: 'discord.guild', values: [String(bigId)] },
		{ key: 'discord.channel', values: ['5'] },
	]
	const scopes = selector.map(({ key, values }) => ({ key, value: values[0]! }))
	const input = { definition, subjectKey: 'member:A', action: 'report.export', scopes }
	const badInput = { ...input, scopeKey: 'old' }
	await expect(read.explainDto(badInput)).rejects.toThrow(/Unexpected.*scopeKey/)
	await expect(
		read.explainDto({ ...input, scopes: [{ key: 'discord.guild', value: '01' }] }),
	).rejects.toThrow(/canonical decimal/)
	await expect(
		read.explainDto({
			...input,
			scopes: [
				{ key: 'discord.guild', value: '1' },
				{ key: 'discord.guild', value: '2' },
			],
		}),
	).rejects.toThrow(/Duplicate|Conflicting/i)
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
					selector: [selector[0]!],
				},
				{
					kind: 'set-grant',
					owner,
					definition,
					pattern: 'report.*',
					effect: 'allow',
					selector: [selector[1]!],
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
			grant: { owner, selector: [selector[1]!], pattern: 'report.*', effect: 'allow' },
			membership: { subjectKey: input.subjectKey, selector: [selector[0]!] },
		},
	})
	expect(
		explanation.steps.slice(0, 6).map((step) => (step.kind === 'tier' ? step.tier : step.kind)),
	).toEqual(['catalog', 'super-subject', 'subject', 'role', 'base', 'default'])
	if (explanation.source.kind !== 'grant') throw new Error('Expected the winning grant')
	const { grantId } = explanation.source.grant
	const { membershipId } = explanation.source.membership!
	const summary = await read.subjectRoleSummaryDto({ subjectKey: input.subjectKey, scopes })
	expect(summary.roles).toEqual([
		{ roleId: role.roleId, rank: 12, expiresAt: null, isBase: false },
		{ roleId: 1, rank: null, expiresAt: null, isBase: true },
	])
	expect(summary.maxRank).toBe(12)
	const rawContext = reports.event(input.subjectKey)
	const registrationTranslations = translated
	expect(await reports.can(rawContext)).toBe(true)
	expect(translated).toBe(registrationTranslations)
	const effective = await permissions.effectivePermissions({ context: rawContext, locale: 'zh-TW' })
	expect(effective).toEqual(
		expect.arrayContaining([
			expect.objectContaining({ action: 'report.export', description: '匯出報表' }),
			expect.objectContaining({ action: 'report.read', description: 'Read\0summary' }),
		]),
	)
	await expect(read.listActionsDto({ locale: 'zh-TW' })).resolves.toMatchObject({
		items: [
			{ action: 'report.export', description: '匯出報表' },
			{ action: 'report.read', description: 'Read\0summary' },
		],
	})
	await expect(read.listActionsDto({ locale: 'bad' })).rejects.toThrow(/report\.export.*"bad"/)
	await expect(read.listActionsDto({ locale: 'malformed' })).rejects.toThrow(
		/report\.export.*"malformed"/,
	)
	expect(await read.listByScopeDto({ key: 'discord.guild', value: String(bigId) })).toMatchObject({
		items: [{ kind: 'membership', membership: { membershipId, selector: [selector[0]!] } }],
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
					selector,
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
		grant: { selector: selector.toReversed() },
	})
	expect(await reports.can(rawContext)).toBe(false)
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
	expect(await reports.can(rawContext)).toBe(false)
	reading[Symbol.dispose]()
	await expect(Promise.resolve().then(() => read.explainDto(input))).rejects.toThrow(
		/disposed|clos|abort/i,
	)
})

it('keeps local administration usable when Workbench denies every principal', async () => {
	await using directory = await createDiskFixture({})
	await using host = await createTestHost({
		workbench: true,
		services: [elysia(), sqlite(libsql({ directory: directory.path })), installPermissions()],
	})
	const permissions = await host.start(Permissions.nodeAddress(), {
		initialConfig: { workbench: {} },
	})
	await expect(permissions.listRoles()).resolves.toMatchObject({ policyRevision: 0 })
	await expect(openPermissions(host)).rejects.toThrow('openEntry rejected the request')
})

it('shows actual preview access separately from a temporary policy denial over Workbench RPC', async () => {
	await using directory = await createDiskFixture({})
	await using host = await createTestHost({
		workbench: true,
		services: [elysia(), sqlite(libsql({ directory: directory.path })), installPermissions()],
	})
	const permissions = await host.start(Permissions.nodeAddress(), {
		initialConfig: { enforce: false, workbench: whitelist },
	})
	const reports = await host.start(WorkbenchReports.nodeAddress())
	using reading = await openPermissions(host, reader)
	using editing = await openPermissions(host)
	const { action, definition, subjectKey } = {
		action: 'report.export',
		definition: WorkbenchReports.address(),
		subjectKey: 'member:preview',
	}
	const firstExpiry = Date.now() + 30_000
	const until = firstExpiry + 15_000
	const grant = {
		kind: 'set-grant',
		owner: { kind: 'subject', subjectKey },
		definition,
		pattern: action,
		effect: 'deny',
	} as const
	const status = permissions.status()
	expect(status.enforce).toBe(false)
	saved(
		await editing.api.applyChangesDto({
			expectedRevision: status.policyRevision,
			changes: [
				{ ...grant, expiresAt: firstExpiry },
				{
					...grant,
					selector: [{ key: 'discord.channel', values: ['5'] }],
					expiresAt: until,
				},
			],
		}),
	)
	const context = reports.event(subjectKey)
	expect(await reports.can(context)).toBe(true)
	const address = { definition, action }
	const missing = { definition, action: 'report.missing' }
	expect(await permissions.can(address, context)).toBe(true)
	expect(await permissions.can(missing, context)).toBe(false)
	const access = await permissions.access(context)
	expect(access.checkMany([address, missing])).toEqual([true, false])
	const trace = await reading.api.explainDto({
		subjectKey,
		definition,
		action,
		scopes: context.toScopes(),
	})
	expect(trace).toMatchObject({
		allowed: true,
		enforced: false,
		decision: { allowed: false, reason: 'explicit-deny', until },
		expiresAt: firstExpiry,
	})
	expect(
		await reading.api.explainDto({ subjectKey, definition, action: 'report.missing' }),
	).toMatchObject({
		allowed: false,
		enforced: false,
		decision: { allowed: false, reason: 'undeclared' },
	})
	const effective = await permissions.effectivePermissions({ context })
	expect(effective.map((entry) => entry.action)).toEqual(['report.read'])
})
