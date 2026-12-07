import type { PluginDefinitionAddress } from '@pluxel/core'
import type { Result } from '@pluxel/core/better-result'
import type {
	ActionDef,
	ActionPatternDef,
	Perm,
	PermissionEngine,
	ScopeCodecName,
} from '@pluxel/services/permissions'
import type { WorkbenchPrincipal } from '@pluxel/workbench'

export type PermissionEffect = 'allow' | 'deny'

export type PermissionAddress = PermissionEngine.Address

export type PermissionActionTarget =
	| {
			readonly action: ActionDef
			readonly definition?: never
	  }
	| {
			readonly definition: PluginDefinitionAddress
			readonly action: string
	  }

export interface PermissionAction extends PermissionAddress {
	readonly defaultEffect: PermissionEffect
	readonly description: string
	/** Canonical scopeIds (formatScopeId) declared for this action. */
	readonly scopes?: readonly string[]
}

export type PermissionScopeResource = Perm.ScopeResource
export type PermissionScopeInput = PermissionScopeResource | Perm.ScopeEntry

export type PermissionScopeWireFilter =
	| {
			readonly scopeId: string
			readonly value: string
			readonly definition?: never
			readonly key?: never
	  }
	| {
			readonly scopeId?: never
			readonly definition?: PluginDefinitionAddress
			readonly key: string
			readonly value: string
	  }

export type PermissionScopeFilter =
	| {
			readonly scope: Perm.ScopeEntry
			readonly scopeId?: never
			readonly definition?: never
			readonly key?: never
			readonly value?: never
	  }
	| (PermissionScopeWireFilter & { readonly scope?: never })

export interface PermissionWireRequest {
	readonly subjectKey: string
	readonly scopes?: readonly PermissionScopeResource[]
}

/** A local request built from transport data or static scope entries, with the caller's cancellation signal. */
export interface PermissionSubjectRequest {
	readonly subjectKey: string
	readonly scopes?: readonly PermissionScopeInput[]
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
	/** Present when this role was activated via inheritance from a direct membership. */
	readonly inheritedFromRoleId?: number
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

export type PolicyRoleRef =
	| { readonly kind: 'role'; readonly roleId: number; readonly ref?: never }
	| { readonly kind: 'new-role'; readonly ref: string; readonly roleId?: never }

export type SerializedScopeTerm = PermissionEngine.ScopeSelectorDto[number]

/** Canonical codec text, sorted by canonical scopeId and then by value. The empty list is global. */
export type SerializedScopeSelector = PermissionEngine.ScopeSelectorDto
export type PermissionSelector = Perm.ScopeSelector | SerializedScopeSelector

export type PermissionGrantTargetDef = ActionDef | ActionPatternDef

export type PermissionGrantTarget =
	| {
			readonly target: PermissionGrantTargetDef
			readonly definition?: never
			readonly pattern?: never
	  }
	| {
			readonly target?: never
			readonly definition: PluginDefinitionAddress
			readonly pattern: string
	  }

export type PermissionGrantKey = {
	readonly owner: PermissionOwner
	readonly selector?: PermissionSelector
} & PermissionGrantTarget

export type PermissionGrantInput = PermissionGrantKey & {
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

export type PermissionGrantChangeInput = {
	readonly owner: PermissionChangeOwner
	readonly selector?: PermissionSelector
	/** Permit a valid pattern that currently matches no declared actions. @defaultValue false */
	readonly allowInactive?: boolean
	readonly effect: PermissionEffect
	/** Unix milliseconds. Omitted or null means permanent. */
	readonly expiresAt?: number | null
} & PermissionGrantTarget

export interface PermissionGrantUpdateInput {
	readonly grantId: number
	readonly pattern?: string
	readonly selector?: PermissionSelector
	readonly effect?: PermissionEffect
	/** Unix milliseconds. Omitted leaves expiry unchanged; null makes the grant permanent. */
	readonly expiresAt?: number | null
	/** Permit a valid pattern that currently matches no declared actions. @defaultValue false */
	readonly allowInactive?: boolean
}

export type PermissionMembershipChangeInput =
	| {
			readonly subjectKey: string
			readonly roleId: number
			readonly roleRef?: never
			readonly selector?: PermissionSelector
			/** Unix milliseconds. Omitted or null means permanent. */
			readonly expiresAt?: number | null
	  }
	| {
			readonly subjectKey: string
			readonly roleRef: string
			readonly roleId?: never
			readonly selector?: PermissionSelector
			/** Unix milliseconds. Omitted or null means permanent. */
			readonly expiresAt?: number | null
	  }

export interface PermissionMembershipUpdateInput {
	readonly membershipId: number
	readonly selector?: PermissionSelector
	/** Unix milliseconds. Omitted leaves expiry unchanged; null makes the membership permanent. */
	readonly expiresAt?: number | null
}

export type PolicyChange =
	| ({ readonly kind: 'set-grant' } & PermissionGrantChangeInput)
	| ({ readonly kind: 'update-grant' } & PermissionGrantUpdateInput)
	| { readonly kind: 'revoke-grant'; readonly grantId: number }
	| ({ readonly kind: 'revoke-grant-by-key' } & PermissionGrantKey)
	| ({ readonly kind: 'assign-role' } & PermissionMembershipChangeInput)
	| ({ readonly kind: 'update-membership' } & PermissionMembershipUpdateInput)
	| { readonly kind: 'revoke-membership'; readonly membershipId: number }
	| ({ readonly kind: 'revoke-membership-by-key' } & PermissionMembershipKey)
	| {
			readonly kind: 'create-role'
			readonly ref?: string
			readonly name: string
			readonly rank?: number | null
			readonly description?: string | null
			readonly parents?: readonly PolicyRoleRef[]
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
			readonly role: PolicyRoleRef
			readonly parents: readonly PolicyRoleRef[]
	  }

export interface PermissionGrant {
	readonly grantId: number
	readonly owner: PermissionOwner
	readonly definition: PluginDefinitionAddress
	readonly pattern: string
	readonly selector: SerializedScopeSelector
	readonly effect: PermissionEffect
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

type PermissionCandidateBaseQuery = Readonly<{
	query: string
	limit: number
	action?: PermissionAddress
	scopes?: readonly PermissionScopeResource[]
}>

/** Search input accepted by Workbench RPC and candidate search APIs. */
export type PermissionCandidateSearchInput = PermissionCandidateBaseQuery &
	(
		| Readonly<{ kind: 'subject' }>
		| Readonly<{ kind: 'scope'; scopeId: string; definition?: never; key?: never }>
		| Readonly<{
				kind: 'scope'
				scopeId?: never
				definition?: PluginDefinitionAddress
				key: string
		  }>
	)

/** Canonical search query delivered to registered candidate sources. */
export type PermissionCandidateQuery = PermissionCandidateBaseQuery &
	(
		| Readonly<{ kind: 'subject' }>
		| Readonly<{
				kind: 'scope'
				scopeId: string
				definition?: PluginDefinitionAddress
				key: string
		  }>
	)

export type PermissionCandidate = Readonly<{ label: string; description?: string }> &
	(
		| Readonly<{ kind: 'subject'; subjectKey: string }>
		| Readonly<{
				kind: 'scope'
				definition?: PluginDefinitionAddress
				key: string
				value: string
		  }>
	)

export interface PermissionCandidates {
	readonly items: readonly PermissionCandidate[]
	/** Instructions for selecting a candidate for the requested action. */
	readonly hint?: string
}

/** A source projects only the candidates visible to this management principal. */
export type PermissionCandidateSource = (
	query: PermissionCandidateQuery,
	context: Readonly<{ principal: WorkbenchPrincipal; signal: AbortSignal }>,
) => PermissionCandidates | Promise<PermissionCandidates>

export interface PermissionScope {
	readonly scopeId: string
	readonly definition?: PluginDefinitionAddress
	readonly key: string
	readonly codec: ScopeCodecName
	readonly label?: string
	readonly description?: string
}

export interface PermissionVersionedEdit {
	readonly expectedRevision: number
}

export interface PermissionEditReceipt {
	readonly policyRevision: number
}

export interface PermissionApplyReceipt extends PermissionEditReceipt {
	readonly createdRoles?: Readonly<Record<string, number>>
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
	/** Optional page size (`1..500`, defaults to `50`). */
	readonly limit?: number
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
	readonly description?: string | null
	readonly parentIds?: readonly number[]
}

export interface PermissionRoleEdit extends PermissionVersionedEdit {
	readonly roleId: number
	readonly name?: string
	readonly rank?: number | null
	readonly description?: string | null
}

export interface PermissionRoleParentsEdit extends PermissionVersionedEdit {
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
	readonly isSuperSubject?: boolean
	readonly directGrants: readonly PermissionGrant[]
	readonly inheritedGrants: readonly PermissionInheritedGrant[]
	readonly memberships: readonly PermissionMembership[]
	readonly childRoleIds: readonly number[]
	readonly truncated: boolean
}

export type PermissionBatchExplainInput = PermissionRequest & {
	readonly actions: readonly (PermissionActionTarget | ActionDef)[]
}

export interface PermissionBatchExplainResult {
	readonly policyRevision: number
	readonly catalogRevision: number
	readonly results: readonly PermissionExplanation[]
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
	/** Present when this role grant was inherited via a direct membership to a child role. */
	readonly inheritedFromRoleId?: number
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
