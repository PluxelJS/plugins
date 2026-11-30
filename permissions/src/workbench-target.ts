import type { WorkbenchPrincipal } from '@pluxel/workbench'
import { assertWorkbenchDto } from '@pluxel/workbench/server'
import { RpcTarget } from 'capnweb'
import type { PermissionEditReceipt, PermissionEditResult } from './contracts.ts'
import type { Permissions } from './index.ts'
import { fields } from './input.ts'
import type { PermissionsWorkbenchApi, PermissionWriteDto } from './workbench.ts'

type PrincipalKey = Pick<WorkbenchPrincipal, 'provider' | 'subject'>
type AccessConfig = Readonly<{
	readers?: readonly PrincipalKey[]
	writers?: readonly PrincipalKey[]
}>

export function workbenchAccess(
	principal: WorkbenchPrincipal,
	config: AccessConfig | undefined,
): 'none' | 'read' | 'write' {
	if (config === undefined) return 'write'
	const matches = (candidate: PrincipalKey) =>
		candidate.provider === principal.provider && candidate.subject === principal.subject
	if (config.writers?.some(matches)) return 'write'
	return config.readers?.some(matches) ? 'read' : 'none'
}

type Input<M extends keyof PermissionsWorkbenchApi> = Parameters<PermissionsWorkbenchApi[M]>[0]

export class PermissionsWorkbenchTarget extends RpcTarget implements PermissionsWorkbenchApi {
	readonly #permissions: Permissions
	readonly #signal: AbortSignal
	readonly #writable: boolean

	constructor(permissions: Permissions, access: 'none' | 'read' | 'write', signal: AbortSignal) {
		super()
		if (access === 'none') throw new Error('当前管理会话无权查看权限策略。')
		signal.throwIfAborted()
		this.#permissions = permissions
		this.#signal = signal
		this.#writable = access === 'write'
	}

	accessDto() {
		this.#signal.throwIfAborted()
		const dto = { writable: this.#writable }
		assertWorkbenchDto(dto, 'Permissions access')
		return dto
	}

	listActionsDto(input: Input<'listActionsDto'>) {
		return this.#read(() => this.#permissions.listActions(input))
	}

	listScopesDto(input: Input<'listScopesDto'>) {
		return this.#read(() => this.#permissions.listScopes(input))
	}

	listRolesDto(input: Input<'listRolesDto'>) {
		return this.#read(() => this.#permissions.listRoles(input))
	}

	listGrantsDto(input: Input<'listGrantsDto'>) {
		return this.#read(() => this.#permissions.listGrants(input))
	}

	listRoleMembersDto(input: Input<'listRoleMembersDto'>) {
		return this.#read(() => this.#permissions.listRoleMembers(input))
	}

	listSubjectRolesDto(input: Input<'listSubjectRolesDto'>) {
		return this.#read(() => this.#permissions.listSubjectRoles(input))
	}

	listByScopeDto(input: Input<'listByScopeDto'>) {
		return this.#read(() => this.#permissions.listByScope(input))
	}

	explainDto(input: Input<'explainDto'>) {
		return this.#read(() => {
			fields(input, ' definition action subjectKey scopes ', 'permission test')
			return this.#permissions.explain({ ...input, signal: this.#signal })
		})
	}

	subjectRoleSummaryDto(input: Input<'subjectRoleSummaryDto'>) {
		return this.#read(() => {
			fields(input, ' subjectKey scopes ', 'subject role summary')
			return this.#permissions.subjectRoleSummary({ ...input, signal: this.#signal })
		})
	}

	applyChangesDto(input: Input<'applyChangesDto'>) {
		return this.#write(() => this.#permissions.applyChanges(input))
	}

	createRoleDto(input: Input<'createRoleDto'>) {
		return this.#write(() => this.#permissions.createRole(input))
	}

	updateRoleDto(input: Input<'updateRoleDto'>) {
		return this.#write(() => this.#permissions.updateRole(input))
	}

	deleteRoleDto(input: Input<'deleteRoleDto'>) {
		return this.#write(() => this.#permissions.deleteRole(input))
	}

	replaceSubjectRolesDto(input: Input<'replaceSubjectRolesDto'>) {
		return this.#write(() => this.#permissions.replaceSubjectRoles(input))
	}

	clearSubjectPolicyDto(input: Input<'clearSubjectPolicyDto'>) {
		return this.#write(() => this.#permissions.clearSubjectPolicy(input))
	}

	clearScopePolicyDto(input: Input<'clearScopePolicyDto'>) {
		return this.#write(() => this.#permissions.clearScopePolicy(input))
	}

	pruneExpiredDto(input: Input<'pruneExpiredDto'>) {
		return this.#write(() => this.#permissions.pruneExpired(input))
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
		const result: PermissionWriteDto<T> = this.#writable
			? await operation().then((value) =>
					value.isErr() ? { ok: false, error: value.error } : { ok: true, value: value.value },
				)
			: { ok: false, error: { code: 'FORBIDDEN', message: '当前管理会话只有查阅权限。' } }
		assertWorkbenchDto(result, 'Permissions mutation result')
		return result
	}
}
