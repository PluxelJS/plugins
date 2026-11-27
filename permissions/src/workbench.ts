import { workbench } from '@pluxel/workbench'
import type { RpcTarget } from 'capnweb'
import type {
	PermissionActionPage,
	PermissionActionQuery,
	PermissionEditError,
	PermissionEditReceipt,
	PermissionExplanation,
	PermissionGroup,
	PermissionGroupBinding,
	PermissionGroupCreate,
	PermissionGroupEdit,
	PermissionMembership,
	PermissionPage,
	PermissionRule,
	PermissionRuleQuery,
} from './contracts.ts'
import type { Permissions } from './index.ts'

export type PermissionWriteDto<T extends PermissionEditReceipt = PermissionEditReceipt> =
	| Readonly<{ ok: true; value: T }>
	| Readonly<{
			ok: false
			error: PermissionEditError | Readonly<{ code: 'FORBIDDEN'; message: string }>
	  }>

type Input<Method extends keyof Permissions> = Permissions[Method] extends (
	input: infer Input,
) => unknown
	? NonNullable<Input>
	: never

export type PermissionTestInput = Omit<Input<'explain'>, 'signal'>

interface PermissionsWorkbenchApi extends RpcTarget {
	accessDto(): Readonly<{ writable: boolean }>
	listActionsDto(input: PermissionActionQuery): Promise<PermissionActionPage>
	listGroupsDto(input: Input<'listGroups'>): Promise<PermissionPage<PermissionGroup>>
	listRulesDto(input: PermissionRuleQuery): Promise<PermissionPage<PermissionRule>>
	listGroupMembersDto(
		input: Input<'listGroupMembers'>,
	): Promise<PermissionPage<PermissionMembership>>
	listSubjectGroupsDto(
		input: Input<'listSubjectGroups'>,
	): Promise<PermissionPage<PermissionMembership>>
	explainDto(input: PermissionTestInput): Promise<PermissionExplanation>
	applyRuleChangesDto(input: Input<'applyRuleChanges'>): Promise<PermissionWriteDto>
	createGroupDto(
		input: PermissionGroupCreate,
	): Promise<PermissionWriteDto<PermissionEditReceipt & { readonly groupId: number }>>
	updateGroupDto(input: PermissionGroupEdit): Promise<PermissionWriteDto>
	deleteGroupDto(input: Input<'deleteGroup'>): Promise<PermissionWriteDto>
	addGroupMemberDto(input: PermissionGroupBinding): Promise<PermissionWriteDto>
	removeGroupMemberDto(input: PermissionGroupBinding): Promise<PermissionWriteDto>
	replaceSubjectGroupsDto(input: Input<'replaceSubjectGroups'>): Promise<PermissionWriteDto>
	clearSubjectPolicyDto(input: Input<'clearSubjectPolicy'>): Promise<PermissionWriteDto>
}

export { type PermissionsWorkbenchApi }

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
