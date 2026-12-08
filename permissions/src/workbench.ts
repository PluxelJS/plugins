import type { PluginDefinitionAddress } from '@pluxel/core'
import { workbench } from '@pluxel/workbench'
import type { RpcTarget } from 'capnweb'
import type {
	PermissionAction,
	PermissionActionQuery,
	PermissionAddress,
	PermissionApplyReceipt,
	PermissionBatchExplainResult,
	PermissionCandidates,
	PermissionCandidateQuery,
	PermissionCatalogPage,
	PermissionEditError,
	PermissionEditReceipt,
	PermissionExplanation,
	PermissionGrant,
	PermissionGrantQuery,
	PermissionMembership,
	PermissionOwner,
	PermissionOwnerPolicy,
	PermissionPatternAddress,
	PermissionPolicyPage,
	PermissionPolicySubject,
	PermissionPolicySubjectQuery,
	PermissionRole,
	PermissionRoleCreate,
	PermissionRoleEdit,
	PermissionRoleParentsEdit,
	PermissionScope,
	PermissionScopeEntry,
	PermissionScopeWireFilter,
	PermissionSubjectRoleSummary,
	PermissionVersionedEdit,
	PermissionWireRequest,
	PermissionWorkspaceOverview,
	PolicyChange,
	SerializedScopeSelector,
} from './contracts.ts'

export type PermissionWriteDto<T extends PermissionEditReceipt = PermissionEditReceipt> =
	| { readonly ok: true; readonly value: T }
	| {
			readonly ok: false
			readonly error: PermissionEditError | { readonly code: 'FORBIDDEN'; readonly message: string }
	  }

type WireEdit<T> = Omit<T, 'signal'>
type ScopeDto<T> = T extends { readonly selector?: unknown }
	? Omit<T, 'selector'> & { readonly selector?: SerializedScopeSelector }
	: T
type WirePolicyChange<T> = T extends { readonly kind: 'update-grant' }
	? Omit<ScopeDto<T>, 'target'> & { readonly pattern?: string }
	: T extends { readonly target: unknown }
		? Omit<ScopeDto<T>, 'target'> & { readonly target: PermissionPatternAddress }
		: ScopeDto<T>
export type PolicyChangeDto = WirePolicyChange<PolicyChange>
export type PermissionTestInput = PermissionAddress & PermissionWireRequest
export type PermissionBatchTestInput = PermissionWireRequest & {
	readonly actions: readonly PermissionAddress[]
}
export type PermissionScopeListDtoInput = PermissionScopeWireFilter & { readonly cursor?: string }
export type PermissionClearScopeDtoInput = PermissionScopeWireFilter & {
	readonly expectedRevision: number
}
export type PermissionActionDtoQuery = Omit<PermissionActionQuery, 'definition'> & {
	readonly definition?: PluginDefinitionAddress
}
export type PermissionGrantDtoQuery = Omit<PermissionGrantQuery, 'definition' | 'signal'> & {
	readonly definition?: PluginDefinitionAddress
}

export interface PermissionsWorkbenchApi extends RpcTarget {
	accessDto(): Readonly<{ writable: boolean; candidates?: true }>
	searchCandidatesDto(input: PermissionCandidateQuery): Promise<PermissionCandidates>
	workspaceOverviewDto(input?: { readonly locale?: string }): Promise<PermissionWorkspaceOverview>
	ownerPolicyDto(input: { readonly owner: PermissionOwner }): Promise<PermissionOwnerPolicy>
	listPolicySubjectsDto(
		input?: Omit<PermissionPolicySubjectQuery, 'signal'>,
	): Promise<PermissionPolicyPage<PermissionPolicySubject>>
	listActionsDto(input?: PermissionActionDtoQuery): Promise<PermissionCatalogPage<PermissionAction>>
	listScopesDto(input?: {
		readonly cursor?: string
		readonly locale?: string
	}): Promise<PermissionCatalogPage<PermissionScope>>
	listRolesDto(input?: { readonly cursor?: string }): Promise<PermissionPolicyPage<PermissionRole>>
	listGrantsDto(input?: PermissionGrantDtoQuery): Promise<PermissionPolicyPage<PermissionGrant>>
	listRoleMembersDto(input: {
		readonly roleId: number
		readonly cursor?: string
	}): Promise<PermissionPolicyPage<PermissionMembership>>
	listSubjectRolesDto(input: {
		readonly subjectKey: string
		readonly cursor?: string
	}): Promise<PermissionPolicyPage<PermissionMembership>>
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
		input: WireEdit<PermissionRoleCreate>,
	): Promise<PermissionWriteDto<PermissionEditReceipt & { readonly roleId: number }>>
	updateRoleDto(input: WireEdit<PermissionRoleEdit>): Promise<PermissionWriteDto>
	deleteRoleDto(
		input: WireEdit<PermissionVersionedEdit> & { readonly roleId: number },
	): Promise<PermissionWriteDto>
	setRoleParentsDto(input: WireEdit<PermissionRoleParentsEdit>): Promise<PermissionWriteDto>
	replaceSubjectRolesDto(
		input: WireEdit<PermissionVersionedEdit> & {
			readonly subjectKey: string
			readonly selector?: SerializedScopeSelector
			readonly roleIds: readonly number[]
		},
	): Promise<PermissionWriteDto>
	clearSubjectPolicyDto(
		input: WireEdit<PermissionVersionedEdit> & { readonly subjectKey: string },
	): Promise<PermissionWriteDto>
	clearScopePolicyDto(input: PermissionClearScopeDtoInput): Promise<PermissionWriteDto>
	pruneExpiredDto(input?: { readonly expectedRevision?: number }): Promise<PermissionWriteDto>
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
