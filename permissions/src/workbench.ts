import { workbench } from '@pluxel/workbench'
import type { RpcTarget } from 'capnweb'
import type {
	PermissionAction,
	PermissionAddress,
	PermissionApplyReceipt,
	PermissionBatchExplainResult,
	PermissionCandidates,
	PermissionCandidateSearchInput,
	PermissionCatalogPage,
	PermissionEditError,
	PermissionEditReceipt,
	PermissionExplanation,
	PermissionGrant,
	PermissionGrantTargetDef,
	PermissionMembership,
	PermissionOwnerPolicy,
	PermissionPolicyPage,
	PermissionPolicySubject,
	PermissionRole,
	PermissionScope,
	PermissionScopeEntry,
	PermissionScopeWireFilter,
	PermissionSubjectRoleSummary,
	PermissionWireRequest,
	PermissionWorkspaceOverview,
	PolicyChange,
	SerializedScopeSelector,
} from './contracts.ts'
import type { Permissions } from './index.ts'

export type PermissionWriteDto<T extends PermissionEditReceipt = PermissionEditReceipt> =
	| { readonly ok: true; readonly value: T }
	| {
			readonly ok: false
			readonly error: PermissionEditError | { readonly code: 'FORBIDDEN'; readonly message: string }
	  }

type Input<M extends keyof Permissions> = NonNullable<
	Parameters<Extract<Permissions[M], (...args: never[]) => unknown>>[0]
>
type ScopeDto<T> = T extends { readonly selector?: unknown }
	? Omit<T, 'selector'> & { readonly selector?: SerializedScopeSelector }
	: T
type WirePolicyChange<T> = T extends { readonly target: PermissionGrantTargetDef }
	? never
	: T extends { readonly selector?: unknown }
		? Omit<T, 'selector' | 'target'> & { readonly selector?: SerializedScopeSelector }
		: T
export type PolicyChangeDto = WirePolicyChange<PolicyChange>
export type PermissionTestInput = PermissionAddress & PermissionWireRequest
export type PermissionBatchTestInput = PermissionWireRequest & {
	readonly actions: readonly PermissionAddress[]
}
export type PermissionScopeListDtoInput = PermissionScopeWireFilter & { readonly cursor?: string }
export type PermissionClearScopeDtoInput = PermissionScopeWireFilter & {
	readonly expectedRevision: number
}

export interface PermissionsWorkbenchApi extends RpcTarget {
	accessDto(): Readonly<{ writable: boolean; candidates?: true }>
	searchCandidatesDto(input: PermissionCandidateSearchInput): Promise<PermissionCandidates>
	workspaceOverviewDto(input?: Input<'getWorkspaceOverview'>): Promise<PermissionWorkspaceOverview>
	ownerPolicyDto(input: Input<'getOwnerPolicy'>): Promise<PermissionOwnerPolicy>
	listPolicySubjectsDto(
		input?: Input<'listPolicySubjects'>,
	): Promise<PermissionPolicyPage<PermissionPolicySubject>>
	listActionsDto(input: Input<'listActions'>): Promise<PermissionCatalogPage<PermissionAction>>
	listScopesDto(input: Input<'listScopes'>): Promise<PermissionCatalogPage<PermissionScope>>
	listRolesDto(input: Input<'listRoles'>): Promise<PermissionPolicyPage<PermissionRole>>
	listGrantsDto(input: Input<'listGrants'>): Promise<PermissionPolicyPage<PermissionGrant>>
	listRoleMembersDto(
		input: Input<'listRoleMembers'>,
	): Promise<PermissionPolicyPage<PermissionMembership>>
	listSubjectRolesDto(
		input: Input<'listSubjectRoles'>,
	): Promise<PermissionPolicyPage<PermissionMembership>>
	listByScopeDto(
		input: PermissionScopeListDtoInput,
	): Promise<PermissionPolicyPage<PermissionScopeEntry>>
	explainDto(input: PermissionTestInput): Promise<PermissionExplanation>
	batchExplainDto(input: PermissionBatchTestInput): Promise<PermissionBatchExplainResult>
	subjectRoleSummaryDto(input: PermissionWireRequest): Promise<PermissionSubjectRoleSummary>
	applyChangesDto(input: {
		readonly expectedRevision: number
		readonly changes: readonly PolicyChangeDto[]
	}): Promise<PermissionWriteDto<PermissionApplyReceipt>>
	createRoleDto(
		input: Input<'createRole'>,
	): Promise<PermissionWriteDto<PermissionEditReceipt & { readonly roleId: number }>>
	updateRoleDto(input: Input<'updateRole'>): Promise<PermissionWriteDto>
	deleteRoleDto(input: Input<'deleteRole'>): Promise<PermissionWriteDto>
	setRoleParentsDto(input: Input<'setRoleParents'>): Promise<PermissionWriteDto>
	replaceSubjectRolesDto(input: ScopeDto<Input<'replaceSubjectRoles'>>): Promise<PermissionWriteDto>
	clearSubjectPolicyDto(input: Input<'clearSubjectPolicy'>): Promise<PermissionWriteDto>
	clearScopePolicyDto(input: PermissionClearScopeDtoInput): Promise<PermissionWriteDto>
	pruneExpiredDto(input: Input<'pruneExpired'>): Promise<PermissionWriteDto>
}

export const PermissionsWorkbench = workbench.define(import.meta.url, {
	manager: workbench.view<PermissionsWorkbenchApi>({
		renderer: './ui/manager.tsx',
		placement: {
			kind: 'route',
			path: '/permissions',
			title: '权限',
			icon: 'shield-lock',
			navigation: { label: '权限' },
		},
	}),
})
