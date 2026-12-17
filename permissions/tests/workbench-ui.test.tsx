import { MantineProvider } from '@mantine/core'
import { formatPluginDefinitionReference, parsePluginDefinitionReference } from '@pluxel/core'
import { formatPermissionScopeId } from '@pluxel/services/permissions'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import {
	BASE_ROLE_ID,
	type PermissionCatalogAction,
	type PermissionGrant,
	type PermissionMembership,
	type PermissionOwnerPolicy,
	type PermissionRoleOverview,
	type PermissionScope,
	type PermissionWorkspaceOverview,
} from '../src/contracts.ts'
import type { PermissionCandidateQuery } from '../src/workbench-contract.ts'

const reportDef = parsePluginDefinitionReference('package:@acme/reports::Reports')
const chatDef = parsePluginDefinitionReference('package:@acme/chat::Chat')
const botDef = parsePluginDefinitionReference('package:@acme/bot::Bot')

const guildScopeId = formatPermissionScopeId({ definition: chatDef, key: 'guild' })
const channelScopeId = formatPermissionScopeId({ definition: chatDef, key: 'channel' })

const scopes = [
	{
		scopeId: guildScopeId,
		definition: chatDef,
		key: 'guild',
		codec: 'bigintId',
		label: '服务器',
		description: 'Discord 服务器 ID',
	},
	{
		scopeId: channelScopeId,
		definition: chatDef,
		key: 'channel',
		codec: 'integerId',
		label: '频道',
	},
] as const satisfies readonly PermissionScope[]

const actions: readonly PermissionCatalogAction[] = [
	{
		definition: reportDef,
		action: 'report.export',
		defaultEffect: 'deny',
		label: '导出',
		description: '导出报表明细',
		scopes: [guildScopeId],
	},
	{
		definition: reportDef,
		action: 'report.view',
		defaultEffect: 'allow',
		description: '查看报表总览',
	},
	{
		definition: chatDef,
		action: 'chat.send',
		defaultEffect: 'allow',
		description: '发送聊天消息',
		scopes: [channelScopeId],
	},
]

const baselineRoles: readonly PermissionRoleOverview[] = [
	{
		roleId: BASE_ROLE_ID,
		name: '@everyone',
		rank: null,
		description: null,
		parentIds: [],
		isBase: true,
		grantCount: 1,
		memberCount: 0,
	},
	{
		roleId: 2,
		name: '管理员',
		rank: 100,
		description: '最高管理组',
		parentIds: [3],
		isBase: false,
		grantCount: 2,
		memberCount: 1,
	},
	{
		roleId: 3,
		name: '版主',
		rank: 50,
		description: '日常巡查',
		parentIds: [],
		isBase: false,
		grantCount: 1,
		memberCount: 2,
	},
	{
		roleId: 4,
		name: 'VIP',
		rank: null,
		description: '无职级功能组',
		parentIds: [],
		isBase: false,
		grantCount: 0,
		memberCount: 1,
	},
]

const overview: PermissionWorkspaceOverview = {
	status: { enforce: true, policyRevision: 12, catalogRevision: 4 },
	roles: baselineRoles,
	scopes,
}

const adminGrant: PermissionGrant = {
	grantId: 101,
	owner: { kind: 'role', roleId: 2 },
	definition: reportDef,
	pattern: 'report.export',
	selector: [{ definition: chatDef, key: 'guild', values: ['91023456789012345678901234'] }],
	effect: 'allow',
	expiresAt: null,
}

const modGrant: PermissionGrant = {
	grantId: 102,
	owner: { kind: 'role', roleId: 3 },
	definition: chatDef,
	pattern: 'chat.send',
	selector: [],
	effect: 'allow',
	expiresAt: null,
}

const adminPolicy: PermissionOwnerPolicy = {
	policyRevision: 12,
	owner: { kind: 'role', roleId: 2 },
	role: baselineRoles[1],
	directGrants: [adminGrant],
	inheritedGrants: [{ grant: modGrant, fromRoleId: 3, viaRoleId: 3 }],
	memberships: [
		{
			membershipId: 501,
			subjectKey: 'discord:42',
			roleId: 2,
			selector: [],
			expiresAt: null,
		},
	],
	childRoleIds: [],
	truncated: false,
}

const modPolicy: PermissionOwnerPolicy = {
	policyRevision: 12,
	owner: { kind: 'role', roleId: 3 },
	role: baselineRoles[2],
	directGrants: [modGrant],
	inheritedGrants: [],
	memberships: [],
	childRoleIds: [2],
	truncated: false,
}

let mockWritable = false
let hasCandidates = false
let mockLocale = 'zh-CN'
const candidateSearches: PermissionCandidateQuery[] = []

vi.mock('@pluxel/workbench/react', () => ({
	createWorkbenchRenderer: () => ({
		render: (View: unknown) => View,
		useWorkbench: () => ({
			api: {},
			host: {
				colorScheme: 'dark',
				locale: mockLocale,
				document: null,
				notify: () => {},
				confirm: async () => false,
			},
		}),
		query: () => ({
			useQuery: () => ({
				status: 'success',
				isPending: false,
				isFetching: false,
				data: { writable: mockWritable, ...(hasCandidates ? { candidates: true } : {}) },
			}),
		}),
		queryFamily: (factory: (ctx: unknown, arg: unknown) => { queryKey: readonly unknown[] }) => ({
			useQuery: (arg: unknown) => {
				const key = factory({ api: {} }, arg).queryKey
				const tag = key[1]
				if (tag === 'candidates') {
					const input = arg as PermissionCandidateQuery & { enabled?: boolean }
					if (input.enabled === false)
						return { status: 'pending', isPending: true, isFetching: false }
					candidateSearches.push(input)
					return {
						status: 'success',
						isPending: false,
						isFetching: false,
						data: {
							items: [
								{ kind: 'subject', subjectKey: 'member:B', label: 'Other Alice' },
								{ kind: 'subject', subjectKey: 'member:A', label: 'Alice in English' },
							],
						},
					}
				}
				if (tag === 'workspace-overview') {
					return { status: 'success', isPending: false, isFetching: false, data: overview }
				}
				if (tag === 'all-actions') {
					return {
						status: 'success',
						isPending: false,
						isFetching: false,
						data: { catalogRevision: 4, items: actions },
					}
				}
				if (tag === 'owner-policy') {
					return { status: 'success', isPending: false, isFetching: false, data: adminPolicy }
				}
				if (tag === 'multi-role-policies') {
					return {
						status: 'success',
						isPending: false,
						isFetching: false,
						data: [adminPolicy, modPolicy],
					}
				}
				if (tag === 'policy-subjects') {
					return {
						status: 'success',
						isPending: false,
						isFetching: false,
						data: {
							policyRevision: 12,
							nextCursor: null,
							items: [{ subjectKey: 'discord:42', grantCount: 1, roleIds: [2, 3] }],
						},
					}
				}
				return { status: 'success', isPending: false, isFetching: false, data: { items: [] } }
			},
		}),
	}),
}))

import { useLocalizedCandidate, type PickedCandidate } from '../src/ui/candidate-input.tsx'
import { EntityEditor } from '../src/ui/entity-editor.tsx'
import { ExpiryBadgePicker } from '../src/ui/expiry-picker.tsx'
import { ExplainDrawer } from '../src/ui/explain-drawer.tsx'
import { GrantTable } from '../src/ui/grant-table.tsx'
import PermissionsManager from '../src/ui/manager.tsx'
import { MatrixView } from '../src/ui/matrix-view.tsx'
import {
	buildPluginCatalogBuckets,
	buildQuickAddOptions,
	QuickAddBar,
} from '../src/ui/quick-add-bar.tsx'
import {
	ContextChipsEditor,
	groupAvailableScopes,
	ScopeInput,
	scopeResources,
} from '../src/ui/scope-input.tsx'
import { EntitySidebar } from '../src/ui/sidebar.tsx'
import {
	applyDraftToOwnerPolicy,
	applyDraftToRoles,
	buildRoleNameMap,
	buildRoleTreeRows,
	compileStagedChanges,
	countStagedChanges,
	createEmptyDraft,
	describeStagedChanges,
	normalizeSelector,
	reorderRankedRoles,
	selectorsEqual,
	stageAddGrant,
	stageAddMembership,
	stageCreateRole,
	stageDeleteNewRole,
	stageDeleteRole,
	stageRevokeGrant,
	stageRevokeMembership,
	stageSetRoleParents,
	stageUpdateGrant,
	stageUpdateMembership,
	stageUpdateRole,
	undoDeleteRole,
	projectRoleRelations,
} from '../src/ui/staging.ts'
import {
	compareNatural,
	comparePermissionPattern,
	scopeDisplayLabel,
	scopeLabelMap,
} from '../src/ui/support.tsx'

it('looks up an existing pick in the new Workbench language by the original search and retains its canonical key', () => {
	const existing: PickedCandidate = {
		candidate: { kind: 'subject', subjectKey: 'member:A', label: '愛麗絲' },
		search: { kind: 'subject', query: 'Alice', limit: 20, locale: 'zh-CN' },
	}
	function PickedSubject() {
		return (
			<output>
				{useLocalizedCandidate(existing)?.label} (
				{existing.candidate.kind === 'subject' && existing.candidate.subjectKey})
			</output>
		)
	}
	hasCandidates = true
	try {
		expect(renderToStaticMarkup(<PickedSubject />)).toContain('愛麗絲 (member:A)')
		expect(candidateSearches).toEqual([])

		mockLocale = 'en-US'
		expect(renderToStaticMarkup(<PickedSubject />)).toContain('Alice in English (member:A)')
		expect(candidateSearches).toEqual([
			{ kind: 'subject', query: 'Alice', limit: 20, locale: 'en-US', enabled: true },
		])
		const page = renderToStaticMarkup(<PermissionsManager />)
		expect(page).toContain('This session is read-only')
		expect(page).toContain('Role matrix')
	} finally {
		mockLocale = 'zh-CN'
		hasCandidates = false
		candidateSearches.length = 0
	}
})

describe('staging engine', () => {
	it('compiles multi-op atomic batches with create-role, new-role parents, grants, and memberships in valid order', () => {
		let draft = createEmptyDraft()
		const createdA = stageCreateRole(draft, { name: '助手', rank: 20, description: '新手协助' })
		draft = createdA.draft
		const createdB = stageCreateRole(draft, {
			name: '见习版主',
			rank: 40,
			parents: [
				{ kind: 'role', roleId: 3 },
				{ kind: 'new-role', ref: createdA.ref },
			],
		})
		draft = createdB.draft
		draft = stageAddGrant(draft, {
			owner: { kind: 'new-role', ref: createdB.ref },
			definition: reportDef,
			pattern: 'report.view',
			selector: [{ definition: chatDef, key: 'guild', values: ['7'] }],
			effect: 'allow',
		})
		draft = stageAddMembership(draft, {
			subjectKey: 'discord:99',
			role: { kind: 'new-role', ref: createdB.ref },
			selector: [{ definition: chatDef, key: 'channel', values: ['5'] }],
			expiresAt: 1_900_000_000_000,
		})
		draft = stageSetRoleParents(
			draft,
			{ kind: 'role', roleId: 2 },
			[
				{ kind: 'role', roleId: 3 },
				{ kind: 'new-role', ref: createdB.ref },
			],
			baselineRoles,
		)

		expect(countStagedChanges(draft)).toBe(5)
		const changes = compileStagedChanges(draft, baselineRoles)
		expect(changes.map((c) => c.kind)).toEqual([
			'create-role',
			'create-role',
			'set-role-parents',
			'set-grant',
			'set-membership',
		])
		expect(changes[1]).toMatchObject({
			kind: 'create-role',
			ref: createdB.ref,
			parents: [
				{ kind: 'new-role', ref: createdA.ref },
				{ kind: 'role', roleId: 3 },
			],
		})
		expect(changes[3]).toMatchObject({
			kind: 'set-grant',
			owner: { kind: 'new-role', ref: createdB.ref },
			target: { definition: reportDef, pattern: 'report.view' },
			effect: 'allow',
		})
		expect(changes[4]).toMatchObject({
			kind: 'set-membership',
			subjectKey: 'discord:99',
			role: { kind: 'new-role', ref: createdB.ref },
		})
	})

	it('excludes self, descendants and current parents while allowing a second path to an ancestor', () => {
		const created = stageCreateRole(createEmptyDraft(), {
			name: '底层组',
			rank: 10,
			parents: [{ kind: 'role', roleId: 2 }],
		})
		const roles = applyDraftToRoles(baselineRoles, created.draft)
		const [base, admin, moderator, vip, added] = roles
		const relations = projectRoleRelations(roles, moderator!)
		expect(relations.childRoles).toEqual([admin])
		expect(relations.addableParentKeys).toEqual(new Set([vip!.key]))
		expect(projectRoleRelations(roles, base!).addableParentKeys.size).toBe(0)
		expect(projectRoleRelations(roles, added!).addableParentKeys).toEqual(
			new Set([moderator!.key, vip!.key]),
		)
		expect(projectRoleRelations(roles, vip!).addableParentKeys).toContain(admin!.key)
		const remaining = applyDraftToRoles(baselineRoles, stageDeleteRole(created.draft, 2))
		expect(projectRoleRelations(remaining, remaining[2]!).childRoles).toEqual([])
		expect(projectRoleRelations(remaining, remaining[3]!).addableParentKeys).not.toContain(
			admin!.key,
		)
	})

	it('shows every parent edge but expands shared descendants only once in sidebar order', () => {
		const makeRole = (roleId: number, ...parentIds: number[]) => ({
			...baselineRoles[1]!,
			roleId,
			parentIds,
		})
		const roles = applyDraftToRoles(
			[makeRole(2), makeRole(4, 2), makeRole(3, 2), makeRole(5, 3, 4), makeRole(6, 5)],
			createEmptyDraft(),
		)
		const rows = buildRoleTreeRows(roles)
		expect(rows.map(({ role, depth }) => [role.roleId, depth])).toEqual([
			[2, 0],
			[4, 1],
			[5, 2],
			[6, 3],
			[3, 1],
			[5, 2],
		])
		expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length)

		// A modified-only filter can omit parents. Their visible children become roots.
		const filtered = buildRoleTreeRows(roles.slice(1))
		expect(filtered.filter((row) => row.depth === 0).map((row) => row.role.roleId)).toEqual([4, 3])
	})

	it('walks a deep sidebar chain without recursive calls', () => {
		const roles = applyDraftToRoles(
			Array.from({ length: 10_000 }, (_, index) => ({
				...baselineRoles[1]!,
				roleId: index + 2,
				parentIds: index === 0 ? [] : [index + 1],
			})),
			createEmptyDraft(),
		)
		const rows = buildRoleTreeRows(roles)
		expect(rows).toHaveLength(roles.length)
		expect(rows.at(-1)?.depth).toBe(roles.length - 1)
	})

	it('reorders ranked roles into clean descending multiples of 10 and stages only changed ranks', () => {
		const rolesWithCleanRanks: readonly PermissionRoleOverview[] = [
			baselineRoles[0]!,
			{ ...baselineRoles[1]!, rank: 30 },
			{ ...baselineRoles[2]!, rank: 20 },
			{ ...baselineRoles[3]!, rank: 10 },
		]
		// Swap role 3 (20) and role 4 (10); role 2 stays at 30
		const draft = reorderRankedRoles(createEmptyDraft(), rolesWithCleanRanks, [2, 4, 3])
		const changes = compileStagedChanges(draft, rolesWithCleanRanks)
		expect(changes).toEqual([
			{ kind: 'update-role', roleId: 3, rank: 10 },
			{ kind: 'update-role', roleId: 4, rank: 20 },
		])
	})

	it('strips dependent staged edits when deleting a role and blocks deleting base role', () => {
		let draft = createEmptyDraft()
		draft = stageUpdateRole(draft, baselineRoles[2]!, { name: '高级版主' })
		draft = stageAddGrant(draft, {
			owner: { kind: 'role', roleId: 3 },
			definition: reportDef,
			pattern: 'report.view',
			effect: 'allow',
		})
		draft = stageAddMembership(draft, {
			subjectKey: 'discord:77',
			role: { kind: 'role', roleId: 3 },
		})

		// Base role deletion is ignored
		expect(stageDeleteRole(draft, BASE_ROLE_ID).deletedRoleIds).toEqual([])

		// Deleting role 3 cleans up its staged edits & grants & memberships
		draft = stageDeleteRole(draft, 3)
		expect(draft.deletedRoleIds).toEqual([3])
		expect(draft.updatedRoles[3]).toBeUndefined()
		expect(draft.addedGrants).toHaveLength(0)
		expect(draft.addedMemberships).toHaveLength(0)
		expect(compileStagedChanges(draft, baselineRoles)).toEqual([{ kind: 'delete-role', roleId: 3 }])

		draft = undoDeleteRole(draft, 3)
		expect(countStagedChanges(draft)).toBe(0)
	})

	it('coalesces grant and membership edits and clears staged diff when reverted to baseline', () => {
		let draft = createEmptyDraft()
		// Update effect + selector on existing grant
		draft = stageUpdateGrant(draft, adminGrant, { effect: 'deny' })
		draft = stageUpdateGrant(draft, adminGrant, {
			selector: [{ definition: chatDef, key: 'guild', values: ['123'] }],
		})
		expect(countStagedChanges(draft)).toBe(1)
		expect(compileStagedChanges(draft, baselineRoles)).toEqual([
			{
				kind: 'update-grant',
				grantId: adminGrant.grantId,
				effect: 'deny',
				selector: [{ definition: chatDef, key: 'guild', values: ['123'] }],
			},
		])

		// Reverting back to baseline eliminates the staged update
		draft = stageUpdateGrant(draft, adminGrant, {
			effect: adminGrant.effect,
			selector: adminGrant.selector,
		})
		expect(countStagedChanges(draft)).toBe(0)

		// Revoking then re-adding same grant coalesces into update-grant (avoids duplicate-key error)
		draft = stageRevokeGrant(draft, adminGrant)
		draft = stageAddGrant(draft, {
			owner: adminGrant.owner,
			definition: adminGrant.definition,
			pattern: adminGrant.pattern,
			selector: adminGrant.selector,
			effect: 'deny',
		})
		expect(compileStagedChanges(draft, baselineRoles)).toEqual([
			{ kind: 'update-grant', grantId: adminGrant.grantId, effect: 'deny', expiresAt: null },
		])

		// Membership coalescing and undo
		const membership: PermissionMembership = adminPolicy.memberships[0]!
		draft = stageUpdateMembership(draft, membership, {
			selector: [{ definition: chatDef, key: 'channel', values: ['7'] }],
		})
		draft = stageRevokeMembership(draft, membership)
		expect(draft.updatedMemberships[membership.membershipId]).toBeUndefined()
		expect(draft.revokedMemberships[membership.membershipId]).toBeDefined()

		// Describing staged changes and undoing every item resets count to 0
		const roleNames = buildRoleNameMap(baselineRoles, draft)
		const diffs = describeStagedChanges(draft, roleNames)
		expect(diffs.length).toBe(countStagedChanges(draft))
		expect(diffs.some((d) => d.targetLabel === '管理员')).toBe(true)
		for (const item of diffs) {
			draft = item.undo(draft)
		}
		expect(countStagedChanges(draft)).toBe(0)
	})

	it('projects baseline policy and staged draft into live UI rows with status markers', () => {
		let draft = createEmptyDraft()
		draft = stageUpdateGrant(draft, adminGrant, { effect: 'deny' })
		draft = stageAddGrant(draft, {
			owner: { kind: 'role', roleId: 2 },
			definition: chatDef,
			pattern: 'chat.send',
			effect: 'allow',
		})
		const projected = applyDraftToOwnerPolicy({ kind: 'role', roleId: 2 }, adminPolicy, draft)
		expect(projected.directGrants).toHaveLength(2)
		expect(projected.directGrants[0]?.status).toBe('modified')
		expect(projected.directGrants[0]?.effect).toBe('deny')
		expect(projected.directGrants[1]?.status).toBe('added')
		expect(projected.inheritedGrants).toHaveLength(1)
	})
	it('keeps same local scope key on different owning plugins distinct in normalizeSelector and selectorsEqual', () => {
		const normalized = normalizeSelector([
			{ definition: chatDef, key: 'channel', values: ['1001'] },
			{ definition: botDef, key: 'channel', values: ['qq-main'] },
		])
		expect(normalized).toHaveLength(2)
		expect(normalized).toEqual([
			{ definition: botDef, key: 'channel', values: ['qq-main'] },
			{ definition: chatDef, key: 'channel', values: ['1001'] },
		])
		expect(
			selectorsEqual(
				[{ definition: chatDef, key: 'channel', values: ['1001'] }],
				[{ definition: botDef, key: 'channel', values: ['1001'] }],
			),
		).toBe(false)
	})

	it('keeps previous drafts intact and shares unchanged branches across edits', () => {
		let draft = createEmptyDraft()
		const createdA = stageCreateRole(draft, { name: '助手', rank: 20 })
		draft = createdA.draft
		const createdB = stageCreateRole(draft, {
			name: '见习版主',
			rank: 40,
			parents: [{ kind: 'new-role', ref: createdA.ref }],
		})
		draft = createdB.draft
		const createdC = stageCreateRole(draft, { name: '独立组', rank: 15 })
		draft = createdC.draft

		draft = stageAddGrant(draft, {
			owner: { kind: 'new-role', ref: createdA.ref },
			definition: reportDef,
			pattern: 'report.view',
			effect: 'allow',
		})
		draft = stageAddGrant(draft, {
			owner: { kind: 'role', roleId: 2 },
			definition: chatDef,
			pattern: 'chat.send',
			effect: 'allow',
		})
		draft = stageAddMembership(draft, {
			subjectKey: 'discord:88',
			role: { kind: 'new-role', ref: createdA.ref },
		})
		draft = stageSetRoleParents(
			draft,
			{ kind: 'role', roleId: 2 },
			[
				{ kind: 'role', roleId: 3 },
				{ kind: 'new-role', ref: createdA.ref },
			],
			baselineRoles,
		)
		draft = stageUpdateGrant(draft, adminGrant, { effect: 'deny' })

		// No-op update returns the exact same draft reference
		expect(stageUpdateRole(draft, baselineRoles[1]!, { name: baselineRoles[1]!.name })).toBe(draft)

		// Deleting new-role A cleans up cross-table references while preserving untouched branches
		const beforeDeleteNew = structuredClone(draft)
		const afterDeleteNew = stageDeleteNewRole(draft, createdA.ref, baselineRoles)
		expect(draft).toEqual(beforeDeleteNew)
		expect(afterDeleteNew.createdRoles[createdA.ref]).toBeUndefined()
		expect(afterDeleteNew.createdRoles[createdB.ref]?.parents).toEqual([])
		// Role 2's parents revert to baseline [role 3], so the phantom roleParents entry is pruned
		expect(afterDeleteNew.roleParents[2]).toBeUndefined()
		expect(afterDeleteNew.addedGrants).toHaveLength(1)
		expect(afterDeleteNew.addedGrants[0]?.owner).toEqual({ kind: 'role', roleId: 2 })
		expect(afterDeleteNew.addedMemberships).toHaveLength(0)
		// Structural sharing: untouched sibling role C and existing grant updates retain references
		expect(afterDeleteNew.createdRoles[createdC.ref]).toBe(draft.createdRoles[createdC.ref])
		expect(afterDeleteNew.updatedGrants).toBe(draft.updatedGrants)
		expect(afterDeleteNew.revokedGrants).toBe(draft.revokedGrants)
		expect(afterDeleteNew.updatedMemberships).toBe(draft.updatedMemberships)

		// Undoing a created role via describeStagedChanges also converges baseline roleParents to 0 changes
		let cleanDraft = createEmptyDraft()
		const tempRole = stageCreateRole(cleanDraft, { name: '临时组', rank: 5 })
		cleanDraft = stageSetRoleParents(
			tempRole.draft,
			{ kind: 'role', roleId: 2 },
			[
				{ kind: 'role', roleId: 3 },
				{ kind: 'new-role', ref: tempRole.ref },
			],
			baselineRoles,
		)
		expect(countStagedChanges(cleanDraft)).toBe(2)
		const createItem = describeStagedChanges(
			cleanDraft,
			buildRoleNameMap(baselineRoles, cleanDraft),
			'en',
			baselineRoles,
		).find((item) => item.id === `create-role:${tempRole.ref}`)
		expect(createItem).toBeDefined()
		cleanDraft = createItem!.undo(cleanDraft)
		expect(countStagedChanges(cleanDraft)).toBe(0)

		// Reordering mixed existing + new roles updates both in one draft and preserves unrelated maps
		const afterReorder = reorderRankedRoles(afterDeleteNew, baselineRoles, [
			{ kind: 'new-role', ref: createdB.ref },
			{ kind: 'role', roleId: 2 },
			{ kind: 'role', roleId: 3 },
		])
		expect(afterDeleteNew.createdRoles[createdB.ref]?.rank).toBe(40)
		expect(afterReorder.createdRoles[createdB.ref]?.rank).toBe(30)
		expect(afterReorder.updatedRoles[2]?.rank).toBe(20)
		expect(afterReorder.updatedRoles[3]?.rank).toBe(10)
		expect(afterReorder.createdRoles[createdC.ref]).toBe(afterDeleteNew.createdRoles[createdC.ref])
		expect(afterReorder.updatedGrants).toBe(afterDeleteNew.updatedGrants)
		expect(afterReorder.addedGrants).toBe(afterDeleteNew.addedGrants)
	})

	it('formats staged change diff summaries using locale-appropriate punctuation', () => {
		let draft = createEmptyDraft()
		draft = stageUpdateRole(draft, baselineRoles[1]!, { name: 'Super Admin', rank: 120 })
		draft = stageUpdateGrant(draft, adminGrant, { effect: 'deny', expiresAt: 1_900_000_000_000 })
		const roleNames = buildRoleNameMap(baselineRoles, draft)

		const enDiffs = describeStagedChanges(draft, roleNames, 'en')
		const enRoleDiff = enDiffs.find((item) => item.id === 'update-role:2')
		const enGrantDiff = enDiffs.find((item) => item.id === `update-grant:${adminGrant.grantId}`)
		expect(enRoleDiff?.summary).toContain(', ')
		expect(enRoleDiff?.summary).not.toContain('、')
		expect(enGrantDiff?.summary).toBe('report.export (Change to deny, Update expiration)')

		const zhDiffs = describeStagedChanges(draft, roleNames, 'zh-CN')
		const zhRoleDiff = zhDiffs.find((item) => item.id === 'update-role:2')
		const zhGrantDiff = zhDiffs.find((item) => item.id === `update-grant:${adminGrant.grantId}`)
		expect(zhRoleDiff?.summary).toContain('、')
		expect(zhGrantDiff?.summary).toBe('report.export（改为拒绝、更新有效期）')
	})
})

describe('Workbench Master-Detail UI SSR', () => {
	it('renders the read-only Master-Detail Workbench UI with pinned @everyone above ranked roles, split sidebar tabs, revisions, and no write actions', () => {
		mockWritable = false
		hasCandidates = false
		const markup = renderToStaticMarkup(<PermissionsManager />)
		for (const text of [
			'权限',
			'v12',
			'生效中',
			'当前会话只读',
			'编辑器',
			'多组矩阵',
			'模拟测试',
			'范围与维护',
			'角色 (4)',
			'主体',
			'@everyone',
			'默认基线',
			'职级角色 (2)',
			'功能角色 (1)',
			'管理员',
			'版主',
			'R100',
			'R50',
			'report.export',
			'来自 版主',
		]) {
			expect(markup).toContain(text)
		}
		// @everyone must be pinned BEFORE 职级角色 at the top of the sidebar
		expect(markup.indexOf('@everyone')).toBeLessThan(markup.indexOf('职级角色 (2)'))
		expect(markup).not.toContain('加入列表')
		expect(markup).not.toContain('删除角色')
		expect(markup).not.toContain('保存变更')
	})

	it('renders writable controls including quick-add bar, bulk plugin tree picker, offline preset, pin context, and inheritance tools', () => {
		mockWritable = true
		hasCandidates = false
		try {
			const markup = renderToStaticMarkup(<PermissionsManager />)
			for (const text of [
				'加入列表',
				'按插件批量选',
				'离线预置',
				'锁定情境',
				'复制权限',
				'删除角色',
				'权限规则',
				'成员绑定',
				'按插件分组',
				'覆写允许',
				'覆写拒绝',
			]) {
				expect(markup).toContain(text)
			}
			expect(markup).not.toContain('当前会话只读')
		} finally {
			mockWritable = false
		}
	})

	it.each(['roles', 'subjects'] as const)(
		'skips tree traversal when opening the %s tab',
		(initialTab) => {
			const draft = createEmptyDraft()
			const roles = applyDraftToRoles(baselineRoles, draft)
			const parents = roles[1]!.parents
			const readParents = vi.fn(() => parents)
			Object.defineProperty(roles[1]!, 'parents', { get: readParents })
			renderToStaticMarkup(
				<MantineProvider>
					<EntitySidebar
						roles={roles}
						baselineRoles={baselineRoles}
						roleNameMap={buildRoleNameMap(baselineRoles, draft)}
						draft={draft}
						selection={undefined}
						writable={false}
						refresh={0}
						initialTab={initialTab}
						onSelect={() => {}}
						onDraftChange={() => {}}
						onSubjectPick={() => {}}
					/>
				</MantineProvider>,
			)
			expect(readParents).not.toHaveBeenCalled()
		},
	)

	it('renders EntitySidebar subjects tab with role filter, recent entities, modified-only pill, and live candidate combobox', () => {
		mockWritable = false
		hasCandidates = true
		try {
			let draft = createEmptyDraft()
			draft = stageUpdateRole(draft, baselineRoles[1]!, { name: '超管' })
			const roles = applyDraftToRoles(baselineRoles, draft)
			const roleNames = buildRoleNameMap(baselineRoles, draft)
			const markup = renderToStaticMarkup(
				<MantineProvider>
					<EntitySidebar
						roles={roles}
						baselineRoles={baselineRoles}
						roleNameMap={roleNames}
						draft={draft}
						pendingCount={1}
						recentEntities={[
							{ kind: 'role', roleId: 2 },
							{ kind: 'subject', subjectKey: 'discord:42' },
						]}
						selection={{ kind: 'subject', subjectKey: 'discord:42' }}
						writable={false}
						refresh={0}
						initialTab="subjects"
						onSelect={() => {}}
						onDraftChange={() => {}}
						onSubjectPick={() => {}}
					/>
				</MantineProvider>,
			)
			for (const text of [
				'角色 (4)',
				'主体',
				'最近',
				'仅看已改 (1)',
				'按角色筛选',
				'discord:42',
				'aria-haspopup="listbox"',
			]) {
				expect(markup).toContain(text)
			}
		} finally {
			hasCandidates = false
		}
	})

	it('renders typed dimensions with labels and preserves bigint IDs without truncation', () => {
		const value = [
			{ definition: chatDef, key: 'guild', values: ['91023456789012345678901234'] },
			{ definition: chatDef, key: 'channel', values: ['7'] },
		]
		const markup = renderToStaticMarkup(
			<MantineProvider>
				<ScopeInput
					value={value}
					scopes={scopes}
					recommendedScopes={[guildScopeId]}
					onChange={() => {}}
				/>
			</MantineProvider>,
		)
		for (const text of [
			'服务器 (guild)',
			'频道 (channel)',
			'bigintId',
			'integerId',
			'91023456789012345678901234',
		]) {
			expect(markup).toContain(text)
		}
		expect(scopeResources(value)).toEqual([
			{ definition: chatDef, key: 'guild', value: '91023456789012345678901234' },
			{ definition: chatDef, key: 'channel', value: '7' },
		])
	})

	it('groups ScopeInput options by owning plugin (root first) when >6 scopes, disambiguates duplicate local keys, and shows recentContexts presets + lazy ContextChipsEditor', () => {
		const rootRegionScopeId = formatPermissionScopeId({ key: 'region' })
		const chatThreadScopeId = formatPermissionScopeId({ definition: chatDef, key: 'thread' })
		const botChannelScopeId = formatPermissionScopeId({ definition: botDef, key: 'channel' })
		const reportProjectScopeId = formatPermissionScopeId({ definition: reportDef, key: 'project' })
		const reportEnvScopeId = formatPermissionScopeId({ definition: reportDef, key: 'env' })

		const manyScopes: readonly PermissionScope[] = [
			{
				scopeId: guildScopeId,
				definition: chatDef,
				key: 'guild',
				codec: 'bigintId',
				label: '服务器',
			},
			{
				scopeId: channelScopeId,
				definition: chatDef,
				key: 'channel',
				codec: 'integerId',
				label: '频道',
			},
			{
				scopeId: chatThreadScopeId,
				definition: chatDef,
				key: 'thread',
				codec: 'integerId',
				label: '子区',
			},
			{
				scopeId: botChannelScopeId,
				definition: botDef,
				key: 'channel',
				codec: 'stringId',
				label: '频道',
			},
			{
				scopeId: reportProjectScopeId,
				definition: reportDef,
				key: 'project',
				codec: 'stringId',
				label: '项目',
			},
			{
				scopeId: reportEnvScopeId,
				definition: reportDef,
				key: 'env',
				codec: 'stringId',
				label: '环境',
			},
			{ scopeId: rootRegionScopeId, key: 'region', codec: 'stringId', label: '区域' },
		]

		// Two plugins sharing identical key ('channel') AND label ('频道') disambiguate cleanly by plugin
		const sMap = scopeLabelMap(manyScopes)
		expect(scopeDisplayLabel(channelScopeId, sMap)).toBe('频道 (Chat)')
		expect(scopeDisplayLabel(botChannelScopeId, sMap)).toBe('频道 (Bot)')
		expect(scopeDisplayLabel(guildScopeId, sMap)).toBe('服务器')

		const grouped = groupAvailableScopes(manyScopes, new Set([guildScopeId]))
		expect(grouped.map((g) => g.group)).toEqual([
			'★ 推荐作用域',
			'全局根作用域',
			'Bot',
			'Chat',
			'Reports',
		])
		expect(grouped[0]!.items.map((i) => i.value)).toEqual([guildScopeId])
		expect(grouped.find((g) => g.group === 'Bot')!.items.map((i) => i.value)).toEqual([
			botChannelScopeId,
		])
		expect(grouped.find((g) => g.group === 'Chat')!.items.map((i) => i.value)).toEqual([
			channelScopeId,
			chatThreadScopeId,
		])

		const recentContexts = [
			{
				label: '服务器=99 · 频道 (Chat)=7',
				selector: [
					{ definition: chatDef, key: 'guild', values: ['99'] },
					{ definition: chatDef, key: 'channel', values: ['7'] },
				],
			},
		]

		// Closed ContextChipsEditor is lazy-mounted (no Popover dropdown), disambiguates same-key scopes, and caps visible chips
		const closedMarkup = renderToStaticMarkup(
			<MantineProvider>
				<ContextChipsEditor
					value={[
						{ definition: chatDef, key: 'channel', values: ['1001'] },
						{ definition: botDef, key: 'channel', values: ['qq-main'] },
						{ definition: reportDef, key: 'project', values: ['alpha'] },
					]}
					scopes={manyScopes}
					maxVisibleChips={2}
					recentContexts={recentContexts}
					onChange={() => {}}
				/>
			</MantineProvider>,
		)
		expect(closedMarkup).toContain('频道 (Chat)=1001')
		expect(closedMarkup).toContain('频道 (Bot)=qq-main')
		expect(closedMarkup).toContain('+1 维度')
		expect(closedMarkup).not.toContain('编辑情境作用域')

		// Opened ContextChipsEditor renders recentContexts presets and grouped Select (>6 scopes)
		const openedMarkup = renderToStaticMarkup(
			<MantineProvider>
				<ContextChipsEditor
					value={[]}
					scopes={manyScopes}
					recommendedScopes={[guildScopeId]}
					recentContexts={recentContexts}
					defaultOpened
					withinPortal={false}
					onChange={() => {}}
				/>
			</MantineProvider>,
		)
		for (const text of ['编辑情境作用域', '最近情境:', '服务器=99 · 频道 (Chat)=7', '添加作用域']) {
			expect(openedMarkup).toContain(text)
		}

		// ExpiryBadgePicker is also lazy-mounted when closed
		const closedExpiry = renderToStaticMarkup(
			<MantineProvider>
				<ExpiryBadgePicker expiresAt={null} writable onChange={() => {}} />
			</MantineProvider>,
		)
		expect(closedExpiry).toContain('永久')
		expect(closedExpiry).not.toContain('设置有效期')
	})

	it('renders high-scale GrantTable with client pagination (>50 rows), plugin grouping, smart inherited collapse, lazy popovers, and truncated fallback', () => {
		const draft = createEmptyDraft()
		const roles = applyDraftToRoles(baselineRoles, draft)
		const roleNames = buildRoleNameMap(baselineRoles, draft)
		const manyDirect = Array.from({ length: 65 }, (_, i) => ({
			rowKey: `existing:${1000 + i}`,
			grantId: 1000 + i,
			localId: null,
			owner: { kind: 'role' as const, roleId: 2 },
			definition: i % 2 === 0 ? reportDef : chatDef,
			pattern: `action.item_${String(i).padStart(2, '0')}`,
			selector: i === 0 ? [{ definition: chatDef, key: 'guild', values: ['77'] }] : [],
			effect: 'allow' as const,
			expiresAt: null,
			status: (i === 0 ? 'modified' : 'clean') as 'modified' | 'clean',
		}))
		const markup = renderToStaticMarkup(
			<MantineProvider>
				<GrantTable
					owner={{ kind: 'role', roleId: 2 }}
					directGrants={manyDirect}
					inheritedGrants={[{ grant: modGrant, fromRoleId: 3, viaRoleId: 3 }]}
					actions={actions}
					scopes={scopes}
					roles={roles}
					roleNameMap={roleNames}
					draft={draft}
					writable
					truncated
					defaultGroupByPlugin
					onDraftChange={() => {}}
					onJumpToRole={() => {}}
				/>
			</MantineProvider>,
		)
		for (const text of [
			'服务端精确检索',
			'按插件分组',
			'仅看暂存',
			'第 1 / 2 页 · 共 65 条',
			'显示全部',
			'Chat (32)',
			'Reports (18)',
			'action.item_01',
			'action.item_63',
			'action.item_00',
			'action.item_34',
			'显示继承权限 (1)',
		]) {
			expect(markup).toContain(text)
		}
		// Page 2 rows (remaining Reports items) are not in DOM
		expect(markup).not.toContain('action.item_36')
		// Inherited rows default hidden when total > 40
		expect(markup).not.toContain('来自 版主')
		// Lazy popovers: no popover dropdown mounted for 50 closed rows
		expect(markup).not.toContain('编辑情境作用域')
		expect(markup).not.toContain('设置有效期')
	})

	it('generates inline wildcard options and renders 2-pane Catalog Tree Picker in QuickAddBar', () => {
		const buckets = buildPluginCatalogBuckets(actions)
		const { groups, entryMap } = buildQuickAddOptions(buckets)
		const reportGroup = groups.find((g) => g.group === 'Reports')!
		expect(reportGroup.items.map((i) => i.label)).toEqual([
			'* — 通配全部 2 个动作',
			'report.* — 通配 2 个动作',
			'导出 — 导出报表明细',
			'report.view — 查看报表总览',
		])
		expect(entryMap.get(`${formatPluginDefinitionReference(reportDef)}|report.*`)?.pattern).toBe(
			'report.*',
		)

		const markup = renderToStaticMarkup(
			<MantineProvider>
				<QuickAddBar
					owner={{ kind: 'role', roleId: 2 }}
					actions={actions}
					scopes={scopes}
					draft={createEmptyDraft()}
					defaultTreeOpen
					withinPortal={false}
					onDraftChange={() => {}}
				/>
			</MantineProvider>,
		)
		for (const text of [
			'按插件批量选',
			'离线预置',
			'按插件批量选择权限动作',
			'全选此插件',
			'全选 chat.*',
			'通配 chat.*',
			'确认加入已选 (0)',
		]) {
			expect(markup).toContain(text)
		}
	})

	it('collapses >4 child roles in EntityEditor into a compact popover trigger', () => {
		const manyChildRoles: readonly PermissionRoleOverview[] = [
			...baselineRoles,
			...Array.from({ length: 5 }, (_, i) => ({
				roleId: 10 + i,
				name: `子角色${i + 1}`,
				rank: 60 + i,
				description: null,
				parentIds: [3],
				isBase: false,
				grantCount: 0,
				memberCount: 0,
			})),
		]
		const draft = createEmptyDraft()
		const roles = applyDraftToRoles(manyChildRoles, draft)
		const roleNames = buildRoleNameMap(manyChildRoles, draft)
		const markup = renderToStaticMarkup(
			<MantineProvider>
				<EntityEditor
					selection={{ kind: 'role', roleId: 3 }}
					roles={roles}
					baselineRoles={manyChildRoles}
					roleNameMap={roleNames}
					actions={actions}
					scopes={scopes}
					draft={draft}
					writable
					refresh={0}
					policyRevision={12}
					subjectLabels={{}}
					onDraftChange={() => {}}
					onSelect={() => {}}
					onRefresh={() => {}}
					onOpenExplain={() => {}}
				/>
			</MantineProvider>,
		)
		// Role 3 has 6 child roles (role 2 + 5 synthetic children) -> collapsed into single badge
		expect(markup).toContain('被 6 个角色继承 ▾')
		expect(markup).not.toContain('子角色1')
	})

	it('renders MatrixView with collapsible plugin groups (auto-collapsed >4), presets, sticky styles, and configured/diff filters', () => {
		const draft = createEmptyDraft()
		const roles = applyDraftToRoles(baselineRoles, draft)
		const roleNames = buildRoleNameMap(baselineRoles, draft)

		// Default view with 2 plugins (<= 4): expanded with presets & filters
		const markup = renderToStaticMarkup(
			<MantineProvider>
				<MatrixView
					roles={roles}
					roleNameMap={roleNames}
					actions={actions}
					scopes={scopes}
					draft={draft}
					writable
					refresh={0}
					onDraftChange={() => {}}
				/>
			</MantineProvider>,
		)
		for (const text of [
			'目标情境',
			'职级前 6',
			'功能组',
			'含基础组',
			'全部',
			'已配置',
			'仅看差异',
			'全部折叠',
			'position:sticky',
			'管理员',
			'版主',
			'report.export',
			'导出报表明细',
			'chat.send',
			'继承允许',
		]) {
			expect(markup).toContain(text)
		}

		// Configured filter hides unset actions (report.view is unset on both admin & mod; report.export is scoped so global target is unset; chat.send is global allow)
		const configuredMarkup = renderToStaticMarkup(
			<MantineProvider>
				<MatrixView
					roles={roles}
					roleNameMap={roleNames}
					actions={actions}
					scopes={scopes}
					draft={draft}
					writable
					refresh={0}
					initialViewFilter="configured"
					onDraftChange={() => {}}
				/>
			</MantineProvider>,
		)
		expect(configuredMarkup).toContain('chat.send')
		expect(configuredMarkup).not.toContain('report.view')

		// Diff filter shows only actions where selected roles have differing effective states
		const diffDraft = stageAddGrant(draft, {
			owner: { kind: 'role', roleId: 2 },
			definition: reportDef,
			pattern: 'report.view',
			effect: 'allow',
		})
		const diffMarkup = renderToStaticMarkup(
			<MantineProvider>
				<MatrixView
					roles={applyDraftToRoles(baselineRoles, diffDraft)}
					roleNameMap={buildRoleNameMap(baselineRoles, diffDraft)}
					actions={actions}
					scopes={scopes}
					draft={diffDraft}
					writable
					refresh={0}
					initialViewFilter="diff"
					onDraftChange={() => {}}
				/>
			</MantineProvider>,
		)
		expect(diffMarkup).toContain('report.view')
		expect(diffMarkup).not.toContain('report.export')

		// Auto-collapse when >4 plugins: first 3 expanded, 4th & 5th collapsed
		const fivePluginActions: readonly PermissionCatalogAction[] = [1, 2, 3, 4, 5].map((n) => ({
			definition: parsePluginDefinitionReference(`package:@acme/p${n}::Plugin${n}`),
			action: `p${n}.run`,
			defaultEffect: 'deny',
			description: `运行插件 ${n}`,
		}))
		const largeMatrixMarkup = renderToStaticMarkup(
			<MantineProvider>
				<MatrixView
					roles={roles}
					roleNameMap={roleNames}
					actions={fivePluginActions}
					scopes={scopes}
					draft={draft}
					writable
					refresh={0}
					onDraftChange={() => {}}
				/>
			</MantineProvider>,
		)
		expect(largeMatrixMarkup).toContain('Plugin1 (1)')
		expect(largeMatrixMarkup).toContain('Plugin5 (1)')
		expect(largeMatrixMarkup).toContain('p1.run')
		expect(largeMatrixMarkup).toContain('p3.run')
		expect(largeMatrixMarkup).not.toContain('p4.run')
		expect(largeMatrixMarkup).not.toContain('p5.run')
		expect(largeMatrixMarkup).toContain('全部展开')
	})

	it('renders ExplainDrawer with subject pre-fill, action selector, and scope input', () => {
		const roleNames = buildRoleNameMap(baselineRoles, createEmptyDraft())
		const markup = renderToStaticMarkup(
			<MantineProvider>
				<ExplainDrawer
					opened
					withinPortal={false}
					onClose={() => {}}
					initialSubjectKey="discord:42"
					actions={actions}
					scopes={scopes}
					roleNameMap={roleNames}
					refresh={0}
					onJumpToOwner={() => {}}
				/>
			</MantineProvider>,
		)
		for (const text of [
			'模拟测试',
			'主体键',
			'discord:42',
			'目标动作',
			'运行裁决',
			'添加维度',
			'服务器',
			'频道',
		]) {
			expect(markup).toContain(text)
		}
	})

	it('sorts similar plugin names and permission patterns adjacently and pins the GrantTable filter bar & table header', () => {
		expect(
			['room.10', 'chat.send', '*', 'chat.*', 'chat.delete', 'room.2'].sort(
				comparePermissionPattern,
			),
		).toEqual(['*', 'chat.*', 'chat.delete', 'chat.send', 'room.2', 'room.10'])

		expect(['Plugin10', 'plugin2', 'Plugin1'].sort(compareNatural)).toEqual([
			'Plugin1',
			'plugin2',
			'Plugin10',
		])

		const draft = createEmptyDraft()
		const roles = applyDraftToRoles(baselineRoles, draft)
		const roleNames = buildRoleNameMap(baselineRoles, draft)
		const unsortedDirectGrants: PermissionGrant[] = [
			{
				grantId: 1,
				owner: { kind: 'role', roleId: 2 },
				definition: reportDef,
				pattern: 'report.view',
				selector: [],
				effect: 'allow',
				expiresAt: null,
			},
			{
				grantId: 2,
				owner: { kind: 'role', roleId: 2 },
				definition: chatDef,
				pattern: 'chat.send',
				selector: [],
				effect: 'allow',
				expiresAt: null,
			},
			{
				grantId: 3,
				owner: { kind: 'role', roleId: 2 },
				definition: botDef,
				pattern: '*',
				selector: [],
				effect: 'allow',
				expiresAt: null,
			},
			{
				grantId: 4,
				owner: { kind: 'role', roleId: 2 },
				definition: chatDef,
				pattern: 'chat.*',
				selector: [],
				effect: 'allow',
				expiresAt: null,
			},
			{
				grantId: 5,
				owner: { kind: 'role', roleId: 2 },
				definition: chatDef,
				pattern: 'chat.delete',
				selector: [],
				effect: 'deny',
				expiresAt: null,
			},
		]

		const projected = applyDraftToOwnerPolicy(
			{ kind: 'role', roleId: 2 },
			{
				policyRevision: 1,
				owner: { kind: 'role', roleId: 2 },
				directGrants: unsortedDirectGrants,
				inheritedGrants: [],
				memberships: [],
				childRoleIds: [],
				truncated: false,
			},
			draft,
		)

		const markup = renderToStaticMarkup(
			<MantineProvider>
				<GrantTable
					owner={{ kind: 'role', roleId: 2 }}
					directGrants={projected.directGrants}
					inheritedGrants={[]}
					actions={actions}
					scopes={scopes}
					roles={roles}
					roleNameMap={roleNames}
					draft={draft}
					writable
					refresh={0}
					onDraftChange={() => {}}
					onJumpToRole={() => {}}
				/>
			</MantineProvider>,
		)

		// Filter bar sits outside and before the dedicated table scroll container, and thead is sticky
		const filterIdx = markup.indexOf('data-testid="grant-filter-bar"')
		const scrollIdx = markup.indexOf('data-testid="grant-table-scroll"')
		expect(filterIdx).toBeGreaterThan(-1)
		expect(scrollIdx).toBeGreaterThan(filterIdx)
		expect(markup).toContain('position:sticky;top:0')

		// Plugin and pattern order: Bot (*) -> Chat (chat.* -> chat.delete -> chat.send) -> Reports (report.view)
		const tbodyStart = markup.indexOf('<tbody')
		const tbody = markup.slice(tbodyStart)
		const idxBot = tbody.indexOf('Bot')
		const idxChatWild = tbody.indexOf('chat.*')
		const idxChatDelete = tbody.indexOf('chat.delete')
		const idxChatSend = tbody.indexOf('chat.send')
		const idxReportView = tbody.indexOf('report.view')
		expect(idxBot).toBeGreaterThan(-1)
		expect(idxChatWild).toBeGreaterThan(idxBot)
		expect(idxChatDelete).toBeGreaterThan(idxChatWild)
		expect(idxChatSend).toBeGreaterThan(idxChatDelete)
		expect(idxReportView).toBeGreaterThan(idxChatSend)
	})

	it('places direct overrides immediately above their inherited rules and marks superseded inherited rows red/overridden', () => {
		// Role 2 (管理员 R100) inherits from Role 3 (版主 R50)
		const draft = stageAddGrant(createEmptyDraft(), {
			owner: { kind: 'role', roleId: 2 },
			definition: botDef,
			pattern: 'bot.manage-instances',
			selector: [],
			effect: 'deny',
			expiresAt: null,
		})
		const roles = applyDraftToRoles(baselineRoles, draft)
		const roleNames = buildRoleNameMap(baselineRoles, draft)
		const projected = applyDraftToOwnerPolicy(
			{ kind: 'role', roleId: 2 },
			{
				policyRevision: 1,
				owner: { kind: 'role', roleId: 2 },
				directGrants: [
					{
						grantId: 10,
						owner: { kind: 'role', roleId: 2 },
						definition: reportDef,
						pattern: 'report.view',
						selector: [],
						effect: 'allow',
						expiresAt: null,
					},
				],
				inheritedGrants: [
					{
						fromRoleId: 3,
						viaRoleId: 3,
						grant: {
							grantId: 20,
							owner: { kind: 'role', roleId: 3 },
							definition: botDef,
							pattern: 'bot.manage-instances',
							selector: [],
							effect: 'allow',
							expiresAt: null,
						},
					},
					{
						fromRoleId: 3,
						viaRoleId: 3,
						grant: {
							grantId: 21,
							owner: { kind: 'role', roleId: 3 },
							definition: chatDef,
							pattern: 'chat.send',
							selector: [],
							effect: 'allow',
							expiresAt: null,
						},
					},
				],
				memberships: [],
				childRoleIds: [],
				truncated: false,
			},
			draft,
		)

		const markup = renderToStaticMarkup(
			<MantineProvider>
				<GrantTable
					owner={{ kind: 'role', roleId: 2 }}
					directGrants={projected.directGrants}
					inheritedGrants={projected.inheritedGrants}
					actions={actions}
					scopes={scopes}
					roles={roles}
					roleNameMap={roleNames}
					draft={draft}
					writable
					refresh={0}
					onDraftChange={() => {}}
					onJumpToRole={() => {}}
				/>
			</MantineProvider>,
		)

		const tbody = markup.slice(markup.indexOf('<tbody'))
		const rows = tbody.split('<tr ').slice(1)
		expect(rows).toHaveLength(4)

		// Row 0: Direct deny override for bot.manage-instances
		expect(rows[0]).toContain('bot.manage-instances')
		expect(rows[0]).toContain('新增')
		expect(rows[0]).toContain('覆写继承')
		expect(rows[0]).toContain('拒绝')

		// Row 1: Immediately adjacent inherited allow for bot.manage-instances, marked red/overridden
		expect(rows[1]).toContain('data-overridden="true"')
		expect(rows[1]).toContain('bot.manage-instances')
		expect(rows[1]).toContain('已被覆写')
		expect(rows[1]).toContain('已被当前规则覆写')
		expect(rows[1]).toContain('line-through')
		expect(rows[1]).not.toContain('覆写拒绝')

		// Row 2: Unrelated inherited chat.send stays active with override buttons
		expect(rows[2]).not.toContain('data-overridden="true"')
		expect(rows[2]).toContain('chat.send')
		expect(rows[2]).toContain('覆写允许')
		expect(rows[2]).toContain('覆写拒绝')

		// Row 3: Direct report.view appears after Chat in natural plugin order
		expect(rows[3]).toContain('report.view')

		// Precedence check: when parent role (管理员 R100) outranks current role (版主 R50),
		// a direct allow on 版主 does NOT mark 管理员's inherited deny as overridden.
		const lowerRoleDraft = stageAddGrant(createEmptyDraft(), {
			owner: { kind: 'role', roleId: 3 },
			definition: botDef,
			pattern: 'bot.manage-instances',
			selector: [],
			effect: 'allow',
			expiresAt: null,
		})
		const lowerProjected = applyDraftToOwnerPolicy(
			{ kind: 'role', roleId: 3 },
			{
				policyRevision: 1,
				owner: { kind: 'role', roleId: 3 },
				directGrants: [],
				inheritedGrants: [
					{
						fromRoleId: 2,
						viaRoleId: 2,
						grant: {
							grantId: 30,
							owner: { kind: 'role', roleId: 2 },
							definition: botDef,
							pattern: 'bot.manage-instances',
							selector: [],
							effect: 'deny',
							expiresAt: null,
						},
					},
				],
				memberships: [],
				childRoleIds: [],
				truncated: false,
			},
			lowerRoleDraft,
		)
		const lowerMarkup = renderToStaticMarkup(
			<MantineProvider>
				<GrantTable
					owner={{ kind: 'role', roleId: 3 }}
					directGrants={lowerProjected.directGrants}
					inheritedGrants={lowerProjected.inheritedGrants}
					actions={actions}
					scopes={scopes}
					roles={applyDraftToRoles(baselineRoles, lowerRoleDraft)}
					roleNameMap={buildRoleNameMap(baselineRoles, lowerRoleDraft)}
					draft={lowerRoleDraft}
					writable
					refresh={0}
					onDraftChange={() => {}}
					onJumpToRole={() => {}}
				/>
			</MantineProvider>,
		)
		expect(lowerMarkup).not.toContain('data-overridden="true"')
		expect(lowerMarkup).not.toContain('已被覆写')
	})
})
