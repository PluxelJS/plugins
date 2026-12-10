import type { Perm } from '@pluxel/services/permissions'
import type { PluginDefinitionAddress } from '@pluxel/core'
import type {
	PermissionChangeOwner,
	PermissionGrant,
	PermissionMembership,
	PermissionOwner,
	PermissionRoleRef,
	PermissionScopeSelectorDto,
} from '../../contracts.ts'

export type EntitySelection =
	| { readonly kind: 'role'; readonly roleId: number }
	| { readonly kind: 'new-role'; readonly ref: string }
	| { readonly kind: 'subject'; readonly subjectKey: string }

export type RowStatus = 'clean' | 'added' | 'modified' | 'removed'

export interface StagedNewRole {
	readonly ref: string
	readonly name: string
	readonly rank: number | null
	readonly description: string | null
	readonly parents: readonly PermissionRoleRef[]
}

export interface StagedRoleUpdate {
	readonly name?: string
	readonly rank?: number | null
	readonly description?: string | null
}

export interface StagedGrantAdd {
	readonly localId: string
	readonly owner: PermissionChangeOwner
	readonly definition: PluginDefinitionAddress
	readonly pattern: string
	readonly selector: PermissionScopeSelectorDto
	readonly effect: Perm.ActionEffect
	readonly expiresAt: number | null
	readonly allowInactive?: boolean
}

export interface StagedGrantUpdate {
	readonly grantId: number
	readonly owner: PermissionOwner
	readonly definition: PluginDefinitionAddress
	readonly originalPattern: string
	readonly pattern?: string
	readonly selector?: PermissionScopeSelectorDto
	readonly effect?: Perm.ActionEffect
	readonly expiresAt?: number | null
	readonly allowInactive?: boolean
}

export interface StagedGrantRevoke {
	readonly grantId: number
	readonly owner: PermissionOwner
	readonly definition: PluginDefinitionAddress
	readonly pattern: string
	readonly selector: PermissionScopeSelectorDto
}

export interface StagedMembershipAdd {
	readonly localId: string
	readonly subjectKey: string
	readonly role: PermissionRoleRef
	readonly selector: PermissionScopeSelectorDto
	readonly expiresAt: number | null
}

export interface StagedMembershipUpdate {
	readonly membershipId: number
	readonly subjectKey: string
	readonly roleId: number
	readonly selector?: PermissionScopeSelectorDto
	readonly expiresAt?: number | null
}

export interface StagedMembershipRevoke {
	readonly membershipId: number
	readonly subjectKey: string
	readonly roleId: number
}

export interface StagingDraft {
	readonly nextSeq: number
	readonly createdRoles: Readonly<Record<string, StagedNewRole>>
	readonly updatedRoles: Readonly<Record<number, StagedRoleUpdate>>
	readonly deletedRoleIds: readonly number[]
	readonly roleParents: Readonly<Record<number, readonly PermissionRoleRef[]>>
	readonly addedGrants: readonly StagedGrantAdd[]
	readonly updatedGrants: Readonly<Record<number, StagedGrantUpdate>>
	readonly revokedGrants: Readonly<Record<number, StagedGrantRevoke>>
	readonly addedMemberships: readonly StagedMembershipAdd[]
	readonly updatedMemberships: Readonly<Record<number, StagedMembershipUpdate>>
	readonly revokedMemberships: Readonly<Record<number, StagedMembershipRevoke>>
}

export interface ProjectedRole {
	readonly ref: PermissionRoleRef
	readonly key: string
	readonly roleId: number | null
	readonly refId: string | null
	readonly name: string
	readonly rank: number | null
	readonly description: string | null
	readonly parents: readonly PermissionRoleRef[]
	readonly isBase: boolean
	readonly grantCount: number
	readonly memberCount: number
	readonly status: RowStatus
	readonly dirty: boolean
}

export interface ProjectedGrantRow {
	readonly rowKey: string
	readonly grantId: number | null
	readonly localId: string | null
	readonly owner: PermissionChangeOwner
	readonly definition: PluginDefinitionAddress
	readonly pattern: string
	readonly selector: PermissionScopeSelectorDto
	readonly effect: Perm.ActionEffect
	readonly expiresAt: number | null
	readonly allowInactive?: boolean
	readonly status: RowStatus
	readonly baseline?: PermissionGrant
}

export interface ProjectedMembershipRow {
	readonly rowKey: string
	readonly membershipId: number | null
	readonly localId: string | null
	readonly subjectKey: string
	readonly role: PermissionRoleRef
	readonly selector: PermissionScopeSelectorDto
	readonly expiresAt: number | null
	readonly status: RowStatus
	readonly baseline?: PermissionMembership
}

export interface StagedDiffItem {
	readonly id: string
	readonly kind: 'add' | 'update' | 'remove'
	readonly category: 'role' | 'parents' | 'grant' | 'membership'
	readonly targetLabel: string
	readonly summary: string
	readonly sortPlugin?: string
	readonly sortPattern?: string
	readonly undo: (draft: StagingDraft) => StagingDraft
}

export function createEmptyDraft(): StagingDraft {
	return {
		nextSeq: 1,
		createdRoles: {},
		updatedRoles: {},
		deletedRoleIds: [],
		roleParents: {},
		addedGrants: [],
		updatedGrants: {},
		revokedGrants: {},
		addedMemberships: [],
		updatedMemberships: {},
		revokedMemberships: {},
	}
}
