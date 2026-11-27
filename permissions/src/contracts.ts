import type { PluginDefinitionAddress } from '@pluxel/core'
import type { Result } from '@pluxel/core/better-result'

export type PermissionEffect = 'allow' | 'deny'

declare const permissionHandle: unique symbol

/** A declaration owned by one plugin generation. Keep it with the declaring plugin. */
export interface PermissionHandle {
	readonly [permissionHandle]: true
}

export interface PermissionRequest {
	readonly subjectKey: string
	/** Omit for a global check. A supplied key must be non-empty. */
	readonly scopeKey?: string | undefined
	/** Cancels this caller's wait. Other requests can still use the same load. */
	readonly signal?: AbortSignal | undefined
}

export interface PermissionAddress {
	readonly definition: PluginDefinitionAddress
	readonly action: string
}

export interface PermissionAction extends PermissionAddress {
	readonly defaultEffect: PermissionEffect
}

export type PermissionRuleOwner =
	| { readonly kind: 'group'; readonly groupId: number; readonly subjectKey?: never }
	| { readonly kind: 'subject'; readonly subjectKey: string; readonly groupId?: never }

export interface PermissionRuleKey {
	readonly definition: PluginDefinitionAddress
	readonly pattern: string
	readonly scopeKey?: string | undefined
}

export interface PermissionRule extends PermissionRuleKey {
	readonly owner: PermissionRuleOwner
	readonly effect: PermissionEffect
}

export type PermissionRuleChange =
	| (PermissionRuleKey & { readonly kind: 'set'; readonly effect: PermissionEffect })
	| (PermissionRuleKey & { readonly kind: 'revoke'; readonly effect?: never })

export interface PermissionGroup {
	readonly groupId: number
	readonly name: string
	readonly rank: number
	readonly parentGroupId: number | null
	readonly isDefault: boolean
}

export interface PermissionMembership {
	readonly groupId: number
	readonly subjectKey: string
	readonly scopeKey?: string | undefined
}

export interface PermissionPage<T> {
	readonly items: readonly T[]
	readonly nextCursor: string | null
	readonly policyRevision: number
}

export interface PermissionActionPage {
	readonly items: readonly PermissionAction[]
	readonly nextCursor: string | null
	readonly catalogRevision: number
}

export interface PermissionActionQuery {
	readonly definition?: PluginDefinitionAddress
	readonly query?: string
	readonly cursor?: string
}

export interface PermissionRuleQuery {
	readonly owner: PermissionRuleOwner
	readonly definition?: PluginDefinitionAddress
	/** Omit to include all scopes. Null selects global rules only. */
	readonly scopeKey?: string | null
	readonly patternPrefix?: string
	readonly effect?: PermissionEffect
	readonly cursor?: string
}

export interface PermissionVersionedEdit {
	readonly expectedRevision: number
}

export interface PermissionGroupEdit extends PermissionVersionedEdit {
	readonly groupId: number
	readonly name?: string
	/** Omit to retain the existing parent. Null removes the parent. */
	readonly parentGroupId?: number | null
	readonly rank?: number
}

export interface PermissionGroupCreate extends PermissionVersionedEdit {
	readonly name: string
	readonly parentGroupId?: number | null
	readonly rank?: number
}

export interface PermissionGroupBinding extends PermissionVersionedEdit, PermissionMembership {}

export type PermissionEditError =
	| {
			readonly code: 'REVISION_CONFLICT'
			readonly currentRevision: number
			readonly message: string
	  }
	| { readonly code: 'INVALID_POLICY'; readonly field: string; readonly message: string }
	| { readonly code: 'COMMIT_UNKNOWN'; readonly message: string }

export interface PermissionEditReceipt {
	readonly policyRevision: number
}

export type PermissionEditResult<T extends PermissionEditReceipt = PermissionEditReceipt> = Result<
	T,
	PermissionEditError
>

export interface PermissionGroupSource {
	readonly groupId: number
	readonly rank: number
	readonly bindingScopeKey?: string | undefined
	readonly implicit: boolean
}

export type PermissionDecisionSource =
	| { readonly kind: 'subject-rule'; readonly rule: PermissionRule }
	| {
			readonly kind: 'group-rule'
			readonly rule: PermissionRule
			readonly group: PermissionGroupSource
			/** The checked group followed by its ancestors up to the rule's owner. */
			readonly inheritance: readonly number[]
	  }
	| { readonly kind: 'declared-default' }
	| { readonly kind: 'undeclared-action' }

export type PermissionDecisionStep =
	| { readonly kind: 'subject'; readonly outcome: PermissionEffect | 'unset' }
	| {
			readonly kind: 'group'
			readonly group: PermissionGroupSource
			readonly outcome: PermissionEffect | 'unset' | 'not-checked'
	  }

export interface PermissionExplanation {
	readonly effect: PermissionEffect
	readonly policyRevision: number
	readonly catalogRevision: number
	readonly source: PermissionDecisionSource
	readonly steps: readonly PermissionDecisionStep[]
	readonly truncated: boolean
}
