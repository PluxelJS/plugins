import type { Perm } from '@pluxel/services/permissions'
import type {
	PermissionScopeCandidate,
	PermissionScopeCandidateQuery,
	PermissionSubjectCandidate,
	PermissionSubjectCandidateQuery,
} from './contracts.ts'

export interface PermissionScopeWireFilter {
	readonly scopeId: string
	readonly value: string
}

export interface PermissionWireRequest {
	readonly subjectKey: string
	readonly scopes?: readonly Perm.ScopeResource[]
}

export type PermissionCandidateQuery =
	| (PermissionSubjectCandidateQuery & { readonly kind: 'subject' })
	| (PermissionScopeCandidateQuery & { readonly kind: 'scope' })

/** Scope candidates carry canonical codec text for the requested scope. */
export type PermissionCandidateDto =
	| (PermissionSubjectCandidate & { readonly kind: 'subject' })
	| (PermissionScopeCandidate<string> & { readonly kind: 'scope'; readonly scopeId: string })

export interface PermissionCandidates {
	readonly items: readonly PermissionCandidateDto[]
	/** Instructions for selecting a candidate for the requested action. */
	readonly hint?: string
}
