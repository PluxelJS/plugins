import { parsePluginDefinitionReference } from '@pluxel/core'
import { PermissionEngineError, type PermissionEngine } from '@pluxel/services/permissions'
import { patternsOf, type ActionSlot } from './catalog.ts'
import { expiry, specificity } from './compiler.ts'
import {
	BASE_ROLE_ID,
	type PermissionAction,
	type PermissionDecision,
	type PermissionEffect,
	type PermissionExplanation,
	type PermissionGrant,
	type PermissionMembership,
	type PermissionRuleSource,
	type PermissionTier,
	type PermissionSubjectRoleSummary,
	type PermissionTraceStep,
} from './contracts.ts'
import { AccessView } from './evaluator.ts'
import { isWellFormedText } from './input.ts'
import {
	chunks,
	roleOwner,
	subjectOwner,
	type StoredGrant,
	type StoredMembership,
} from './policy-store.ts'
import type { PermissionRuntime, PolicySnapshot, RequestKeys } from './runtime.ts'
import { compileSelector, matchesScope, storedSelector } from './scope.ts'

const TRACE_LIMIT = 32

export function publicAction(
	{ definition, definitionKey, action, defaultEffect, description }: ActionSlot,
	locale: string | undefined,
): PermissionAction {
	try {
		const text = typeof description === 'string' ? description : description(locale)
		if (!isWellFormedText(text))
			throw new TypeError('Expected a non-empty, well-formed description')
		return {
			definition: structuredClone(definition),
			action,
			defaultEffect,
			description: text,
		}
	} catch (cause) {
		throw new TypeError(
			`Could not describe permission ${definitionKey} ${action} for locale ${JSON.stringify(locale ?? 'default')}`,
			{ cause },
		)
	}
}

export function publicGrant(row: StoredGrant): PermissionGrant {
	return {
		grantId: row.grantId,
		owner:
			row.ownerKind === 'role'
				? { kind: 'role', roleId: Number(row.ownerId) }
				: { kind: 'subject', subjectKey: row.ownerId },
		definition: parsePluginDefinitionReference(row.definitionKey),
		pattern: row.pattern,
		selector: storedSelector(row.selectorJson),
		effect: row.effect,
		expiresAt: row.expiresAt,
	}
}

export function publicMembership(row: StoredMembership): PermissionMembership {
	return {
		membershipId: row.membershipId,
		subjectKey: row.subjectKey,
		roleId: row.roleId,
		selector: storedSelector(row.selectorJson),
		expiresAt: row.expiresAt,
	}
}

export function effectivePermissions(
	runtime: PermissionRuntime,
	request: RequestKeys,
	definition: string | undefined,
	locale: string | undefined,
) {
	const binding = runtime.bind(request)
	function describe(view: AccessView) {
		const words = view.allowedWords()
		const result: PermissionAction[] = []
		for (const action of runtime.catalog.entries(definition)) {
			if (!words || (words[action.word]! & action.bit) !== 0)
				result.push(publicAction(action, locale))
		}
		return result
	}
	return binding instanceof Promise ? binding.then(describe) : describe(binding)
}

export async function subjectRoleSummary(
	runtime: PermissionRuntime,
	request: RequestKeys,
	comparison: RequestKeys | { readonly rank: number | null } | undefined,
): Promise<PermissionSubjectRoleSummary> {
	for (let attempt = 0; attempt < 3; attempt++) {
		const [actual, target] = await Promise.all([
			runtime.bind(request),
			comparison && 'event' in comparison ? runtime.bind(comparison) : comparison,
		])
		request.signal?.throwIfAborted()
		if (comparison && 'event' in comparison) comparison.signal?.throwIfAborted()
		if (!actual.isFresh || (target instanceof AccessView && !target.isFresh)) continue
		return {
			policyRevision: actual.policyRevision,
			catalogRevision: actual.catalogRevision,
			maxRank: actual.maxRank(),
			expiresAt: actual.expiresAt,
			roles: actual.roles(),
			...(target && { outranks: actual.outranks(target) }),
		}
	}
	throw new PermissionEngineError(
		'POLICY_BUSY',
		'Permissions policy changed repeatedly during subject comparison',
	)
}

interface Source {
	readonly row: StoredGrant
	readonly tier: PermissionTier
	readonly rank: number | null
	readonly membership?: StoredMembership
}

type ScopeStatus = 'matched' | 'scope-mismatch' | 'unregistered-scope' | 'expired'

function status(
	row: StoredGrant | StoredMembership,
	scopes: PermissionEngine.Scopes,
	request: RequestKeys,
	now: number,
): ScopeStatus {
	const selector = compileSelector(scopes, storedSelector(row.selectorJson))
	if (!selector) return 'unregistered-scope'
	if (expiry(row.expiresAt) <= now) return 'expired'
	return matchesScope(selector, request.context) ? 'matched' : 'scope-mismatch'
}

function sourceDto(source: Source): PermissionRuleSource {
	return {
		kind: 'grant',
		tier: source.tier,
		grant: publicGrant(source.row),
		rank: source.rank,
		...(source.membership ? { membership: publicMembership(source.membership) } : {}),
	}
}

function until(source: Source): number {
	return Math.min(expiry(source.row.expiresAt), expiry(source.membership?.expiresAt ?? null))
}

function tierWinner(sources: readonly Source[]): Source | undefined {
	let winner: Source | undefined
	for (const source of sources) {
		if (
			!winner ||
			(source.row.effect === 'deny' && winner.row.effect === 'allow') ||
			(source.row.effect === winner.row.effect &&
				(until(source) > until(winner) ||
					(until(source) === until(winner) && source.row.grantId < winner.row.grantId)))
		)
			winner = source
	}
	return winner
}

function collectActive(
	memberships: readonly StoredMembership[],
	snapshot: PolicySnapshot,
	scopes: PermissionEngine.Scopes,
	request: RequestKeys,
	now: number,
): Map<number, StoredMembership> {
	const active = new Map<number, StoredMembership>()
	for (const row of memberships) {
		if (!snapshot.roles.has(row.roleId) || status(row, scopes, request, now) !== 'matched') continue
		const previous = active.get(row.roleId)
		if (
			!previous ||
			expiry(row.expiresAt) > expiry(previous.expiresAt) ||
			(row.expiresAt === previous.expiresAt && row.membershipId < previous.membershipId)
		) {
			active.set(row.roleId, row)
		}
	}
	return active
}

export function explain(
	runtime: PermissionRuntime,
	definitionKey: string,
	name: string,
	request: RequestKeys,
): Promise<PermissionExplanation> {
	return runtime.stable(async (stamp) => {
		const { catalog, store } = runtime
		const { snapshot, policyRevision, catalogRevision } = stamp
		const action = catalog.action(definitionKey, name)
		const actionFilter = { definitionKey, patterns: patternsOf(name) }
		const { rows } = await runtime.read(
			stamp,
			() =>
				store.readOwners([subjectOwner(request.subjectKey)], {
					now: runtime.clock(),
					action: actionFilter,
					raw: true,
				}),
			request.signal,
		)
		const subject = rows[0]!
		const scopes = catalog.scopes
		const candidates = collectActive(
			subject.memberships,
			snapshot,
			scopes,
			request,
			runtime.clock(),
		)
		const roleGrants = new Map<number, readonly StoredGrant[]>()
		const ids = [...candidates.keys(), BASE_ROLE_ID]
		await Promise.all(
			chunks(ids, 32).map(async (part) => {
				const { rows: roleRows } = await runtime.read(
					stamp,
					() =>
						store.readOwners(part.map(roleOwner), {
							now: runtime.clock(),
							action: actionFilter,
							raw: true,
						}),
					request.signal,
				)
				for (const [i, id] of part.entries()) roleGrants.set(id, roleRows[i]!.grants)
			}),
		)
		const now = runtime.clock()
		const active = collectActive(subject.memberships, snapshot, scopes, request, now)
		const superSubject = runtime.isSuperSubject(request.subjectKey)
		let expiresAt = Infinity
		let maxRank: number | null = null
		const pipeline: PermissionTraceStep[] = []
		const evidence: PermissionTraceStep[] = []
		const noise: PermissionTraceStep[] = []
		let stepCount = 0
		const add = (step: PermissionTraceStep) => {
			stepCount++
			if (pipeline.length < TRACE_LIMIT) pipeline.push(step)
		}
		const detail = (match: ScopeStatus | 'shadowed', make: () => PermissionTraceStep) => {
			stepCount++
			const bucket = match === 'expired' || match === 'scope-mismatch' ? noise : evidence
			if (bucket.length < TRACE_LIMIT) bucket.push(make())
		}
		function visitOwner(
			grants: readonly StoredGrant[],
			tier: PermissionTier,
			rank: number | null,
			membership?: StoredMembership,
		) {
			const buckets = new Map<string, Source>()
			for (const row of grants) {
				const source = { row, tier, rank, ...(membership ? { membership } : {}) }
				const match = status(row, scopes, request, now)
				if (match !== 'matched') {
					detail(match, () => ({ ...sourceDto(source), status: match }))
					continue
				}
				const key = JSON.stringify([row.selectorJson, row.expiresAt])
				const previous = buckets.get(key)
				if (!previous || specificity(row.pattern) > specificity(previous.row.pattern)) {
					if (previous) detail('shadowed', () => ({ ...sourceDto(previous), status: 'shadowed' }))
					buckets.set(key, source)
				} else detail('shadowed', () => ({ ...sourceDto(source), status: 'shadowed' }))
			}
			const result = [...buckets.values()]
			for (const source of result) {
				expiresAt = Math.min(expiresAt, until(source))
				detail('matched', () => ({ ...sourceDto(source), status: 'matched' }))
			}
			return result
		}

		add({ kind: 'catalog', active: action !== undefined })
		add({ kind: 'super-subject', matched: superSubject })
		for (const row of subject.memberships) {
			const match = status(row, scopes, request, now)
			detail(match, () => ({
				kind: 'membership',
				status: match,
				membership: publicMembership(row),
			}))
		}
		let winning: Source | undefined
		function visitTier(sources: readonly Source[], tier: PermissionTier, rank: number | null) {
			const winner = tierWinner(sources)
			add({ kind: 'tier', tier, rank, effect: winner?.row.effect ?? 'unset' })
			winning ??= winner
		}
		visitTier(visitOwner(subject.grants, 'subject', null), 'subject', null)
		const levels = new Map<number, Source[]>()
		for (const [id, membership] of active) {
			const rank = snapshot.roles.get(id)!.rank
			if (rank !== null) maxRank = Math.max(maxRank ?? 0, rank)
			expiresAt = Math.min(expiresAt, expiry(membership.expiresAt))
			const level = rank ?? 0
			let sources = levels.get(level)
			if (!sources) levels.set(level, (sources = []))
			for (const source of visitOwner(roleGrants.get(id) ?? [], 'role', rank, membership))
				sources.push(source)
		}
		if (levels.size === 0) visitTier([], 'role', null)
		for (const level of [...levels.keys()].sort((a, b) => b - a))
			visitTier(levels.get(level)!, 'role', level)
		visitTier(visitOwner(roleGrants.get(BASE_ROLE_ID) ?? [], 'base', null), 'base', null)
		const defaultEffect = action?.defaultEffect ?? 'deny'
		add({ kind: 'default', effect: defaultEffect })
		const source = !action
			? ({ kind: 'undeclared' } as const)
			: superSubject
				? ({ kind: 'super-subject' } as const)
				: winning
					? sourceDto(winning)
					: ({ kind: 'default' } as const)
		const steps = traceSteps(pipeline, evidence, noise, source)
		const decision = explanationDecision(action, superSubject, winning, defaultEffect)
		return {
			policyRevision,
			catalogRevision,
			allowed: action !== undefined && (!runtime.enforce || decision.allowed),
			enforced: runtime.enforce,
			decision,
			steps,
			source,
			truncated: stepCount > steps.length,
			maxRank,
			expiresAt: expiresAt === Infinity ? null : expiresAt,
		}
	}, request.signal)
}

function traceSteps(
	pipeline: readonly PermissionTraceStep[],
	evidence: readonly PermissionTraceStep[],
	noise: readonly PermissionTraceStep[],
	source: PermissionExplanation['source'],
): readonly PermissionTraceStep[] {
	const steps = pipeline.slice(0, source.kind === 'grant' ? TRACE_LIMIT - 1 : TRACE_LIMIT)
	const budget = TRACE_LIMIT - steps.length
	const significant = evidence.slice(0, budget)
	if (
		source.kind === 'grant' &&
		!significant.some(
			(step) =>
				step.kind === 'grant' &&
				step.status === 'matched' &&
				step.grant.grantId === source.grant.grantId,
		)
	) {
		if (significant.length === budget) significant.pop()
		significant.push({ ...source, status: 'matched' })
	}
	return [...steps, ...significant, ...noise.slice(0, budget - significant.length)]
}

function explanationDecision(
	action: ActionSlot | undefined,
	superSubject: boolean,
	winning: Source | undefined,
	defaultEffect: PermissionEffect,
): PermissionDecision {
	if (!action) return { allowed: false, reason: 'undeclared' }
	if (superSubject) return { allowed: true, reason: 'super-subject' }
	if (!winning)
		return defaultEffect === 'allow'
			? { allowed: true, reason: 'default' }
			: { allowed: false, reason: 'default-deny' }
	if (winning.row.effect === 'allow') return { allowed: true, reason: 'rule' }
	const expiresAt = until(winning)
	return {
		allowed: false,
		reason: 'explicit-deny',
		...(expiresAt !== Infinity ? { until: expiresAt } : {}),
	}
}
