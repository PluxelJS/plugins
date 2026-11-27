import { BasePlugin, Plugin } from '@pluxel/core'
import { elysia } from '@pluxel/services/elysia'
import { libsql } from '@pluxel/services/sqlite/libsql'
import { createTestHost, type TestHost } from '@pluxel/test'
import { createDiskFixture } from '@pluxel/test/fixtures'
import type { WorkbenchPrincipal } from '@pluxel/workbench'
import { expect, it } from 'vitest'
import { Permissions, type PermissionHandle, type PermissionRequest } from '../src/index.ts'
import { PermissionsWorkbench, type PermissionWriteDto } from '../src/workbench.ts'
import { workbenchAccess } from '../src/workbench-target.ts'

const reader = { provider: 'auth', subject: 'reader' } as const
const writer = { provider: 'auth', subject: 'writer' } as const
const whitelist = { readers: [reader], writers: [writer] }

@Plugin()
class WorkbenchReports extends BasePlugin {
	private exportAction!: PermissionHandle

	constructor(private readonly permissions: Permissions) {
		super()
	}

	protected override init() {
		this.exportAction = this.permissions.declare({ action: 'report.export' })
		this.permissions.declare({ action: 'report.read' })
	}

	checkExport(request: PermissionRequest) {
		return this.permissions.check(this.exportAction, request)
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

it('selects Workbench read and write access from exact authenticated principal keys', () => {
	expect(workbenchAccess(writer, undefined)).toBe('write')
	expect(workbenchAccess(writer, whitelist)).toBe('write')
	expect(workbenchAccess(reader, whitelist)).toBe('read')
	expect(workbenchAccess({ ...reader, provider: 'another' }, whitelist)).toBe('none')
	expect(workbenchAccess(writer, {})).toBe('none')
})

it('explains and edits the persisted policy through real Workbench RPC', async () => {
	await using directory = await createDiskFixture({})
	await using host = await createTestHost({
		workbench: true,
		services: [elysia(), libsql({ directory: directory.path })],
	})
	await host.start(Permissions.nodeAddress(), { initialConfig: { workbench: whitelist } })
	const reports = await host.start(WorkbenchReports.nodeAddress())
	using reading = await openPermissions(host, reader)
	using editing = await openPermissions(host)

	const api = editing.api
	const readerApi = reading.api
	expect(await readerApi.accessDto()).toEqual({ writable: false })
	expect(await api.accessDto()).toEqual({ writable: true })
	let { policyRevision } = await readerApi.listGroupsDto({})
	await expect(
		readerApi.createGroupDto({ name: 'Hidden', expectedRevision: policyRevision }),
	).resolves.toMatchObject({
		ok: false,
		error: { code: 'FORBIDDEN' },
	})
	const [newParent, newChild] = ['Reviewers', 'Project reviewers']
	const parent = saved(
		await api.createGroupDto({ name: newParent, expectedRevision: policyRevision }),
	)
	const child = saved(
		await api.createGroupDto({
			name: newChild,
			parentGroupId: parent.groupId,
			rank: 20,
			expectedRevision: parent.policyRevision,
		}),
	)
	const owner = { kind: 'group', groupId: parent.groupId } as const
	const definition = WorkbenchReports.address()
	const input = {
		definition,
		action: 'report.export',
		subjectKey: 'chatbot:42',
		scopeKey: 'project:A',
	}
	const catalog = await api.listActionsDto({ definition, query: 'report.' })
	expect(catalog.items.map(({ action }) => action)).toEqual(['report.export', 'report.read'])
	const misspelledScope = { ...input, scope: 'project:B' }
	await expect(readerApi.explainDto(misspelledScope)).rejects.toThrow(
		'Unexpected permission test field: scope',
	)
	await expect(readerApi.explainDto(input)).resolves.toMatchObject({
		effect: 'deny',
		source: { kind: 'declared-default' },
	})

	const allow = { kind: 'set', definition, pattern: 'report.*', effect: 'allow' } as const
	await expect(
		api.applyRuleChangesDto({
			owner,
			changes: [allow, { ...allow, pattern: 'undeclared' }],
			expectedRevision: child.policyRevision,
		}),
	).resolves.toMatchObject({ ok: false, error: { code: 'INVALID_POLICY' } })
	expect(await api.listRulesDto({ owner, scopeKey: undefined, cursor: undefined })).toEqual({
		items: [],
		nextCursor: null,
		policyRevision: child.policyRevision,
	})
	const rules = saved(
		await api.applyRuleChangesDto({
			owner,
			changes: [allow, { ...allow, pattern: 'report.read' }],
			expectedRevision: child.policyRevision,
		}),
	)
	const bound = saved(
		await api.addGroupMemberDto({
			groupId: child.groupId,
			subjectKey: input.subjectKey,
			scopeKey: input.scopeKey,
			expectedRevision: rules.policyRevision,
		}),
	)
	await expect(readerApi.listGroupMembersDto({ groupId: child.groupId })).resolves.toMatchObject({
		items: [{ groupId: child.groupId, subjectKey: input.subjectKey, scopeKey: input.scopeKey }],
		policyRevision: bound.policyRevision,
	})
	const inherited = await readerApi.explainDto(input)
	expect(inherited).toMatchObject({
		effect: 'allow',
		catalogRevision: catalog.catalogRevision,
		policyRevision: bound.policyRevision,
		source: {
			kind: 'group-rule',
			group: { groupId: child.groupId, rank: 20, bindingScopeKey: input.scopeKey },
			rule: { owner, definition, pattern: 'report.*', effect: 'allow' },
			inheritance: [child.groupId, parent.groupId],
		},
	})
	expect(inherited.source.kind === 'group-rule' && inherited.source.rule.scopeKey).toBeUndefined()
	await expect(
		reports.checkExport({ subjectKey: input.subjectKey, scopeKey: input.scopeKey }),
	).resolves.toBe(true)
	await expect(readerApi.explainDto({ ...input, scopeKey: 'project:B' })).resolves.toMatchObject({
		effect: 'deny',
		source: { kind: 'declared-default' },
	})

	const override = {
		...allow,
		pattern: 'report.export',
		scopeKey: input.scopeKey,
		effect: 'deny',
	} as const
	const subject = { kind: 'subject', subjectKey: input.subjectKey } as const
	await expect(
		api.applyRuleChangesDto({
			owner: subject,
			changes: [override],
			expectedRevision: rules.policyRevision,
		}),
	).resolves.toMatchObject({
		ok: false,
		error: { code: 'REVISION_CONFLICT', currentRevision: bound.policyRevision },
	})
	policyRevision = saved(
		await api.applyRuleChangesDto({
			owner: subject,
			changes: [override],
			expectedRevision: bound.policyRevision,
		}),
	).policyRevision
	await expect(readerApi.explainDto(input)).resolves.toMatchObject({
		effect: 'deny',
		policyRevision,
		source: { kind: 'subject-rule', rule: { owner: subject, pattern: override.pattern } },
	})
	policyRevision = saved(
		await api.applyRuleChangesDto({
			owner: subject,
			changes: [
				{ kind: 'revoke', definition, pattern: override.pattern, scopeKey: override.scopeKey },
			],
			expectedRevision: policyRevision,
		}),
	).policyRevision
	await expect(readerApi.explainDto(input)).resolves.toMatchObject({
		effect: 'allow',
		policyRevision,
		source: { kind: 'group-rule', rule: { owner, pattern: 'report.*' } },
	})
	reading[Symbol.dispose]()
	await expect(Promise.resolve().then(() => readerApi.explainDto(input))).rejects.toThrow(
		/disposed|clos|abort/i,
	)
})

it('keeps local policy management available with every Workbench principal denied', async () => {
	await using directory = await createDiskFixture({})
	await using host = await createTestHost({
		workbench: true,
		services: [elysia(), libsql({ directory: directory.path })],
	})
	const permissions = await host.start(Permissions.nodeAddress(), {
		initialConfig: { workbench: {} },
	})
	await expect(permissions.listGroups()).resolves.toMatchObject({ policyRevision: 0 })
	await expect(openPermissions(host)).rejects.toThrow('openEntry rejected the request')
})
