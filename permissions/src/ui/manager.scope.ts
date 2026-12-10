import { resolveLocale } from '#i18n'
import { formatPluginDefinitionReference } from '@pluxel/core'
import { formatPermissionScopeId } from '@pluxel/services/permissions'
import { createWorkbenchRenderer, type WorkbenchQueryFamilyResource } from '@pluxel/workbench/react'
import type {
	PermissionCatalogAction,
	PermissionOwner,
	PermissionOwnerPolicy,
	PermissionWorkspaceOverview,
} from '../contracts.ts'
import { PermissionsWorkbench, type PermissionsWorkbenchApi } from '../workbench.ts'

type Input<M extends keyof PermissionsWorkbenchApi> = Parameters<PermissionsWorkbenchApi[M]>[0]
type Refresh = { readonly refresh: number }

export const managerScope = createWorkbenchRenderer(PermissionsWorkbench.manager)

export function usePermissionLocale() {
	return resolveLocale(managerScope.useWorkbench().host.locale)
}

export const accessQuery = managerScope.query(({ api }) => ({
	queryKey: ['permissions', 'access'],
	queryFn: () => api.accessDto(),
	staleTime: 5_000,
}))

export const workspaceOverviewQuery: WorkbenchQueryFamilyResource<
	typeof PermissionsWorkbench.manager,
	Refresh & { readonly locale?: string },
	PermissionWorkspaceOverview
> = managerScope.queryFamily(
	({ api }, { refresh, locale }: Refresh & { readonly locale?: string }) => ({
		queryKey: ['permissions', 'workspace-overview', refresh, locale ?? null],
		queryFn: () => api.workspaceOverviewDto(locale ? { locale } : {}),
	}),
)

export interface ActionCatalogSnapshot {
	readonly catalogRevision: number
	readonly items: readonly PermissionCatalogAction[]
}

function releaseCapnweb(value: unknown): void {
	if (typeof value === 'object' && value !== null && Symbol.dispose in value) {
		;(value as Disposable)[Symbol.dispose]()
	}
}

export const allActionsQuery: WorkbenchQueryFamilyResource<
	typeof PermissionsWorkbench.manager,
	Refresh & { readonly locale?: string },
	ActionCatalogSnapshot
> = managerScope.queryFamily(
	({ api }, { refresh, locale }: Refresh & { readonly locale?: string }) => ({
		queryKey: ['permissions', 'all-actions', refresh, locale ?? null],
		queryFn: async () => {
			const items: PermissionCatalogAction[] = []
			let cursor: string | null = null
			let catalogRevision = 0
			do {
				const page: Awaited<ReturnType<PermissionsWorkbenchApi['listActionsDto']>> =
					await api.listActionsDto({
						...(locale ? { locale } : {}),
						...(cursor ? { cursor } : {}),
						limit: 500,
					})
				try {
					catalogRevision = page.catalogRevision
					items.push(...page.items)
					cursor = page.nextCursor
				} finally {
					releaseCapnweb(page)
				}
			} while (cursor)
			return { catalogRevision, items }
		},
	}),
)

export const ownerPolicyQuery: WorkbenchQueryFamilyResource<
	typeof PermissionsWorkbench.manager,
	Refresh & { readonly owner: PermissionOwner },
	PermissionOwnerPolicy
> = managerScope.queryFamily(
	({ api }, { refresh, owner }: Refresh & { readonly owner: PermissionOwner }) => ({
		queryKey: [
			'permissions',
			'owner-policy',
			refresh,
			owner.kind,
			owner.kind === 'role' ? owner.roleId : owner.subjectKey,
		],
		queryFn: () => api.ownerPolicyDto({ owner }),
	}),
)

export const multiRolePoliciesQuery: WorkbenchQueryFamilyResource<
	typeof PermissionsWorkbench.manager,
	Refresh & { readonly roleIds: readonly number[] },
	readonly PermissionOwnerPolicy[]
> = managerScope.queryFamily(
	({ api }, { refresh, roleIds }: Refresh & { readonly roleIds: readonly number[] }) => {
		const sorted = [...new Set(roleIds)].sort((a, b) => a - b)
		return {
			queryKey: ['permissions', 'multi-role-policies', refresh, sorted],
			queryFn: async () => {
				const results: PermissionOwnerPolicy[] = []
				const fetched = await Promise.all(
					sorted.map((roleId) => api.ownerPolicyDto({ owner: { kind: 'role', roleId } })),
				)
				for (const policy of fetched) {
					try {
						const item: PermissionOwnerPolicy = {
							policyRevision: policy.policyRevision,
							owner: policy.owner,
							...(policy.role !== undefined ? { role: policy.role } : {}),
							...(policy.isSuperSubject !== undefined
								? { isSuperSubject: policy.isSuperSubject }
								: {}),
							directGrants: policy.directGrants,
							inheritedGrants: policy.inheritedGrants,
							memberships: policy.memberships,
							childRoleIds: policy.childRoleIds,
							truncated: policy.truncated,
						}
						results.push(item)
					} finally {
						releaseCapnweb(policy)
					}
				}
				return results
			},
		}
	},
)

export const policySubjectsQuery: WorkbenchQueryFamilyResource<
	typeof PermissionsWorkbench.manager,
	NonNullable<Input<'listPolicySubjectsDto'>> & Refresh,
	Awaited<ReturnType<PermissionsWorkbenchApi['listPolicySubjectsDto']>>
> = managerScope.queryFamily(
	({ api }, { refresh, ...input }: NonNullable<Input<'listPolicySubjectsDto'>> & Refresh) => ({
		queryKey: [
			'permissions',
			'policy-subjects',
			refresh,
			input.query ?? null,
			input.roleId ?? null,
			input.cursor ?? null,
		],
		queryFn: () => api.listPolicySubjectsDto(input),
	}),
)

export const candidatesQuery = managerScope.queryFamily(
	(
		{ api },
		{ enabled, ...input }: Input<'searchCandidatesDto'> & { readonly enabled?: boolean },
	) => ({
		enabled,
		queryKey: [
			'permissions',
			'candidates',
			input.kind,
			input.kind === 'scope' ? input.scopeId : null,
			input.query,
			input.limit,
			input.locale ?? null,
			input.action
				? [formatPluginDefinitionReference(input.action.definition), input.action.action]
				: null,
			input.scopes?.map(({ definition, key, value }) => [
				formatPermissionScopeId(definition, key),
				value,
			]) ?? [],
		],
		queryFn: () => api.searchCandidatesDto(input),
	}),
)

export const byScopeQuery: WorkbenchQueryFamilyResource<
	typeof PermissionsWorkbench.manager,
	Input<'listByScopeDto'> & Refresh,
	Awaited<ReturnType<PermissionsWorkbenchApi['listByScopeDto']>>
> = managerScope.queryFamily(
	({ api }, { refresh, ...input }: Input<'listByScopeDto'> & Refresh) => ({
		queryKey: [
			'permissions',
			'by-scope',
			refresh,
			input.scopeId,
			input.value,
			input.cursor ?? null,
		],
		queryFn: () => api.listByScopeDto(input),
	}),
)

export const subjectRoleSummaryQuery = managerScope.queryFamily(
	({ api }, { refresh, ...input }: Input<'subjectRoleSummaryDto'> & Refresh) => ({
		queryKey: [
			'permissions',
			'subject-role-summary',
			refresh,
			input.subjectKey,
			input.scopes?.map(({ definition, key, value }) => [
				formatPermissionScopeId(definition, key),
				value,
			]) ?? [],
		],
		queryFn: () => api.subjectRoleSummaryDto(input),
	}),
)

export const grantsQuery: WorkbenchQueryFamilyResource<
	typeof PermissionsWorkbench.manager,
	Input<'listGrantsDto'> & Refresh,
	Awaited<ReturnType<PermissionsWorkbenchApi['listGrantsDto']>>
> = managerScope.queryFamily(
	({ api }, { refresh, ...input }: Input<'listGrantsDto'> & Refresh) => ({
		queryKey: [
			'permissions',
			'grants',
			refresh,
			input.owner
				? input.owner.kind === 'role'
					? `role:${input.owner.roleId}`
					: `subject:${input.owner.subjectKey}`
				: null,
			input.plugin ? formatPluginDefinitionReference(input.plugin) : null,
			input.effect ?? null,
			input.patternPrefix ?? null,
			input.cursor ?? null,
		],
		queryFn: () => api.listGrantsDto(input),
	}),
)

export const roleMembersQuery: WorkbenchQueryFamilyResource<
	typeof PermissionsWorkbench.manager,
	Input<'listRoleMembersDto'> & Refresh,
	Awaited<ReturnType<PermissionsWorkbenchApi['listRoleMembersDto']>>
> = managerScope.queryFamily(
	({ api }, { refresh, ...input }: Input<'listRoleMembersDto'> & Refresh) => ({
		queryKey: ['permissions', 'role-members', refresh, input.roleId, input.cursor ?? null],
		queryFn: () => api.listRoleMembersDto(input),
	}),
)
