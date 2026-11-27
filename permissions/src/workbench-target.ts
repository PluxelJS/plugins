import type { WorkbenchPrincipal } from '@pluxel/workbench'
import { assertWorkbenchDto } from '@pluxel/workbench/server'
import { RpcTarget } from 'capnweb'
import type { PermissionEditReceipt, PermissionEditResult } from './contracts.ts'
import type { Permissions } from './index.ts'
import { fields } from './input.ts'
import type {
	PermissionsWorkbenchApi,
	PermissionTestInput,
	PermissionWriteDto,
} from './workbench.ts'

type PrincipalKey = Pick<WorkbenchPrincipal, 'provider' | 'subject'>

type WorkbenchPermissionsConfig = Readonly<{
	readers?: readonly PrincipalKey[]
	writers?: readonly PrincipalKey[]
}>

export function workbenchAccess(
	principal: WorkbenchPrincipal,
	config: WorkbenchPermissionsConfig | undefined,
): 'none' | 'read' | 'write' {
	if (config === undefined) return 'write'
	const matches = (candidate: PrincipalKey) =>
		candidate.provider === principal.provider && candidate.subject === principal.subject
	if (config.writers?.some(matches)) return 'write'
	return config.readers?.some(matches) ? 'read' : 'none'
}

type Dispatch = Pick<
	Permissions,
	| 'listActions'
	| 'listGroups'
	| 'listRules'
	| 'listGroupMembers'
	| 'listSubjectGroups'
	| 'explain'
	| 'applyRuleChanges'
	| 'createGroup'
	| 'updateGroup'
	| 'deleteGroup'
	| 'addGroupMember'
	| 'removeGroupMember'
	| 'replaceSubjectGroups'
	| 'clearSubjectPolicy'
>
type Input<Method extends keyof PermissionsWorkbenchApi> = PermissionsWorkbenchApi[Method] extends (
	input: infer Input,
) => unknown
	? Input
	: never

export class PermissionsWorkbenchTarget extends RpcTarget implements PermissionsWorkbenchApi {
	readonly #permissions: Dispatch
	readonly #signal: AbortSignal
	readonly #writable: boolean

	constructor(permissions: Dispatch, access: 'none' | 'read' | 'write', signal: AbortSignal) {
		super()
		if (access === 'none') throw new Error('当前管理会话无权查看权限策略。')
		signal.throwIfAborted()
		this.#permissions = permissions
		this.#signal = signal
		this.#writable = access === 'write'
	}

	accessDto() {
		this.#signal.throwIfAborted()
		return { writable: this.#writable }
	}

	listActionsDto(input: Input<'listActionsDto'>) {
		return this.#read(() => this.#permissions.listActions(input))
	}

	listGroupsDto(input: Input<'listGroupsDto'>) {
		return this.#read(() => this.#permissions.listGroups(input))
	}

	listRulesDto(input: Input<'listRulesDto'>) {
		return this.#read(() => this.#permissions.listRules(input))
	}

	listGroupMembersDto(input: Input<'listGroupMembersDto'>) {
		return this.#read(() => this.#permissions.listGroupMembers(input))
	}

	listSubjectGroupsDto(input: Input<'listSubjectGroupsDto'>) {
		return this.#read(() => this.#permissions.listSubjectGroups(input))
	}

	explainDto(input: PermissionTestInput) {
		return this.#read(() => {
			fields(input, ' definition action subjectKey scopeKey ', 'permission test')
			return this.#permissions.explain({ ...input, signal: this.#signal })
		})
	}

	applyRuleChangesDto(input: Input<'applyRuleChangesDto'>) {
		return this.#write(() => this.#permissions.applyRuleChanges(input))
	}

	createGroupDto(input: Input<'createGroupDto'>) {
		return this.#write(() => this.#permissions.createGroup(input))
	}

	updateGroupDto(input: Input<'updateGroupDto'>) {
		return this.#write(() => this.#permissions.updateGroup(input))
	}

	deleteGroupDto(input: Input<'deleteGroupDto'>) {
		return this.#write(() => this.#permissions.deleteGroup(input))
	}

	addGroupMemberDto(input: Input<'addGroupMemberDto'>) {
		return this.#write(() => this.#permissions.addGroupMember(input))
	}

	removeGroupMemberDto(input: Input<'removeGroupMemberDto'>) {
		return this.#write(() => this.#permissions.removeGroupMember(input))
	}

	replaceSubjectGroupsDto(input: Input<'replaceSubjectGroupsDto'>) {
		return this.#write(() => this.#permissions.replaceSubjectGroups(input))
	}

	clearSubjectPolicyDto(input: Input<'clearSubjectPolicyDto'>) {
		return this.#write(() => this.#permissions.clearSubjectPolicy(input))
	}

	async #read<T>(operation: () => T | Promise<T>): Promise<T> {
		this.#signal.throwIfAborted()
		const value = await operation()
		this.#signal.throwIfAborted()
		assertWorkbenchDto(value, 'Permissions snapshot')
		return value
	}

	async #write<T extends PermissionEditReceipt>(
		operation: () => Promise<PermissionEditResult<T>>,
	): Promise<PermissionWriteDto<T>> {
		this.#signal.throwIfAborted()
		if (!this.#writable) {
			return { ok: false, error: { code: 'FORBIDDEN', message: '当前管理会话只有查阅权限。' } }
		}
		const result = await operation()
		const dto: PermissionWriteDto<T> = result.isErr()
			? { ok: false, error: result.error }
			: { ok: true, value: result.value }
		assertWorkbenchDto(dto, 'Permissions mutation result')
		return dto
	}
}
