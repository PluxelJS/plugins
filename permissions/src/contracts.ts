import type { PluginDefinitionAddress, PluginDefinitionTarget } from '@pluxel/core'
import type { Result } from '@pluxel/core/better-result'
import type { Perm, PermissionEngine } from '@pluxel/services/permissions'
import type { WorkbenchPrincipal } from '@pluxel/workbench'
import type { PermissionScopeWireFilter } from './workbench-contract.ts'

export type PermissionActionAddress = PermissionEngine.Address

export interface PermissionCatalogAction extends PermissionActionAddress {
	readonly defaultEffect: Perm.ActionEffect
	readonly label?: string
	readonly description: string
	/** Canonical scopeIds (formatPermissionScopeId) declared for this action. */
	readonly scopes?: readonly string[]
}

export type PermissionScopeInput = Perm.ScopeResource | Perm.ScopeEntry

export type PermissionScopeFilter =
	| {
			readonly scope: Perm.ScopeEntry
			readonly scopeId?: never
			readonly definition?: never
			readonly key?: never
			readonly value?: never
	  }
	| (PermissionScopeWireFilter & {
			readonly scope?: never
			readonly definition?: never
			readonly key?: never
	  })
	| (Perm.ScopeResource & {
			readonly scope?: never
			readonly scopeId?: never
	  })

/** A local request built from transport data or static scope entries, with the caller's cancellation signal. */
export interface PermissionSubjectRequest {
	readonly subjectKey: string
	readonly scopes?: readonly PermissionScopeInput[]
	readonly signal?: AbortSignal
}

/** Unified caller identity input accepted by local decision and inspection APIs. */
export type PermissionContextInput = Perm.Context | PermissionSubjectRequest

/** Plugin filter accepted by local query APIs (Plugin class, ref, target, address, or static declaration). */
export type PermissionPluginFilter = PluginDefinitionTarget | Perm.PluginDeclaration<any, any>

export type PermissionDecision =
	| { readonly allowed: true; readonly reason: 'rule' | 'default' }
	| {
			readonly allowed: false
			readonly reason: 'explicit_deny' | 'default_deny' | 'undeclared'
			/** Latest expiry of the winning denies, if all of them are temporary. */
			readonly until?: number
	  }

export interface PermissionActiveRole {
	readonly roleId: number
	readonly rank: number | null
	/** Unix milliseconds, or null for a permanent membership. */
	readonly expiresAt: number | null
	readonly isBase: boolean
	/** Present when this role was activated via inheritance from a direct membership. */
	readonly inheritedFromRoleId?: number
}

export interface PermissionSubjectRoleSummary {
	readonly policyRevision: number
	readonly catalogRevision: number
	readonly maxRank: number | null
	/** Earliest time-based expiry of either subject used in this summary, or null if neither expires. */
	readonly expiresAt: number | null
	readonly roles: readonly PermissionActiveRole[]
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
	readonly description: string | null
	/** Direct parent role IDs in ascending order. Always empty for the base role. */
	readonly parentIds: readonly number[]
	readonly isBase: boolean
}

export type PermissionOwner =
	| { readonly kind: 'role'; readonly roleId: number; readonly subjectKey?: never }
	| { readonly kind: 'subject'; readonly subjectKey: string; readonly roleId?: never }

export type PermissionChangeOwner =
	| PermissionOwner
	| {
			readonly kind: 'new-role'
			readonly ref: string
			readonly roleId?: never
			readonly subjectKey?: never
	  }

export type PermissionRoleRef =
	| { readonly kind: 'role'; readonly roleId: number; readonly ref?: never }
	| { readonly kind: 'new-role'; readonly ref: string; readonly roleId?: never }

export type PermissionScopeTermDto = PermissionEngine.ScopeSelectorDto[number]

/** Canonical codec text, sorted by canonical scopeId and then by value. The empty list is global. */
export type PermissionScopeSelectorDto = PermissionEngine.ScopeSelectorDto
export type PermissionSelector = Perm.ScopeSelector | PermissionScopeSelectorDto

export const ALL_PERMISSIONS_DEFINITION = '*' as const

export type PermissionGrantDefinition = PluginDefinitionAddress | typeof ALL_PERMISSIONS_DEFINITION

export interface PermissionPatternAddress {
	readonly definition: PluginDefinitionAddress
	readonly pattern: string
}

export interface PermissionGlobalWildcardTarget {
	readonly definition: typeof ALL_PERMISSIONS_DEFINITION
	readonly pattern: '*'
}

export const ALL_PERMISSIONS_TARGET: PermissionGlobalWildcardTarget = Object.freeze({
	definition: ALL_PERMISSIONS_DEFINITION,
	pattern: '*',
})

export type PermissionGrantTarget =
	| Perm.Action
	| Perm.ActionPattern
	| PermissionPatternAddress
	| PermissionGlobalWildcardTarget

export interface PermissionGrantKey {
	readonly owner: PermissionOwner
	readonly target: PermissionGrantTarget
	readonly selector?: PermissionSelector
}

export type PermissionGrantInput = PermissionGrantKey & {
	/** Permit a valid pattern that currently matches no declared actions. @defaultValue false */
	readonly allowInactive?: boolean
	readonly effect: Perm.ActionEffect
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

export interface PermissionGrantChangeInput {
	readonly owner: PermissionChangeOwner
	readonly target: PermissionGrantTarget
	readonly selector?: PermissionSelector
	/** Permit a valid pattern that currently matches no declared actions. @defaultValue false */
	readonly allowInactive?: boolean
	readonly effect: Perm.ActionEffect
	/** Unix milliseconds. Omitted or null means permanent. */
	readonly expiresAt?: number | null
}

type PermissionGrantUpdateTarget =
	| { readonly pattern?: string; readonly target?: never }
	| { readonly target?: PermissionGrantTarget; readonly pattern?: never }

export type PermissionGrantUpdateInput = PermissionGrantUpdateTarget & {
	readonly grantId: number
	readonly selector?: PermissionSelector
	readonly effect?: Perm.ActionEffect
	/** Unix milliseconds. Omitted leaves expiry unchanged; null makes the grant permanent. */
	readonly expiresAt?: number | null
	/** Permit a valid pattern that currently matches no declared actions. @defaultValue false */
	readonly allowInactive?: boolean
}

export interface PermissionMembershipChangeInput extends Omit<PermissionMembershipInput, 'roleId'> {
	readonly role: PermissionRoleRef
}

export interface PermissionMembershipUpdateInput {
	readonly membershipId: number
	readonly selector?: PermissionSelector
	/** Unix milliseconds. Omitted leaves expiry unchanged; null makes the membership permanent. */
	readonly expiresAt?: number | null
}

export type PermissionPolicyChange =
	| ({ readonly kind: 'set-grant' } & PermissionGrantChangeInput)
	| ({ readonly kind: 'update-grant' } & PermissionGrantUpdateInput)
	| { readonly kind: 'revoke-grant'; readonly grantId: number }
	| ({ readonly kind: 'revoke-grant-by-key' } & PermissionGrantKey)
	| ({ readonly kind: 'set-membership' } & PermissionMembershipChangeInput)
	| ({ readonly kind: 'update-membership' } & PermissionMembershipUpdateInput)
	| { readonly kind: 'revoke-membership'; readonly membershipId: number }
	| ({ readonly kind: 'revoke-membership-by-key' } & PermissionMembershipKey)
	| {
			readonly kind: 'create-role'
			readonly ref?: string
			readonly name: string
			readonly rank?: number | null
			readonly description?: string | null
			readonly parents?: readonly PermissionRoleRef[]
	  }
	| {
			readonly kind: 'update-role'
			readonly roleId: number
			readonly name?: string
			readonly rank?: number | null
			readonly description?: string | null
	  }
	| { readonly kind: 'delete-role'; readonly roleId: number }
	| {
			readonly kind: 'set-role-parents'
			readonly role: PermissionRoleRef
			readonly parents: readonly PermissionRoleRef[]
	  }

export type PermissionGrant = {
	readonly grantId: number
	readonly owner: PermissionOwner
	readonly selector: PermissionScopeSelectorDto
	readonly effect: Perm.ActionEffect
	readonly expiresAt: number | null
} & (PermissionPatternAddress | PermissionGlobalWildcardTarget)

export interface PermissionMembership extends Omit<
	PermissionMembershipInput,
	'selector' | 'expiresAt'
> {
	readonly membershipId: number
	readonly selector: PermissionScopeSelectorDto
	readonly expiresAt: number | null
}

type PermissionCandidateBaseQuery = Readonly<{
	query: string
	limit: number
	/** Requested display language, resolved by the candidate source. */
	locale?: string
	action?: PermissionActionAddress
	scopes?: readonly Perm.ScopeResource[]
}>

export type PermissionSubjectCandidateQuery = PermissionCandidateBaseQuery

export type PermissionScopeCandidateQuery = PermissionCandidateBaseQuery &
	Readonly<{ scopeId: string }>

export type PermissionCandidateSearchContext = Readonly<{
	principal: WorkbenchPrincipal
	signal: AbortSignal
}>

interface CandidateText {
	readonly label: string
	readonly description?: string
}

export interface PermissionSubjectCandidate extends CandidateText {
	readonly subjectKey: string
	readonly value?: never
}

export interface PermissionScopeCandidate<
	Value extends Perm.ScopeValue = Perm.ScopeValue,
> extends CandidateText {
	/** Typed scope value, encoded by the registered scope codec. */
	readonly value: Value
	readonly subjectKey?: never
}

export interface PermissionSubjectCandidateResult {
	readonly items: readonly PermissionSubjectCandidate[]
	/** Instructions for selecting a candidate for the requested action. */
	readonly hint?: string
}

export interface PermissionScopeCandidateResult<Value extends Perm.ScopeValue = Perm.ScopeValue> {
	readonly items: readonly PermissionScopeCandidate<Value>[]
	/** Instructions for selecting a candidate for the requested action. */
	readonly hint?: string
}

/** A subject candidate provider scoped to one authenticated management principal. */
export type PermissionSubjectCandidateSearch = (
	query: PermissionSubjectCandidateQuery,
	context: PermissionCandidateSearchContext,
) => PermissionSubjectCandidateResult | Promise<PermissionSubjectCandidateResult>

/** A typed scope candidate provider routed only for its registered scope. */
export type PermissionScopeCandidateSearch<Value extends Perm.ScopeValue = Perm.ScopeValue> = (
	query: PermissionScopeCandidateQuery,
	context: PermissionCandidateSearchContext,
) => PermissionScopeCandidateResult<Value> | Promise<PermissionScopeCandidateResult<Value>>

export interface PermissionScopeCandidateRegistration<
	Value extends Perm.ScopeValue = Perm.ScopeValue,
> {
	readonly scope: Perm.Scope<Value>
	readonly search: PermissionScopeCandidateSearch<Value>
}

/** Candidate provider registration routed by subject and/or scopeId. */
export interface PermissionCandidateProvider {
	readonly subjects?: PermissionSubjectCandidateSearch
	readonly scopes?: readonly PermissionScopeCandidateRegistration<any>[]
}

/** Disposable handle returned by registerCandidates; callable directly or via `using`. */
export type PermissionCandidateHandle = (() => void) & Disposable

export interface PermissionScope {
	readonly scopeId: string
	readonly definition?: PluginDefinitionAddress
	readonly key: string
	readonly codec: PermissionEngine.ScopeCodecName
	readonly label?: string
	readonly description?: string
}

export interface PermissionVersionedEdit {
	readonly expectedRevision: number
	/** Cancels waiting in the write queue before the atomic database batch starts. */
	readonly signal?: AbortSignal
}

export interface PermissionEditReceipt {
	readonly policyRevision: number
}

export interface PermissionApplyReceipt extends PermissionEditReceipt {
	readonly createdRoles?: Readonly<Record<string, number>>
}

export type PermissionEditError =
	| {
			readonly code: 'revision_conflict'
			readonly message: string
			readonly currentRevision: number
	  }
	| { readonly code: 'invalid_policy'; readonly message: string; readonly field: string }
	| { readonly code: 'commit_unknown'; readonly message: string }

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
	readonly plugin?: PermissionPluginFilter
	readonly query?: string
	readonly cursor?: string
	/** Optional page size (`1..500`, defaults to `50`). */
	readonly limit?: number
}

export interface PermissionGrantQuery {
	readonly owner?: PermissionOwner
	readonly plugin?: PermissionPluginFilter
	readonly effect?: Perm.ActionEffect
	readonly patternPrefix?: string
	readonly cursor?: string
	readonly signal?: AbortSignal
}

export interface PermissionRoleCreateInput {
	readonly name: string
	/** Defaults to null. */
	readonly rank?: number | null
	readonly description?: string | null
	readonly parentIds?: readonly number[]
}

export interface PermissionRoleUpdateInput {
	readonly roleId: number
	readonly name?: string
	readonly rank?: number | null
	readonly description?: string | null
}

export interface PermissionRoleParentsInput {
	readonly roleId: number
	readonly parentIds: readonly number[]
}

export interface PermissionPolicySubject {
	readonly subjectKey: string
	readonly grantCount: number
	readonly roleIds: readonly number[]
}

export interface PermissionPolicySubjectQuery {
	readonly query?: string
	readonly roleId?: number
	readonly cursor?: string
	readonly signal?: AbortSignal
}

export interface PermissionRoleOverview extends PermissionRole {
	readonly grantCount: number
	readonly memberCount: number
}

export interface PermissionWorkspaceOverview {
	readonly status: PermissionStatus
	readonly roles: readonly PermissionRoleOverview[]
	readonly scopes: readonly PermissionScope[]
}

export interface PermissionInheritedGrant {
	readonly grant: PermissionGrant
	readonly fromRoleId: number
	readonly viaRoleId: number
}

export interface PermissionOwnerPolicy {
	readonly policyRevision: number
	readonly owner: PermissionOwner
	readonly role?: PermissionRole
	readonly directGrants: readonly PermissionGrant[]
	readonly inheritedGrants: readonly PermissionInheritedGrant[]
	readonly memberships: readonly PermissionMembership[]
	readonly childRoleIds: readonly number[]
	readonly truncated: boolean
}

export interface PermissionBatchExplainResult {
	readonly policyRevision: number
	readonly catalogRevision: number
	readonly results: readonly PermissionExplanation[]
}

export type PermissionScopedPolicyEntry =
	| { readonly kind: 'grant'; readonly grant: PermissionGrant }
	| { readonly kind: 'membership'; readonly membership: PermissionMembership }

export type PermissionTier = 'subject' | 'role' | 'base'

export interface PermissionRuleSource {
	readonly kind: 'grant'
	readonly tier: PermissionTier
	readonly grant: PermissionGrant
	readonly rank: number | null
	readonly membership?: PermissionMembership
	/** Present when this role grant was inherited via a direct membership to a child role. */
	readonly inheritedFromRoleId?: number
}

export type PermissionTraceStep =
	| { readonly kind: 'catalog'; readonly active: boolean }
	| {
			readonly kind: 'tier'
			readonly tier: PermissionTier
			readonly rank: number | null
			readonly effect: Perm.ActionEffect | 'unset'
	  }
	| { readonly kind: 'default'; readonly effect: Perm.ActionEffect }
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
	readonly source: PermissionRuleSource | { readonly kind: 'undeclared' | 'default' }
	readonly steps: readonly PermissionTraceStep[]
	readonly truncated: boolean
	readonly maxRank: number | null
	readonly expiresAt: number | null
}
