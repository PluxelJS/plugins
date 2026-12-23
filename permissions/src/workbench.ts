import { definePluginRef, type PluginDefinitionAddress } from '@pluxel/core'
import { workbench } from '@pluxel/workbench'
import type { RpcTarget } from 'capnweb'
import type { PermissionsPlugin } from './index.ts'
import type {
	PermissionCatalogAction,
	PermissionActionQuery,
	PermissionActionAddress,
	PermissionApplyReceipt,
	PermissionCatalogPage,
	PermissionEditError,
	PermissionEditReceipt,
	PermissionExplanation,
	PermissionGlobalWildcardTarget,
	PermissionGrant,
	PermissionGrantQuery,
	PermissionMembership,
	PermissionOwner,
	PermissionOwnerPolicy,
	PermissionPatternAddress,
	PermissionPolicyPage,
	PermissionPolicySubject,
	PermissionPolicySubjectQuery,
	PermissionScopedPolicyEntry,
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

type ScopeDto<T> = T extends { readonly selector?: unknown }
	? Omit<T, 'selector'> & { readonly selector?: PermissionScopeSelectorDto }
	: T
type WirePolicyChange<T> = T extends { readonly kind: 'update-grant' }
	? Omit<ScopeDto<T>, 'target'> & { readonly pattern?: string }
	: T extends { readonly target: unknown }
		? Omit<ScopeDto<T>, 'target'> & {
				readonly target: PermissionPatternAddress | PermissionGlobalWildcardTarget
			}
		: ScopeDto<T>
export type PermissionPolicyChangeDto = WirePolicyChange<PermissionPolicyChange>
export type PermissionTestInput = PermissionActionAddress & PermissionWireRequest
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
	listGrantsDto(input?: PermissionGrantDtoQuery): Promise<PermissionPolicyPage<PermissionGrant>>
	listRoleMembersDto(input: {
		readonly roleId: number
		readonly cursor?: string
	}): Promise<PermissionPolicyPage<PermissionMembership>>
	listByScopeDto(
		input: PermissionScopeListDtoInput,
	): Promise<PermissionPolicyPage<PermissionScopedPolicyEntry>>
	explainDto(input: PermissionTestInput): Promise<PermissionExplanation>
	applyChangesDto(input: {
		readonly expectedRevision: number
		readonly changes: readonly PermissionPolicyChangeDto[]
	}): Promise<PermissionWriteDto<PermissionApplyReceipt>>
	clearSubjectPolicyDto(input: {
		readonly subjectKey: string
		readonly expectedRevision: number
	}): Promise<PermissionWriteDto>
	clearScopePolicyDto(input: PermissionClearScopeDtoInput): Promise<PermissionWriteDto>
	pruneExpiredDto(input?: { readonly expectedRevision?: number }): Promise<PermissionWriteDto>
}

const PermissionsRef = definePluginRef<PermissionsPlugin>()

export const PermissionsWorkbench = workbench.define({
	owner: PermissionsRef,
	moduleUrl: import.meta.url,
	entries: {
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
	},
})
