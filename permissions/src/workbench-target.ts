import { parsePermissionScopeId } from '@pluxel/services/permissions'
import { assertWorkbenchPortableValue } from '@pluxel/workbench'
import { RpcTarget } from 'capnweb'
import type { PermissionEditReceipt, PermissionEditResult } from './contracts.ts'
import type { PermissionsPlugin } from './index.ts'
import { fields } from './input.ts'
import type {
	PermissionsWorkbenchApi,
	PermissionScopeWireFilter,
	PermissionWriteDto,
} from './workbench.ts'

type Input<M extends keyof PermissionsWorkbenchApi> = Parameters<PermissionsWorkbenchApi[M]>[0]

function scopeResource({ scopeId, value }: PermissionScopeWireFilter) {
	return { ...parsePermissionScopeId(scopeId), value }
}

interface CandidateAccess {
	available(): boolean
	search(
		input: Input<'searchCandidatesDto'>,
	): ReturnType<PermissionsWorkbenchApi['searchCandidatesDto']>
}

export class PermissionsWorkbenchTarget extends RpcTarget implements PermissionsWorkbenchApi {
	readonly #permissions: PermissionsPlugin
	readonly #signal: AbortSignal
	readonly #writable: boolean
	readonly #candidates: CandidateAccess

	constructor(
		permissions: PermissionsPlugin,
		access: ReturnType<PermissionsPlugin['workbenchAccess']>,
		signal: AbortSignal,
		candidates: CandidateAccess,
	) {
		super()
		if (access === 'none') {
			throw new Error('Current management session cannot view permission policies.')
		}
		signal.throwIfAborted()
		this.#permissions = permissions
		this.#signal = signal
		this.#writable = access === 'write'
		this.#candidates = candidates
	}

	accessDto() {
		this.#signal.throwIfAborted()
		const dto = {
			writable: this.#writable,
			...(this.#candidates.available() && { candidates: true as const }),
		}
		assertWorkbenchPortableValue(dto, 'Permissions access')
		return dto
	}

	searchCandidatesDto(input: Input<'searchCandidatesDto'>) {
		return this.#read(() => this.#candidates.search(input))
	}

	workspaceOverviewDto(input?: Input<'workspaceOverviewDto'>) {
		return this.#read(() => {
			if (input !== undefined) fields(input, ' locale ', 'workspace overview')
			return this.#permissions.getWorkspaceOverview({ ...input, signal: this.#signal })
		})
	}

	ownerPolicyDto(input: Input<'ownerPolicyDto'>) {
		return this.#read(() => {
			fields(input, ' owner ', 'owner policy')
			return this.#permissions.getOwnerPolicy({ ...input, signal: this.#signal })
		})
	}

	listPolicySubjectsDto(input?: Input<'listPolicySubjectsDto'>) {
		return this.#read(() => {
			if (input !== undefined) fields(input, ' query roleId cursor ', 'policy subjects list')
			return this.#permissions.listPolicySubjects({ ...input, signal: this.#signal })
		})
	}

	listActionsDto(input: Input<'listActionsDto'>) {
		return this.#read(() => this.#permissions.listActions(input))
	}

	listGrantsDto(input: Input<'listGrantsDto'>) {
		return this.#read(() => {
			if (input !== undefined)
				fields(input, ' owner plugin effect patternPrefix cursor ', 'grants list')
			return this.#permissions.listGrants({ ...input, signal: this.#signal })
		})
	}

	listRoleMembersDto(input: Input<'listRoleMembersDto'>) {
		return this.#read(() => {
			fields(input, ' roleId cursor ', 'role members list')
			return this.#permissions.listRoleMembers({ ...input, signal: this.#signal })
		})
	}

	listByScopeDto(input: Input<'listByScopeDto'>) {
		return this.#read(() => {
			fields(input, ' scopeId value cursor ', 'scope policy list')
			return this.#permissions.listByScope({
				scope: scopeResource(input),
				cursor: input.cursor,
				signal: this.#signal,
			})
		})
	}

	explainDto(input: Input<'explainDto'>) {
		return this.#read(() => {
			fields(input, ' definition action subjectKey scopes ', 'permission test')
			const { definition, action, ...request } = input
			return this.#permissions.explain({ definition, action }, { ...request, signal: this.#signal })
		})
	}

	applyChangesDto(input: Input<'applyChangesDto'>) {
		return this.#write(() => {
			fields(input, ' changes expectedRevision ', 'apply changes')
			if (Array.isArray(input.changes)) {
				for (const change of input.changes) {
					if (change?.kind === 'set-grant' || change?.kind === 'revoke-grant-by-key') {
						fields(change.target, ' definition pattern ', 'grant target')
					} else if (change?.kind === 'update-grant') {
						fields(
							change,
							' kind grantId pattern selector effect expiresAt allowInactive ',
							'policy change',
						)
					}
				}
			}
			return this.#permissions.applyChanges({ ...input, signal: this.#signal })
		})
	}

	clearSubjectPolicyDto(input: Input<'clearSubjectPolicyDto'>) {
		return this.#write(() => {
			fields(input, ' subjectKey expectedRevision ', 'clear subject policy')
			return this.#permissions.clearSubjectPolicy({ ...input, signal: this.#signal })
		})
	}

	clearScopePolicyDto(input: Input<'clearScopePolicyDto'>) {
		return this.#write(() => {
			fields(input, ' scopeId value expectedRevision ', 'clear scope policy')
			return this.#permissions.clearScopePolicy({
				scope: scopeResource(input),
				expectedRevision: input.expectedRevision,
				signal: this.#signal,
			})
		})
	}

	pruneExpiredDto(input: Input<'pruneExpiredDto'>) {
		return this.#write(() => {
			if (input !== undefined) fields(input, ' expectedRevision ', 'prune expired')
			return this.#permissions.pruneExpired({ ...input, signal: this.#signal })
		})
	}

	async #read<T>(operation: () => T | Promise<T>): Promise<T> {
		this.#signal.throwIfAborted()
		const value = await operation()
		this.#signal.throwIfAborted()
		assertWorkbenchPortableValue(value, 'Permissions snapshot')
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
			: {
					ok: false,
					error: { code: 'forbidden', message: 'Current management session is read-only.' },
				}
		assertWorkbenchPortableValue(result, 'Permissions mutation result')
		return result
	}
}
