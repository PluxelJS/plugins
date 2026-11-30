import { workbench } from '@pluxel/workbench'
import type { RpcTarget } from 'capnweb'
import type {
	PermissionAddress,
	PermissionAction,
	PermissionCatalogPage,
	PermissionEditError,
	PermissionEditReceipt,
	PermissionExplanation,
	PermissionGrant,
	PermissionMembership,
	PermissionPolicyPage,
	PermissionRole,
	PermissionScope,
	PermissionScopeEntry,
	PermissionSubjectAccess,
	PermissionWireRequest,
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
export type PolicyChangeDto = ScopeDto<PolicyChange>
export type SubjectAccessInput = Omit<PermissionWireRequest, 'signal' | 'context'>
export type PermissionTestInput = PermissionAddress & SubjectAccessInput

export interface PermissionsWorkbenchApi extends RpcTarget {
	accessDto(): Readonly<{ writable: boolean }>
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
	listByScopeDto(input: Input<'listByScope'>): Promise<PermissionPolicyPage<PermissionScopeEntry>>
	explainDto(input: PermissionTestInput): Promise<PermissionExplanation>
	subjectAccessDto(input: SubjectAccessInput): Promise<PermissionSubjectAccess>
	applyChangesDto(input: {
		readonly expectedRevision: number
		readonly changes: readonly PolicyChangeDto[]
	}): Promise<PermissionWriteDto>
	createRoleDto(
		input: Input<'createRole'>,
	): Promise<PermissionWriteDto<PermissionEditReceipt & { readonly roleId: number }>>
	updateRoleDto(input: Input<'updateRole'>): Promise<PermissionWriteDto>
	deleteRoleDto(input: Input<'deleteRole'>): Promise<PermissionWriteDto>
	replaceSubjectRolesDto(input: ScopeDto<Input<'replaceSubjectRoles'>>): Promise<PermissionWriteDto>
	clearSubjectPolicyDto(input: Input<'clearSubjectPolicy'>): Promise<PermissionWriteDto>
	clearScopePolicyDto(input: Input<'clearScopePolicy'>): Promise<PermissionWriteDto>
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
