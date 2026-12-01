import type { PluginDefinitionAddress } from '@pluxel/core'
import type { Result } from '@pluxel/core/better-result'
import type { Perm, PermissionEngine } from '@pluxel/services/permissions'

export type PermissionEffect = 'allow' | 'deny'

export type PermissionAddress = PermissionEngine.Address

export interface PermissionAction extends PermissionAddress {
	readonly defaultEffect: PermissionEffect
	readonly description: string
}

export interface PermissionWireRequest {
	readonly subjectKey: string
	readonly scopes?: readonly Perm.ScopeResource[]
}

/** A local request built from transport data, with the caller's cancellation signal. */
export interface PermissionSubjectRequest extends PermissionWireRequest {
	readonly signal?: AbortSignal
	readonly context?: never
}

export type PermissionRequest =
	| PermissionSubjectRequest
	| {
			readonly context: Perm.Context
			readonly subjectKey?: never
			readonly scopes?: never
			readonly signal?: never
	  }

export type PermissionDecision =
	| { readonly allowed: true; readonly reason: 'super-subject' | 'rule' | 'default' }
	| {
			readonly allowed: false
			readonly reason: 'explicit-deny' | 'default-deny' | 'undeclared'
			/** Latest expiry of the winning denies, if all of them are temporary. */
			readonly until?: number
	  }

export interface ActiveRole {
	readonly roleId: number
	readonly rank: number | null
	/** Unix milliseconds, or null for a permanent membership. */
	readonly expiresAt: number | null
	readonly isBase: boolean
}

export interface PermissionSubjectRoleSummary {
	readonly policyRevision: number
	readonly catalogRevision: number
	readonly maxRank: number | null
	/** Earliest time-based expiry of either subject used in this summary, or null if neither expires. */
	readonly expiresAt: number | null
	readonly roles: readonly ActiveRole[]
	/** Present when the caller requested a rank comparison. */
	readonly outranks?: boolean
}

export interface PermissionStatus {
	readonly enforce: boolean
	readonly policyRevision: number
	readonly catalogRevision: number
}

export const BASE_ROLE_ID = 1

export interface PermissionRole {
	readonly roleId: number
	readonly name: string
	/** Null participates in the explicit rank-0 rule layer and confers no authority rank. */
	readonly rank: number | null
	readonly isBase: boolean
}

export type PermissionOwner =
	| { readonly kind: 'role'; readonly roleId: number; readonly subjectKey?: never }
	| { readonly kind: 'subject'; readonly subjectKey: string; readonly roleId?: never }

export interface SerializedScopeTerm {
	readonly key: string
	readonly values: readonly string[]
}

/** Canonical codec text, sorted by key and then by value. The empty list is global. */
export type SerializedScopeSelector = readonly SerializedScopeTerm[]
export type PermissionSelector = Perm.ScopeSelector | SerializedScopeSelector

export interface PermissionGrantKey {
	readonly owner: PermissionOwner
	readonly definition: PluginDefinitionAddress
	readonly pattern: string
	readonly selector?: PermissionSelector
}

export interface PermissionGrantInput extends PermissionGrantKey {
	/** Permit a valid pattern that currently matches no declared actions. @defaultValue false */
	readonly allowInactive?: boolean
	readonly effect: PermissionEffect
	/** Unix milliseconds. Omitted or null means permanent. */
	readonly expiresAt?: number | null
}

export interface PermissionMembershipKey {
	readonly subjectKey: string
	readonly roleId: number
	readonly selector?: PermissionSelector
}

export interface PermissionMembershipInput extends PermissionMembershipKey {
	/** Unix milliseconds. Omitted or null means permanent. */
	readonly expiresAt?: number | null
}

export type PolicyChange =
	| ({ readonly kind: 'set-grant' } & PermissionGrantInput)
	| { readonly kind: 'revoke-grant'; readonly grantId: number }
	| ({ readonly kind: 'revoke-grant-by-key' } & PermissionGrantKey)
	| ({ readonly kind: 'assign-role' } & PermissionMembershipInput)
	| { readonly kind: 'revoke-membership'; readonly membershipId: number }
	| ({ readonly kind: 'revoke-membership-by-key' } & PermissionMembershipKey)

export interface PermissionGrant extends Omit<
	PermissionGrantInput,
	'selector' | 'expiresAt' | 'allowInactive'
> {
	readonly grantId: number
	readonly selector: SerializedScopeSelector
	readonly expiresAt: number | null
}

export interface PermissionMembership extends Omit<
	PermissionMembershipInput,
	'selector' | 'expiresAt'
> {
	readonly membershipId: number
	readonly selector: SerializedScopeSelector
	readonly expiresAt: number | null
}

export type PermissionScopeResource = Perm.ScopeResource

export interface PermissionScope {
	readonly key: string
	readonly codec: 'stringId' | 'integerId' | 'bigintId'
}

export interface PermissionVersionedEdit {
	readonly expectedRevision: number
}

export interface PermissionEditReceipt {
	readonly policyRevision: number
}

export type PermissionEditError =
	| {
			readonly code: 'REVISION_CONFLICT'
			readonly message: string
			readonly currentRevision: number
	  }
	| { readonly code: 'INVALID_POLICY'; readonly message: string; readonly field: string }
	| { readonly code: 'COMMIT_UNKNOWN'; readonly message: string }

export type PermissionEditResult<T extends PermissionEditReceipt = PermissionEditReceipt> = Result<
	T,
	PermissionEditError
>

export interface PermissionPage<T> {
	readonly items: readonly T[]
	readonly nextCursor: string | null
}

export interface PermissionCatalogPage<T> extends PermissionPage<T> {
	readonly catalogRevision: number
}

export interface PermissionPolicyPage<T> extends PermissionPage<T> {
	readonly policyRevision: number
}

export interface PermissionActionQuery {
	readonly locale?: string
	readonly definition?: PluginDefinitionAddress
	readonly query?: string
	readonly cursor?: string
}

export interface PermissionGrantQuery {
	readonly owner?: PermissionOwner
	readonly definition?: PluginDefinitionAddress
	readonly effect?: PermissionEffect
	readonly patternPrefix?: string
	readonly cursor?: string
}

export interface PermissionRoleCreate extends PermissionVersionedEdit {
	readonly name: string
	/** Defaults to null. */
	readonly rank?: number | null
}

export interface PermissionRoleEdit extends PermissionVersionedEdit {
	readonly roleId: number
	readonly name?: string
	readonly rank?: number | null
}

export type PermissionScopeEntry =
	| { readonly kind: 'grant'; readonly grant: PermissionGrant }
	| { readonly kind: 'membership'; readonly membership: PermissionMembership }

export type PermissionTier = 'subject' | 'role' | 'base'

export interface PermissionRuleSource {
	readonly kind: 'grant'
	readonly tier: PermissionTier
	readonly grant: PermissionGrant
	readonly rank: number | null
	readonly membership?: PermissionMembership
}

export type PermissionTraceStep =
	| { readonly kind: 'catalog'; readonly active: boolean }
	| { readonly kind: 'super-subject'; readonly matched: boolean }
	| {
			readonly kind: 'tier'
			readonly tier: PermissionTier
			readonly rank: number | null
			readonly effect: PermissionEffect | 'unset'
	  }
	| { readonly kind: 'default'; readonly effect: PermissionEffect }
	| {
			readonly kind: 'membership'
			readonly membership: PermissionMembership
			readonly status: 'matched' | 'scope-mismatch' | 'unregistered-scope' | 'expired'
	  }
	| (PermissionRuleSource & {
			readonly status: 'matched' | 'shadowed' | 'scope-mismatch' | 'unregistered-scope' | 'expired'
	  })

export interface PermissionExplanation {
	/** Decision applied by business checks. */
	readonly allowed: boolean
	readonly enforced: boolean
	readonly policyRevision: number
	readonly catalogRevision: number
	readonly decision: PermissionDecision
	readonly source:
		| PermissionRuleSource
		| { readonly kind: 'undeclared' | 'super-subject' | 'default' }
	readonly steps: readonly PermissionTraceStep[]
	readonly truncated: boolean
	readonly maxRank: number | null
	readonly expiresAt: number | null
}
