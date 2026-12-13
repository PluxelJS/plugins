import { BasePlugin, Plugin } from '@pluxel/core'
import { elysia } from '@pluxel/services/elysia'
import {
	createPermContext,
	definePluginPermissions,
	formatPermissionScopeId,
	parsePermissionScopeId,
	Perm,
	permissions as installPermissions,
} from '@pluxel/services/permissions'
import { sqlite } from '@pluxel/services/sqlite'
import { libsql } from '@pluxel/services/sqlite/libsql'
import { createTestHost, type TestHost } from '@pluxel/test'
import { createDiskFixture } from '@pluxel/test/fixtures'
import type { WorkbenchPrincipal } from '@pluxel/workbench'
import { expect, it } from 'vitest'
import { PermissionsPlugin, definePermissionScopeCandidates } from '../src/index.ts'
import { PermissionsWorkbench, type PermissionWriteDto } from '../src/workbench.ts'

const reader = { provider: 'auth', subject: 'reader' } as const
const writer = { provider: 'auth', subject: 'writer' } as const
const whitelist = { readers: [reader], writers: [writer] }
const bigId = 91023456789012345678901234n

let translated = 0

@Plugin()
class WorkbenchReports extends BasePlugin {
	private readonly perm = this.ctx.service(Perm)
	protected override init() {
		this.perm.register(workbenchReportPerms)
	}
	private readonly targetGuild = workbenchReportPerms.scopes['discord.guild']
	private readonly targetChannel = workbenchReportPerms.scopes['discord.channel']
	readonly project = workbenchReportPerms.scopes.scope

	event(subjectKey: string) {
		return createPermContext(subjectKey, {
			scopes: [this.targetGuild.of(bigId), this.targetChannel.of(5)],
		})
	}

	can(context: Perm.Context) {
		return this.perm.can(workbenchReportPerms.actions['report.export'], context)
	}
}

const workbenchReportPerms = definePluginPermissions(WorkbenchReports, {
	scopes: {
		'discord.guild': { type: BigInt },
		'discord.channel': { type: Number },
		scope: { type: String },
	},
	actions: {
		'report.export': {
			label: (locale) => (locale === 'zh-TW' ? '匯出' : 'Export'),
			description: (locale?: string) => {
				translated++
				if (locale === 'bad') throw new Error('invalid translation')
				if (locale === 'malformed') return '\ud800'
				return locale === 'zh-TW' ? '匯出報表' : 'Export reports'
			},
			defaultEffect: 'deny',
		},
		'report.read': { description: 'Read\0summary', defaultEffect: 'allow' },
	},
})
const guild = workbenchReportPerms.scopes['discord.guild']

@Plugin()
class AlphaRoomPlugin extends BasePlugin {
	private readonly perm = this.ctx.service(Perm)
	protected override init() {
		this.perm.register(alphaRoomPerms)
	}
}

const alphaRoomPerms = definePluginPermissions(AlphaRoomPlugin, {
	scopes: { room: { type: String, label: 'Alpha Room' } },
	actions: {
		'room.enter': {
			description: 'Enter alpha room',
			defaultEffect: 'deny',
			scopes: ['room'],
		},
	},
})

@Plugin()
class BetaRoomPlugin extends BasePlugin {
	private readonly perm = this.ctx.service(Perm)
	protected override init() {
		this.perm.register(betaRoomPerms)
	}
}

const betaRoomPerms = definePluginPermissions(BetaRoomPlugin, {
	scopes: { room: { type: String, label: 'Beta Room' } },
	actions: {
		'room.enter': {
			description: 'Enter beta room',
			defaultEffect: 'deny',
			scopes: ['room'],
		},
	},
})

@Plugin()
class WorkbenchCandidateSource extends BasePlugin {
	constructor(private readonly permissions: PermissionsPlugin) {
		super()
	}

	protected override init() {
		this.permissions.registerCandidates({
			subjects: (query, { principal, signal }) => {
				signal.throwIfAborted()
				return {
					items:
						query.query === 'Alice'
							? [
									{
										subjectKey: 'member:A',
										label: `${query.locale === 'zh-TW' ? '愛麗絲' : 'Alice'} · ${principal.subject}`,
									},
								]
							: [],
					hint:
						query.action?.action === 'report.export'
							? query.locale === 'zh-TW'
								? '選擇匯出主體'
								: 'Choose the exporting subject'
							: undefined,
				}
			},
			scopes: [
				definePermissionScopeCandidates(guild, (query, { signal }) => {
					signal.throwIfAborted()
					return {
						items: [
							{
								value: query.query === 'noncanonical' ? ('07' as never) : bigId,
								label: query.locale === 'zh-TW' ? '公會 A' : 'Guild A',
							},
						],
					}
				}),
				definePermissionScopeCandidates(alphaRoomPerms.scopes.room, () => ({
					items: [{ value: 'a-1', label: 'Alpha #1' }],
				})),
				definePermissionScopeCandidates(betaRoomPerms.scopes.room, () => ({
					items: [{ value: 'b-1', label: 'Beta #1' }],
				})),
			],
		})
	}
}

@Plugin()
class BulkCatalogPlugin extends BasePlugin {
	private readonly perm = this.ctx.service(Perm)
	protected override init() {
		this.perm.register(bulkPerms)
	}
	get count() {
		return Object.keys(bulkPerms.actions).length
	}
}

const bulkPerms = definePluginPermissions(BulkCatalogPlugin, {
	actions: Object.fromEntries(
		Array.from({ length: 65 }, (_, i) => [
			`bulk.act${String(i).padStart(2, '0')}`,
			{
				description: `Bulk action ${i}`,
				defaultEffect: 'deny' as const,
			},
		]),
	),
})

function openPermissions(host: TestHost<true>, principal: WorkbenchPrincipal = writer) {
	return host.workbench.open({
		target: PermissionsPlugin.nodeAddress(),
		entry: PermissionsWorkbench.manager,
		principal,
		location: '/permissions',
	})
}

function saved<T extends { readonly policyRevision: number }>(dto: PermissionWriteDto<T>): T {
	if (!dto.ok) throw new Error(dto.error.message)
	return dto.value
}

it('shares exact principal checks with other plugins without loading a Workbench service', async () => {
	await using directory = await createDiskFixture({})
	await using host = await createTestHost({
		services: [sqlite(libsql({ directory: directory.path })), installPermissions()],
	})
	const permissions = await host.start(PermissionsPlugin.nodeAddress(), {
		initialConfig: { workbench: { readers: [reader, writer], writers: [writer] } },
	})
	expect(permissions.workbenchAccess(writer)).toBe('write')
	expect(permissions.workbenchAccess({ ...reader, displayName: writer.subject })).toBe('read')
	expect(permissions.workbenchAccess({ ...reader, provider: 'another' })).toBe('none')
	expect(permissions.workbenchAccess({ ...writer, subject: 'another' })).toBe('none')
})

it('searches authenticated candidates and applies their canonical subject and resource through the same editor', async () => {
	await using directory = await createDiskFixture({})
	await using host = await createTestHost({
		workbench: true,
		services: [elysia(), sqlite(libsql({ directory: directory.path })), installPermissions()],
	})
	const permissions = await host.start(PermissionsPlugin.nodeAddress(), {
		initialConfig: { enforce: true, workbench: whitelist },
	})
	await host.start(WorkbenchReports.nodeAddress())
	await host.start(WorkbenchCandidateSource.nodeAddress())
	using reading = await openPermissions(host, reader)
	using editing = await openPermissions(host)
	await expect(openPermissions(host, { provider: 'auth', subject: 'other' })).rejects.toThrow(
		/permission|access|denied|forbidden|session|unauthorized|workbench/i,
	)
	expect(await reading.api.accessDto()).toEqual({ writable: false, candidates: true })
	const address = { definition: WorkbenchReports.nodeAddress().definition, action: 'report.export' }
	const search = { kind: 'subject', query: ' Alice ', limit: 10, action: address } as const
	await expect(reading.api.searchCandidatesDto({ ...search, limit: 41 })).rejects.toThrow(/limit/)
	const found = await reading.api.searchCandidatesDto(search)
	expect(found).toMatchObject({
		items: [{ label: 'Alice · reader' }],
		hint: 'Choose the exporting subject',
	})
	await expect(reading.api.searchCandidatesDto({ ...search, locale: '\0' })).rejects.toThrow(
		/locale/,
	)
	await expect(reading.api.searchCandidatesDto({ ...search, locale: 'zh-TW' })).resolves.toEqual({
		items: [{ kind: 'subject', subjectKey: 'member:A', label: '愛麗絲 · reader' }],
		hint: '選擇匯出主體',
	})
	const scope = await editing.api.searchCandidatesDto({
		kind: 'scope',
		scopeId: guild.scopeId,
		query: '',
		limit: 10,
		locale: 'zh-TW',
	})
	await expect(
		editing.api.searchCandidatesDto({
			kind: 'scope',
			scopeId: guild.scopeId,
			query: 'noncanonical',
			limit: 10,
		}),
	).rejects.toThrow(/bigint/)
	const [subject] = found.items
	const [guildCandidate] = scope.items
	if (subject?.kind !== 'subject' || guildCandidate?.kind !== 'scope')
		throw new Error('Expected candidates')
	expect(guildCandidate.value).toBe(String(bigId))
	expect(guildCandidate.label).toBe('公會 A')
	expect(guildCandidate.scopeId).toBe(guild.scopeId)
	const dimension = parsePermissionScopeId(guildCandidate.scopeId)
	const edit = {
		expectedRevision: permissions.getStatus().policyRevision,
		changes: [
			{
				kind: 'set-grant',
				owner: { kind: 'subject', subjectKey: subject.subjectKey },
				target: { definition: address.definition, pattern: address.action },
				effect: 'allow',
				selector: [
					{
						...dimension,
						values: [guildCandidate.value],
					},
				],
			},
		],
	} as const
	await expect(reading.api.applyChangesDto(edit)).resolves.toMatchObject({
		ok: false,
		error: { code: 'forbidden' },
	})
	await expect(
		editing.api.applyChangesDto({
			...edit,
			changes: [{ ...edit.changes[0], target: address }],
		} as unknown as Parameters<typeof editing.api.applyChangesDto>[0]),
	).rejects.toThrow(/grant target field: action/)
	saved(await editing.api.applyChangesDto(edit))
	const request = { ...address, subjectKey: subject.subjectKey }
	await expect(
		reading.api.explainDto({
			...request,
			scopes: [
				{
					...dimension,
					value: guildCandidate.value,
				},
			],
		}),
	).resolves.toMatchObject({ allowed: true })
	await expect(
		reading.api.explainDto({
			...request,
			scopes: [{ ...dimension, value: '88' }],
		}),
	).resolves.toMatchObject({ allowed: false })
	await host.stop(WorkbenchCandidateSource.nodeAddress())
	await expect(reading.api.searchCandidatesDto(search)).resolves.toEqual({ items: [] })
})

it('round-trips multidimensional typed selectors, edits by stable IDs, and renders the decision facts through real RPC', async () => {
	await using directory = await createDiskFixture({})
	await using host = await createTestHost({
		workbench: true,
		services: [elysia(), sqlite(libsql({ directory: directory.path })), installPermissions()],
	})
	const permissions = await host.start(PermissionsPlugin.nodeAddress(), {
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
		error: { code: 'forbidden' },
	})
	const definition = WorkbenchReports.address()
	const availableScopes = await read.listScopesDto({})
	expect(availableScopes.items).toEqual([
		{
			scopeId: formatPermissionScopeId(definition, 'discord.channel'),
			definition,
			key: 'discord.channel',
			codec: 'integerId',
		},
		{
			scopeId: formatPermissionScopeId(definition, 'discord.guild'),
			definition,
			key: 'discord.guild',
			codec: 'bigintId',
		},
		{
			scopeId: formatPermissionScopeId(definition, 'scope'),
			definition,
			key: 'scope',
			codec: 'stringId',
		},
	])
	expect(await read.listRolesDto({})).toMatchObject({
		policyRevision: 0,
		items: [{ roleId: 1, rank: null, isBase: true, name: '@everyone' }],
	})
	const role = saved(await api.createRoleDto({ name: 'Editor', rank: 12, expectedRevision: 0 }))
	const owner = { kind: 'role', roleId: role.roleId } as const
	const selector = [
		{ definition, key: 'discord.guild', values: [String(bigId)] },
		{ definition, key: 'discord.channel', values: ['5'] },
	]
	const scopes = selector.map(({ definition: def, key, values }) => ({
		definition: def,
		key,
		value: values[0]!,
	}))
	const input = { definition, subjectKey: 'member:A', action: 'report.export', scopes }
	const badInput = { ...input, scopeKey: 'old' }
	await expect(read.explainDto(badInput)).rejects.toThrow(/Unexpected.*scopeKey/)
	await expect(
		read.explainDto({ ...input, scopes: [{ definition, key: 'discord.guild', value: '01' }] }),
	).rejects.toThrow(/canonical decimal/)
	await expect(
		read.explainDto({
			...input,
			scopes: [
				{ definition, key: 'discord.guild', value: '1' },
				{ definition, key: 'discord.guild', value: '2' },
			],
		}),
	).rejects.toThrow(/Duplicate|Conflicting/i)
	await expect(read.explainDto(input)).resolves.toMatchObject({
		decision: { allowed: false, reason: 'default_deny' },
	})

	const assigned = saved(
		await api.applyChangesDto({
			expectedRevision: role.policyRevision,
			changes: [
				{
					kind: 'set-membership',
					subjectKey: input.subjectKey,
					role: { kind: 'role', roleId: role.roleId },
					selector: [selector[0]!],
				},
				{
					kind: 'set-grant',
					owner,
					target: { definition, pattern: 'report.*' },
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
	const effective = await permissions.getEffectivePermissions(rawContext, { locale: 'zh-TW' })
	expect(effective).toEqual(
		expect.arrayContaining([
			expect.objectContaining({ action: 'report.export', label: '匯出', description: '匯出報表' }),
			expect.objectContaining({ action: 'report.read', description: 'Read\0summary' }),
		]),
	)
	await expect(read.listActionsDto({ locale: 'zh-TW' })).resolves.toMatchObject({
		items: [
			{ action: 'report.export', label: '匯出', description: '匯出報表' },
			{ action: 'report.read', description: 'Read\0summary' },
		],
	})
	await expect(read.listActionsDto({ locale: 'en' })).resolves.toMatchObject({
		items: [
			{ action: 'report.export', label: 'Export', description: 'Export reports' },
			{ action: 'report.read', description: 'Read\0summary' },
		],
	})
	await expect(read.listActionsDto({ locale: 'bad' })).rejects.toThrow(/report\.export.*"bad"/)
	await expect(read.listActionsDto({ locale: 'malformed' })).rejects.toThrow(
		/report\.export.*"malformed"/,
	)
	expect(await read.listByScopeDto({ scopeId: guild.scopeId, value: String(bigId) })).toMatchObject(
		{
			items: [{ kind: 'membership', membership: { membershipId, selector: [selector[0]!] } }],
		},
	)
	expect(await read.listGrantsDto({ owner })).toMatchObject({ items: [{ grantId }] })

	const expiresAt = Date.now() + 30_000
	const withMute = saved(
		await api.applyChangesDto({
			expectedRevision: 2,
			changes: [
				{
					kind: 'set-grant',
					owner: { kind: 'subject', subjectKey: input.subjectKey },
					target: { definition, pattern: 'report.export' },
					effect: 'deny',
					selector,
					expiresAt,
				},
			],
		}),
	)
	const blocked = await read.explainDto(input)
	expect(blocked.decision).toEqual({ allowed: false, reason: 'explicit_deny', until: expiresAt })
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
			scopeId: guild.scopeId,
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
	const permissions = await host.start(PermissionsPlugin.nodeAddress(), {
		initialConfig: { workbench: {} },
	})
	expect(permissions.workbenchAccess(writer)).toBe('none')
	await expect(permissions.listRoles()).resolves.toMatchObject({ policyRevision: 0 })
	await expect(openPermissions(host)).rejects.toThrow('openEntry rejected the request')
})

it('shows actual preview access separately from a temporary policy denial over Workbench RPC', async () => {
	await using directory = await createDiskFixture({})
	await using host = await createTestHost({
		workbench: true,
		services: [elysia(), sqlite(libsql({ directory: directory.path })), installPermissions()],
	})
	const permissions = await host.start(PermissionsPlugin.nodeAddress(), {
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
		target: { definition, pattern: action },
		effect: 'deny',
	} as const
	const status = permissions.getStatus()
	expect(status.enforce).toBe(false)
	saved(
		await editing.api.applyChangesDto({
			expectedRevision: status.policyRevision,
			changes: [
				{ ...grant, expiresAt: firstExpiry },
				{
					...grant,
					selector: [{ definition, key: 'discord.channel', values: ['5'] }],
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
		decision: { allowed: false, reason: 'explicit_deny', until },
		expiresAt: firstExpiry,
	})
	expect(
		await reading.api.explainDto({ subjectKey, definition, action: 'report.missing' }),
	).toMatchObject({
		allowed: false,
		enforced: false,
		decision: { allowed: false, reason: 'undeclared' },
	})
	const effective = await permissions.getEffectivePermissions(context)
	expect(effective.map((entry) => entry.action)).toEqual(['report.read'])
})

it('serves workspaceOverviewDto, ownerPolicyDto, listPolicySubjectsDto, batchExplainDto, and atomic multi-op applyChangesDto', async () => {
	await using directory = await createDiskFixture({})
	await using host = await createTestHost({
		workbench: true,
		services: [elysia(), sqlite(libsql({ directory: directory.path })), installPermissions()],
	})
	await host.start(PermissionsPlugin.nodeAddress(), {
		initialConfig: { workbench: whitelist, superSubjects: ['member:root'] },
	})
	await host.start(WorkbenchReports.nodeAddress())
	using reading = await openPermissions(host, reader)
	using editing = await openPermissions(host)
	const definition = WorkbenchReports.address()

	// Read-only principal cannot mutate role parents or apply changes.
	await expect(
		reading.api.setRoleParentsDto({ roleId: 2, parentIds: [], expectedRevision: 0 }),
	).resolves.toMatchObject({ ok: false, error: { code: 'forbidden' } })
	await expect(
		reading.api.applyChangesDto({ expectedRevision: 0, changes: [] }),
	).resolves.toMatchObject({ ok: false, error: { code: 'forbidden' } })

	// Atomic multi-op batch over Workbench RPC.
	const created = saved(
		await editing.api.applyChangesDto({
			expectedRevision: 0,
			changes: [
				{
					kind: 'create-role',
					ref: 'helper',
					name: 'Helper',
					rank: 10,
					description: 'Support team',
				},
				{
					kind: 'create-role',
					ref: 'mod',
					name: 'Moderator',
					rank: 30,
					parents: [{ kind: 'new-role', ref: 'helper' }],
				},
				{
					kind: 'set-grant',
					owner: { kind: 'new-role', ref: 'helper' },
					target: { definition, pattern: 'report.export' },
					effect: 'allow',
				},
				{
					kind: 'set-membership',
					subjectKey: 'member:alice',
					role: { kind: 'new-role', ref: 'mod' },
				},
				{
					kind: 'set-grant',
					owner: { kind: 'subject', subjectKey: 'member:alice' },
					target: { definition, pattern: 'report.read' },
					effect: 'deny',
				},
			],
		}),
	)
	const helperId = created.createdRoles!.helper!
	const modId = created.createdRoles!.mod!

	const overview = await reading.api.workspaceOverviewDto({ locale: 'en-US' })
	expect(overview.status).toMatchObject({ enforce: true, policyRevision: 1 })
	expect(overview.roles.find((r) => r.roleId === helperId)).toMatchObject({
		name: 'Helper',
		description: 'Support team',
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

	const modPolicy = await reading.api.ownerPolicyDto({ owner: { kind: 'role', roleId: modId } })
	expect(modPolicy.role?.roleId).toBe(modId)
	expect(modPolicy.directGrants).toHaveLength(0)
	expect(modPolicy.inheritedGrants).toHaveLength(1)
	expect(modPolicy.inheritedGrants[0]).toMatchObject({
		fromRoleId: helperId,
		viaRoleId: helperId,
		grant: { pattern: 'report.export', effect: 'allow' },
	})
	expect(modPolicy.memberships).toHaveLength(1)

	const alicePolicy = await reading.api.ownerPolicyDto({
		owner: { kind: 'subject', subjectKey: 'member:alice' },
	})
	expect(alicePolicy.isSuperSubject).toBe(false)
	expect(alicePolicy.directGrants).toHaveLength(1)
	expect(alicePolicy.inheritedGrants).toHaveLength(1)
	expect(alicePolicy.inheritedGrants[0]).toMatchObject({
		fromRoleId: helperId,
		viaRoleId: modId,
	})

	const rootPolicy = await reading.api.ownerPolicyDto({
		owner: { kind: 'subject', subjectKey: 'member:root' },
	})
	expect(rootPolicy.isSuperSubject).toBe(true)

	const subjects = await reading.api.listPolicySubjectsDto({ query: 'alice' })
	expect(subjects.items).toEqual([{ subjectKey: 'member:alice', grantCount: 1, roleIds: [modId] }])

	const batch = await reading.api.batchExplainDto({
		subjectKey: 'member:alice',
		actions: [
			{ definition, action: 'report.export' },
			{ definition, action: 'report.read' },
		],
	})
	expect(batch.policyRevision).toBe(1)
	expect(batch.results).toHaveLength(2)
	expect(batch.results[0]).toMatchObject({
		allowed: true,
		source: { kind: 'grant', inheritedFromRoleId: modId },
	})
	expect(batch.results[1]).toMatchObject({
		allowed: false,
		decision: { allowed: false, reason: 'explicit_deny' },
	})

	// Unlink parent via setRoleParentsDto and verify immediate effect in batchExplainDto.
	saved(
		await editing.api.setRoleParentsDto({
			roleId: modId,
			parentIds: [],
			expectedRevision: 1,
		}),
	)
	const afterUnlink = await reading.api.batchExplainDto({
		subjectKey: 'member:alice',
		actions: [{ definition, action: 'report.export' }],
	})
	expect(afterUnlink.policyRevision).toBe(2)
	expect(afterUnlink.results[0]!.allowed).toBe(false)
})

it('supports optional limit (1..500) on listActions with cursor safety and default 50', async () => {
	await using directory = await createDiskFixture({})
	await using host = await createTestHost({
		workbench: true,
		services: [elysia(), sqlite(libsql({ directory: directory.path })), installPermissions()],
	})
	const permissions = await host.start(PermissionsPlugin.nodeAddress(), {
		initialConfig: { enforce: true, workbench: whitelist },
	})
	await host.start(BulkCatalogPlugin.nodeAddress())

	// Default limit remains 50
	const defaultPage1 = await permissions.listActions()
	expect(defaultPage1.items).toHaveLength(50)
	expect(defaultPage1.nextCursor).not.toBeNull()
	const defaultPage2 = await permissions.listActions({ cursor: defaultPage1.nextCursor! })
	expect(defaultPage2.items).toHaveLength(15)
	expect(defaultPage2.nextCursor).toBeNull()

	// Custom large limit loads all 65 in a single page
	const largePage = await permissions.listActions({ limit: 500 })
	expect(largePage.items).toHaveLength(65)
	expect(largePage.nextCursor).toBeNull()

	// Small custom limit paginates cleanly and rejects cursor reused with a different limit
	const smallPage1 = await permissions.listActions({ limit: 20 })
	expect(smallPage1.items).toHaveLength(20)
	expect(smallPage1.nextCursor).not.toBeNull()
	await expect(
		permissions.listActions({ limit: 30, cursor: smallPage1.nextCursor! }),
	).rejects.toThrow(/cursor/i)
	const smallPage2 = await permissions.listActions({ limit: 20, cursor: smallPage1.nextCursor! })
	expect(smallPage2.items).toHaveLength(20)

	// Invalid limit values rejected
	await expect(permissions.listActions({ limit: 0 })).rejects.toThrow(TypeError)
	await expect(permissions.listActions({ limit: 501 })).rejects.toThrow(TypeError)
	await expect(permissions.listActions({ limit: 1.5 })).rejects.toThrow(TypeError)
})

it('separates candidates and scope RPC operations for two plugins sharing the same local scope key', async () => {
	await using directory = await createDiskFixture({})
	await using host = await createTestHost({
		workbench: true,
		services: [elysia(), sqlite(libsql({ directory: directory.path })), installPermissions()],
	})
	await host.start(PermissionsPlugin.nodeAddress(), {
		initialConfig: { enforce: true, workbench: whitelist },
	})
	await host.start([
		AlphaRoomPlugin.nodeAddress(),
		BetaRoomPlugin.nodeAddress(),
		WorkbenchCandidateSource.nodeAddress(),
	])
	using editing = await openPermissions(host)
	const api = editing.api

	// The canonical scope IDs distinguish the two plugins' local room keys.
	const alphaScopeId = formatPermissionScopeId(AlphaRoomPlugin.address(), 'room')
	const betaScopeId = formatPermissionScopeId(BetaRoomPlugin.address(), 'room')
	const alphaById = await api.searchCandidatesDto({
		kind: 'scope',
		scopeId: alphaScopeId,
		query: '',
		limit: 10,
	})
	expect(alphaById.items).toEqual([
		{
			kind: 'scope',
			scopeId: alphaScopeId,
			value: 'a-1',
			label: 'Alpha #1',
		},
	])
	const betaById = await api.searchCandidatesDto({
		kind: 'scope',
		scopeId: betaScopeId,
		query: '',
		limit: 10,
	})
	expect(betaById.items).toEqual([
		{
			kind: 'scope',
			scopeId: betaScopeId,
			value: 'b-1',
			label: 'Beta #1',
		},
	])

	// Apply grants for both plugins via RPC DTOs and verify listByScopeDto / clearScopePolicyDto isolation.
	saved(
		await api.applyChangesDto({
			expectedRevision: 0,
			changes: [
				{
					kind: 'set-grant',
					owner: { kind: 'subject', subjectKey: 'user:1' },
					target: { definition: AlphaRoomPlugin.address(), pattern: 'room.enter' },
					effect: 'allow',
					selector: [{ definition: AlphaRoomPlugin.address(), key: 'room', values: ['a-1'] }],
				},
				{
					kind: 'set-grant',
					owner: { kind: 'subject', subjectKey: 'user:1' },
					target: { definition: BetaRoomPlugin.address(), pattern: 'room.enter' },
					effect: 'allow',
					selector: [{ definition: BetaRoomPlugin.address(), key: 'room', values: ['a-1'] }],
				},
			],
		}),
	)
	const alphaScopeRows = await api.listByScopeDto({ scopeId: alphaScopeId, value: 'a-1' })
	const betaScopeRows = await api.listByScopeDto({
		scopeId: betaScopeId,
		value: 'a-1',
	})
	expect(alphaScopeRows.items).toHaveLength(1)
	expect(betaScopeRows.items).toHaveLength(1)
	expect(alphaScopeRows.items[0]).toMatchObject({
		kind: 'grant',
		grant: { definition: AlphaRoomPlugin.address() },
	})
	expect(betaScopeRows.items[0]).toMatchObject({
		kind: 'grant',
		grant: { definition: BetaRoomPlugin.address() },
	})

	saved(
		await api.clearScopePolicyDto({
			scopeId: alphaScopeId,
			value: 'a-1',
			expectedRevision: 1,
		}),
	)
	const alphaAfterClear = await api.listByScopeDto({ scopeId: alphaScopeId, value: 'a-1' })
	const betaAfterClear = await api.listByScopeDto({ scopeId: betaScopeId, value: 'a-1' })
	expect(alphaAfterClear.items).toEqual([])
	expect(betaAfterClear.items).toHaveLength(1)
})

it('routes candidate queries only to matching handlers and supports Disposable cleanup', async () => {
	await using directory = await createDiskFixture({})
	await using host = await createTestHost({
		workbench: true,
		services: [elysia(), sqlite(libsql({ directory: directory.path })), installPermissions()],
	})
	const [permissions] = await host.start([
		PermissionsPlugin.nodeAddress(),
		AlphaRoomPlugin.nodeAddress(),
		BetaRoomPlugin.nodeAddress(),
	])
	const calls: string[] = []
	{
		using _handle = permissions.registerCandidates({
			subjects: () => {
				calls.push('subjects')
				return { items: [{ subjectKey: 'user:1', label: 'User One' }] }
			},
			scopes: [
				definePermissionScopeCandidates(alphaRoomPerms.scopes.room, () => {
					calls.push('alpha')
					return { items: [{ value: 'a-1', label: 'Alpha #1' }] }
				}),
				definePermissionScopeCandidates(betaRoomPerms.scopes.room, () => {
					calls.push('beta')
					return { items: [{ value: 'b-1', label: 'Beta #1' }] }
				}),
			],
		})
		using session = await openPermissions(host, reader)
		expect(await session.api.accessDto()).toEqual({ writable: true, candidates: true })
		const alphaFound = await session.api.searchCandidatesDto({
			kind: 'scope',
			scopeId: alphaRoomPerms.scopes.room.scopeId,
			query: '',
			limit: 10,
		})
		expect(alphaFound.items).toEqual([
			{
				kind: 'scope',
				scopeId: alphaRoomPerms.scopes.room.scopeId,
				value: 'a-1',
				label: 'Alpha #1',
			},
		])
		expect(calls).toEqual(['alpha'])

		const subjectFound = await session.api.searchCandidatesDto({
			kind: 'subject',
			query: '',
			limit: 10,
		})
		expect(subjectFound.items).toEqual([
			{ kind: 'subject', subjectKey: 'user:1', label: 'User One' },
		])
		expect(calls).toEqual(['alpha', 'subjects'])
	}
	// After `using` exits, candidate handle is disposed and Workbench reports no candidates.
	using sessionAfter = await openPermissions(host, reader)
	expect(await sessionAfter.api.accessDto()).toEqual({ writable: true })
})
