import type { PluginDefinitionAddress } from '@pluxel/core'
import { workbench } from '@pluxel/workbench'
import type { RpcTarget } from 'capnweb'
import type {
	PermissionCatalogAction,
	PermissionActionQuery,
	PermissionActionAddress,
	PermissionApplyReceipt,
	PermissionBatchExplainResult,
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
	PermissionRoleCreateInput,
	PermissionRoleUpdateInput,
	PermissionRoleParentsInput,
	PermissionScope,
	PermissionScopedPolicyEntry,
	PermissionSubjectRoleSummary,
	PermissionVersionedEdit,
	PermissionWorkspaceOverview,
	PermissionPolicyChange,
	PermissionScopeSelectorDto,
} from './contracts.ts'
import type {
	PermissionCandidateQuery,
	PermissionCandidates,
	PermissionScopeWireFilter,
	PermissionWireRequest,
} from './workbench-contract.ts'

export type {
	PermissionCandidateDto,
	PermissionCandidateQuery,
	PermissionCandidates,
	PermissionScopeWireFilter,
	PermissionWireRequest,
} from './workbench-contract.ts'

export type PermissionWriteDto<T extends PermissionEditReceipt = PermissionEditReceipt> =
	| { readonly ok: true; readonly value: T }
	| {
			readonly ok: false
			readonly error: PermissionEditError | { readonly code: 'forbidden'; readonly message: string }
	  }

type WireEdit<T> = Omit<T, 'signal'>
type ScopeDto<T> = T extends { readonly selector?: unknown }
	? Omit<T, 'selector'> & { readonly selector?: PermissionScopeSelectorDto }
	: T
type WirePolicyChange<T> = T extends { readonly kind: 'update-grant' }
	? Omit<ScopeDto<T>, 'target'> & { readonly pattern?: string }
	: T extends { readonly target: unknown }
		? Omit<ScopeDto<T>, 'target'> & { readonly target: PermissionPatternAddress }
		: ScopeDto<T>
export type PermissionPolicyChangeDto = WirePolicyChange<PermissionPolicyChange>
export type PermissionTestInput = PermissionActionAddress & PermissionWireRequest
export type PermissionBatchTestInput = PermissionWireRequest & {
	readonly actions: readonly PermissionActionAddress[]
}
export type PermissionScopeListDtoInput = PermissionScopeWireFilter & { readonly cursor?: string }
export type PermissionClearScopeDtoInput = PermissionScopeWireFilter & {
	readonly expectedRevision: number
}
export type PermissionActionDtoQuery = Omit<PermissionActionQuery, 'plugin'> & {
	readonly plugin?: PluginDefinitionAddress
}
export type PermissionGrantDtoQuery = Omit<PermissionGrantQuery, 'plugin' | 'signal'> & {
	readonly plugin?: PluginDefinitionAddress
}

export interface PermissionsWorkbenchApi extends RpcTarget {
	accessDto(): Readonly<{ writable: boolean; candidates?: true }>
	searchCandidatesDto(input: PermissionCandidateQuery): Promise<PermissionCandidates>
	workspaceOverviewDto(input?: { readonly locale?: string }): Promise<PermissionWorkspaceOverview>
	ownerPolicyDto(input: { readonly owner: PermissionOwner }): Promise<PermissionOwnerPolicy>
	listPolicySubjectsDto(
		input?: Omit<PermissionPolicySubjectQuery, 'signal'>,
	): Promise<PermissionPolicyPage<PermissionPolicySubject>>
	listActionsDto(
		input?: PermissionActionDtoQuery,
	): Promise<PermissionCatalogPage<PermissionCatalogAction>>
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
	): Promise<PermissionPolicyPage<PermissionScopedPolicyEntry>>
	explainDto(input: PermissionTestInput): Promise<PermissionExplanation>
	batchExplainDto(input: PermissionBatchTestInput): Promise<PermissionBatchExplainResult>
	subjectRoleSummaryDto(input: PermissionWireRequest): Promise<PermissionSubjectRoleSummary>
	applyChangesDto(input: {
		readonly expectedRevision: number
		readonly changes: readonly PermissionPolicyChangeDto[]
	}): Promise<PermissionWriteDto<PermissionApplyReceipt>>
	createRoleDto(
		input: WireEdit<PermissionRoleCreateInput & PermissionVersionedEdit>,
	): Promise<PermissionWriteDto<PermissionEditReceipt & { readonly roleId: number }>>
	updateRoleDto(
		input: WireEdit<PermissionRoleUpdateInput & PermissionVersionedEdit>,
	): Promise<PermissionWriteDto>
	deleteRoleDto(
		input: WireEdit<PermissionVersionedEdit> & { readonly roleId: number },
	): Promise<PermissionWriteDto>
	setRoleParentsDto(
		input: WireEdit<PermissionRoleParentsInput & PermissionVersionedEdit>,
	): Promise<PermissionWriteDto>
	replaceSubjectRolesDto(
		input: WireEdit<PermissionVersionedEdit> & {
			readonly subjectKey: string
			readonly selector?: PermissionScopeSelectorDto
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
