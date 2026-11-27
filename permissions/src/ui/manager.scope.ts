import { formatPluginDefinitionReference } from '@pluxel/core'
import { createWorkbenchRenderer } from '@pluxel/workbench/react'
import type { PermissionActionQuery, PermissionRuleQuery } from '../contracts.ts'
import {
	PermissionsWorkbench,
	type PermissionsWorkbenchApi,
	type PermissionTestInput,
} from '../workbench.ts'

type Input<Method extends keyof PermissionsWorkbenchApi> = Parameters<
	PermissionsWorkbenchApi[Method]
>[0]
type Refresh = Readonly<{ refresh: number }>

export const managerScope = createWorkbenchRenderer(PermissionsWorkbench.manager)

export const accessQuery = managerScope.query(({ api }) => ({
	queryKey: ['permissions', 'access'] as const,
	queryFn: () => api.accessDto(),
	staleTime: Infinity,
}))

export const actionsQuery = managerScope.queryFamily(
	({ api }, { refresh, ...input }: PermissionActionQuery & Refresh) => ({
		queryKey: [
			'permissions',
			'actions',
			input.definition ? formatPluginDefinitionReference(input.definition) : null,
			input.query ?? null,
			input.cursor ?? null,
			refresh,
		] as const,
		queryFn: () => api.listActionsDto(input),
	}),
)

export const groupsQuery = managerScope.queryFamily(
	({ api }, { refresh, ...input }: Input<'listGroupsDto'> & Refresh) => ({
		queryKey: ['permissions', 'groups', input.cursor ?? null, refresh] as const,
		queryFn: () => api.listGroupsDto(input),
	}),
)

export const rulesQuery = managerScope.queryFamily(
	({ api }, { refresh, ...input }: PermissionRuleQuery & Refresh) => ({
		queryKey: [
			'permissions',
			'rules',
			input.owner.kind,
			input.owner.kind === 'group' ? input.owner.groupId : input.owner.subjectKey,
			input.definition ? formatPluginDefinitionReference(input.definition) : null,
			input.scopeKey === undefined ? [] : [input.scopeKey],
			input.patternPrefix ?? null,
			input.effect ?? null,
			input.cursor ?? null,
			refresh,
		] as const,
		queryFn: () => api.listRulesDto(input),
	}),
)

export const groupMembersQuery = managerScope.queryFamily(
	({ api }, { refresh, ...input }: Input<'listGroupMembersDto'> & Refresh) => ({
		queryKey: [
			'permissions',
			'group-members',
			input.groupId,
			input.cursor ?? null,
			refresh,
		] as const,
		queryFn: () => api.listGroupMembersDto(input),
	}),
)

export const subjectGroupsQuery = managerScope.queryFamily(
	({ api }, { refresh, ...input }: Input<'listSubjectGroupsDto'> & Refresh) => ({
		queryKey: [
			'permissions',
			'subject-groups',
			input.subjectKey,
			input.scopeKey ?? null,
			input.cursor ?? null,
			refresh,
		] as const,
		queryFn: () => api.listSubjectGroupsDto(input),
	}),
)

export const testPermissionMutation = managerScope.mutation(({ api }) => ({
	mutationFn: (input: PermissionTestInput) => api.explainDto(input),
}))

export const applyRuleChangesMutation = managerScope.mutation(({ api }) => ({
	mutationFn: (input: Input<'applyRuleChangesDto'>) => api.applyRuleChangesDto(input),
}))

export const createGroupMutation = managerScope.mutation(({ api }) => ({
	mutationFn: (input: Input<'createGroupDto'>) => api.createGroupDto(input),
}))

export const updateGroupMutation = managerScope.mutation(({ api }) => ({
	mutationFn: (input: Input<'updateGroupDto'>) => api.updateGroupDto(input),
}))

export const deleteGroupMutation = managerScope.mutation(({ api }) => ({
	mutationFn: (input: Input<'deleteGroupDto'>) => api.deleteGroupDto(input),
}))

export const addGroupMemberMutation = managerScope.mutation(({ api }) => ({
	mutationFn: (input: Input<'addGroupMemberDto'>) => api.addGroupMemberDto(input),
}))

export const removeGroupMemberMutation = managerScope.mutation(({ api }) => ({
	mutationFn: (input: Input<'removeGroupMemberDto'>) => api.removeGroupMemberDto(input),
}))

export const replaceSubjectGroupsMutation = managerScope.mutation(({ api }) => ({
	mutationFn: (input: Input<'replaceSubjectGroupsDto'>) => api.replaceSubjectGroupsDto(input),
}))

export const clearSubjectPolicyMutation = managerScope.mutation(({ api }) => ({
	mutationFn: (input: Input<'clearSubjectPolicyDto'>) => api.clearSubjectPolicyDto(input),
}))
