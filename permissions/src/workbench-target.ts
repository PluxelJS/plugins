import type { WorkbenchPrincipal } from '@pluxel/workbench'
import { assertWorkbenchDto } from '@pluxel/workbench/server'
import { RpcTarget } from 'capnweb'
import type { PermissionEditReceipt, PermissionEditResult, PolicyChange } from './contracts.ts'
import type { Permissions } from './index.ts'
import { fields } from './input.ts'
import type { ScopeRegistry } from './scope.ts'
import type { PermissionsWorkbenchApi, PermissionWriteDto, PolicyChangeDto } from './workbench.ts'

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
	readonly #scopes: ScopeRegistry
	readonly #signal: AbortSignal
	readonly #writable: boolean

	constructor(
		permissions: Permissions,
		scopes: ScopeRegistry,
		access: 'none' | 'read' | 'write',
		signal: AbortSignal,
	) {
		super()
		if (access === 'none') throw new Error('当前管理会话无权查看权限策略。')
		signal.throwIfAborted()
		this.#permissions = permissions
		this.#scopes = scopes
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
			fields(input, ' definition action subjectKey context ', 'permission test')
			const { context, ...request } = input
			return this.#permissions.explain({
				...request,
				signal: this.#signal,
				...(context === undefined ? {} : { context: this.#scopes.contextFromDto(context) }),
			})
		})
	}

	subjectAccessDto(input: Input<'subjectAccessDto'>) {
		return this.#read(async () => {
			fields(input, ' subjectKey context ', 'subject access')
			const { subjectKey, context } = input
			const view = await this.#permissions.access({
				subjectKey,
				signal: this.#signal,
				...(context === undefined ? {} : { context: this.#scopes.contextFromDto(context) }),
			})
			return {
				policyRevision: view.policyRevision,
				catalogRevision: view.catalogRevision,
				maxRank: view.maxRank(),
				expiresAt: finite(view.expiresAt),
				roles: view.roles().map(({ roleId, rank, expiresAt, isBase }) => ({
					roleId,
					rank,
					expiresAt: finite(expiresAt),
					isBase,
				})),
			}
		})
	}

	applyChangesDto(input: Input<'applyChangesDto'>) {
		return this.#write(() => {
			fields(input, ' expectedRevision changes ', 'policy edit')
			if (!Array.isArray(input.changes)) throw new TypeError('changes must be an array')
			return this.#permissions.applyChanges({
				expectedRevision: input.expectedRevision,
				changes: Array.from(input.changes, (change: PolicyChangeDto) => this.#change(change)),
			})
		})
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
		return this.#write(() => {
			fields(input, ' subjectKey roleIds selector expectedRevision ')
			const { selector, ...request } = input
			return this.#permissions.replaceSubjectRoles({
				...request,
				...(selector === undefined ? {} : { selector: this.#scopes.selectorFromDto(selector) }),
			})
		})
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

	#change(change: PolicyChangeDto): PolicyChange {
		switch (change?.kind) {
			case 'set-grant':
			case 'revoke-grant-by-key':
			case 'assign-role':
			case 'revoke-membership-by-key': {
				// Check the RPC object before copying so invalid prototype fields cannot disappear.
				const names = {
					'set-grant': ' kind owner definition pattern selector effect expiresAt ',
					'revoke-grant-by-key': ' kind owner definition pattern selector ',
					'assign-role': ' kind subjectKey roleId selector expiresAt ',
					'revoke-membership-by-key': ' kind subjectKey roleId selector ',
				}
				fields(change, names[change.kind], 'policy change')
				const { selector, ...request } = change
				return {
					...request,
					...(selector === undefined ? {} : { selector: this.#scopes.selectorFromDto(selector) }),
				}
			}
			default:
				return change
		}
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

function finite(value: number): number | null {
	return value === Infinity ? null : value
}
