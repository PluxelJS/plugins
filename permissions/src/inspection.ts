import { parsePluginDefinitionReference } from '@pluxel/core'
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
	type PermissionTraceStep,
} from './contracts.ts'
import { effectiveWords } from './evaluator.ts'
import {
	chunks,
	roleOwner,
	subjectOwner,
	type StoredGrant,
	type StoredMembership,
} from './policy-store.ts'
import type { PermissionRuntime, PolicySnapshot, RequestKeys } from './runtime.ts'
import { matchesScope, storedSelector, type ScopeRegistry } from './scope.ts'

const TRACE_LIMIT = 32

export function publicAction({ definition, action, defaultEffect }: ActionSlot): PermissionAction {
	// The catalog owns the definition object. Management callers receive independent data.
	return { definition: structuredClone(definition), action, defaultEffect }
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
) {
	return runtime.withBinding(request, (binding) => {
		const words = binding.isSuperSubject
			? undefined
			: effectiveWords(binding.tiers, runtime.catalog.defaultAllowWords)
		const result: PermissionAction[] = []
		for (const action of runtime.catalog.entries(definition)) {
			if (!words || (words[action.word]! & action.bit) !== 0) result.push(publicAction(action))
		}
		return result
	})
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
	scopes: ScopeRegistry,
	request: RequestKeys,
	now: number,
): ScopeStatus {
	const selector = scopes.compile(storedSelector(row.selectorJson))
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
	scopes: ScopeRegistry,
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
		const details: PermissionTraceStep[] = []
		let stepCount = 0
		const add = (steps: PermissionTraceStep[], step: PermissionTraceStep) => {
			stepCount++
			if (steps.length < TRACE_LIMIT) steps.push(step)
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
					add(details, { ...sourceDto(source), status: match })
					continue
				}
				const key = JSON.stringify([row.selectorJson, row.expiresAt])
				const previous = buckets.get(key)
				if (!previous || specificity(row.pattern) > specificity(previous.row.pattern)) {
					if (previous) add(details, { ...sourceDto(previous), status: 'shadowed' })
					buckets.set(key, source)
				} else add(details, { ...sourceDto(source), status: 'shadowed' })
			}
			const result = [...buckets.values()]
			for (const source of result) {
				expiresAt = Math.min(expiresAt, until(source))
				add(details, { ...sourceDto(source), status: 'matched' })
			}
			return result
		}

		add(pipeline, { kind: 'catalog', active: action !== undefined })
		add(pipeline, { kind: 'super-subject', matched: superSubject })
		for (const row of subject.memberships) {
			add(details, {
				kind: 'membership',
				status: status(row, scopes, request, now),
				membership: publicMembership(row),
			})
		}
		let winning: Source | undefined
		function visitTier(sources: readonly Source[], tier: PermissionTier, rank: number | null) {
			const winner = tierWinner(sources)
			add(pipeline, { kind: 'tier', tier, rank, effect: winner?.row.effect ?? 'unset' })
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
		add(pipeline, { kind: 'default', effect: defaultEffect })
		const steps = [...pipeline, ...details].slice(0, TRACE_LIMIT)
		const decision = explanationDecision(action, superSubject, winning, defaultEffect)
		return {
			policyRevision,
			catalogRevision,
			decision,
			steps,
			source: !action
				? { kind: 'undeclared' }
				: superSubject
					? { kind: 'super-subject' }
					: winning
						? sourceDto(winning)
						: { kind: 'default' },
			truncated: stepCount > steps.length,
			maxRank,
			expiresAt: expiresAt === Infinity ? null : expiresAt,
		}
	}, request.signal)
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
