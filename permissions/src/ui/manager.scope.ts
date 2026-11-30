import { formatPluginDefinitionReference } from '@pluxel/core'
import { createWorkbenchRenderer, type WorkbenchQueryFamilyResource } from '@pluxel/workbench/react'
import { PermissionsWorkbench, type PermissionsWorkbenchApi } from '../workbench.ts'
import type { PermissionScope } from '../contracts.ts'

type Input<M extends keyof PermissionsWorkbenchApi> = Parameters<PermissionsWorkbenchApi[M]>[0]
type Refresh = { readonly refresh: number }

export const managerScope = createWorkbenchRenderer(PermissionsWorkbench.manager)
export const accessQuery = managerScope.query(({ api }) => ({
	queryKey: ['permissions', 'access'],
	queryFn: () => api.accessDto(),
	staleTime: Infinity,
}))

export const scopesQuery = managerScope.queryFamily(({ api }, refresh: number) => ({
	queryKey: ['permissions', 'scopes', refresh],
	queryFn: async () => {
		const items: PermissionScope[] = []
		let cursor: string | null = null
		do {
			const page: Awaited<ReturnType<PermissionsWorkbenchApi['listScopesDto']>> =
				await api.listScopesDto(cursor ? { cursor } : {})
			items.push(...page.items)
			cursor = page.nextCursor
		} while (cursor)
		return items
	},
}))

export const actionsQuery = managerScope.queryFamily(
	({ api }, { refresh, ...input }: Input<'listActionsDto'> & Refresh) => ({
		queryKey: ['permissions', 'actions', refresh, input],
		queryFn: () => api.listActionsDto(input),
	}),
)

export const rolesQuery = managerScope.queryFamily(
	({ api }, { refresh, ...input }: Input<'listRolesDto'> & Refresh) => ({
		queryKey: ['permissions', 'roles', refresh, input],
		queryFn: () => api.listRolesDto(input),
	}),
)

export const grantsQuery = managerScope.queryFamily(
	({ api }, { refresh, ...input }: Input<'listGrantsDto'> & Refresh) => ({
		queryKey: [
			'permissions',
			'grants',
			refresh,
			input.owner
				? [
						input.owner.kind,
						input.owner.kind === 'role' ? input.owner.roleId : input.owner.subjectKey,
					]
				: null,
			input.definition ? formatPluginDefinitionReference(input.definition) : null,
			input.effect ?? null,
			input.patternPrefix ?? null,
			input.cursor ?? null,
		],
		queryFn: () => api.listGrantsDto(input),
	}),
)

export const roleMembersQuery = managerScope.queryFamily(
	({ api }, { refresh, ...input }: Input<'listRoleMembersDto'> & Refresh) => ({
		queryKey: ['permissions', 'role-members', refresh, input],
		queryFn: () => api.listRoleMembersDto(input),
	}),
)

export const subjectRolesQuery = managerScope.queryFamily(
	({ api }, { refresh, ...input }: Input<'listSubjectRolesDto'> & Refresh) => ({
		queryKey: ['permissions', 'subject-roles', refresh, input],
		queryFn: () => api.listSubjectRolesDto(input),
	}),
)

export const byScopeQuery: WorkbenchQueryFamilyResource<
	typeof PermissionsWorkbench.manager,
	Input<'listByScopeDto'> & Refresh,
	Awaited<ReturnType<PermissionsWorkbenchApi['listByScopeDto']>>
> = managerScope.queryFamily(
	({ api }, { refresh, ...input }: Input<'listByScopeDto'> & Refresh) => ({
		queryKey: ['permissions', 'by-scope', refresh, input],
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
			input.scopes?.map(({ key, value }) => [key, value]) ?? [],
		],
		queryFn: () => api.subjectRoleSummaryDto(input),
	}),
)
