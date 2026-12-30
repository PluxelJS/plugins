import { parsePluginDefinitionReference } from '@pluxel/core'
import {
	PermissionEngineError,
	type Perm,
	type PermissionEngine,
} from '@pluxel/services/permissions'
import { patternsOf, type ActionSlot } from './catalog.ts'
import { expiry, specificity } from './compiler.ts'
import {
	ALL_PERMISSIONS_DEFINITION,
	BASE_ROLE_ID,
	type PermissionCatalogAction,
	type PermissionBatchExplainResult,
	type PermissionDecision,
	type PermissionExplanation,
	type PermissionGrant,
	type PermissionInheritedGrant,
	type PermissionMembership,
	type PermissionOwner,
	type PermissionOwnerPolicy,
	type PermissionRuleSource,
	type PermissionScope,
	type PermissionSubjectRoleSummary,
	type PermissionTier,
	type PermissionTraceStep,
} from './contracts.ts'
import type { AccessView } from './evaluator.ts'
import { isWellFormedText } from './input.ts'
import {
	chunks,
	roleOwner,
	storedOwner,
	subjectOwner,
	type StoredGrant,
	type StoredMembership,
} from './policy-store.ts'
import type { PermissionRuntime, PolicySnapshot, RequestKeys } from './runtime.ts'
import { compileSelector, matchesScope, storedSelector } from './scope.ts'

const TRACE_LIMIT = 32
const OWNER_POLICY_LIMIT = 500

export function publicAction(
	{ descriptor, definitionKey }: ActionSlot,
	locale: string | undefined,
): PermissionCatalogAction {
	const { definition, action, defaultEffect, label, description, scopes } = descriptor
	const target = `action ${definitionKey} ${action}`
	return {
		definition: structuredClone(definition),
		action,
		defaultEffect,
		...(label !== undefined ? { label: resolveText(label, target, 'label', locale) } : {}),
		description: resolveText(description, target, 'description', locale),
		...(scopes !== undefined ? { scopes: [...scopes] } : {}),
	}
}

function resolveText(
	value: Perm.Text,
	target: string,
	kind: 'label' | 'description',
	locale: string | undefined,
): string {
	try {
		const text = typeof value === 'string' ? value : value(locale)
		if (!isWellFormedText(text)) throw new TypeError(`Expected a non-empty, well-formed ${kind}`)
		return text
	} catch (cause) {
		throw new TypeError(
			`Could not resolve ${kind} for permission ${target} for locale ${JSON.stringify(locale ?? 'default')}`,
			{ cause },
		)
	}
}

export function publicScope(
	scope: ReturnType<PermissionEngine.ScopeCatalog['list']>[number],
	locale: string | undefined,
): PermissionScope {
	const result: {
		scopeId: string
		definition?: PermissionScope['definition']
		key: string
		codec: PermissionScope['codec']
		label?: string
		description?: string
	} = {
		scopeId: scope.scopeId,
		...(scope.definition !== undefined ? { definition: structuredClone(scope.definition) } : {}),
		key: scope.key,
		codec: scope.codec,
	}
	if (scope.label !== undefined) {
		result.label = resolveText(scope.label, `scope ${scope.scopeId}`, 'label', locale)
	}
	if (scope.description !== undefined) {
		result.description = resolveText(
			scope.description,
			`scope ${scope.scopeId}`,
			'description',
			locale,
		)
	}
	return result
}

export function publicGrant(row: StoredGrant): PermissionGrant {
	const owner: PermissionOwner =
		row.ownerKind === 'role'
			? { kind: 'role', roleId: Number(row.ownerId) }
			: { kind: 'subject', subjectKey: row.ownerId }
	const base = {
		grantId: row.grantId,
		owner,
		selector: storedSelector(row.selectorJson),
		effect: row.effect,
		expiresAt: row.expiresAt,
	}
	return row.definitionKey === ALL_PERMISSIONS_DEFINITION
		? { ...base, definition: ALL_PERMISSIONS_DEFINITION, pattern: '*' }
		: {
				...base,
				definition: parsePluginDefinitionReference(row.definitionKey),
				pattern: row.pattern,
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
		request.signal?.throwIfAborted()
		const words = view.allowedWords()
		const result: PermissionCatalogAction[] = []
		for (const action of runtime.catalog.entries(definition)) {
			if (!words || (words[action.word]! & action.bit) !== 0)
				result.push(publicAction(action, locale))
		}
		// Plugin-provided descriptions can cancel the request or change its catalog.
		request.signal?.throwIfAborted()
		view.assertCurrentForInspection()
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
		const targetPromise:
			| Promise<AccessView>
			| AccessView
			| { readonly rank: number | null }
			| undefined =
			comparison === undefined
				? undefined
				: 'rank' in comparison
					? comparison
					: runtime.bind(comparison)
		const [actual, target] = await Promise.all([runtime.bind(request), targetPromise])
		request.signal?.throwIfAborted()
		if (comparison !== undefined && !('rank' in comparison)) comparison.signal?.throwIfAborted()
		const summary = actual.roleSummary(target)
		if (summary) return summary
	}
	throw new PermissionEngineError({
		reason: 'policy_busy',
		message: 'Permissions policy changed repeatedly during subject comparison',
	})
}

interface Source {
	readonly row: StoredGrant
	readonly tier: PermissionTier
	readonly rank: number | null
	readonly membership?: StoredMembership
	readonly inheritedFromRoleId?: number
}

interface ActivatedRole {
	readonly membership: StoredMembership
	readonly inheritedFromRoleId?: number
}

type ScopeStatus = 'matched' | 'scope-mismatch' | 'unregistered-scope' | 'expired'

function status(
	row: StoredGrant | StoredMembership,
	scopes: PermissionEngine.ScopeCatalog,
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
		...(source.inheritedFromRoleId !== undefined
			? { inheritedFromRoleId: source.inheritedFromRoleId }
			: {}),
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

function shouldReplaceActivated(previous: ActivatedRole | undefined, next: ActivatedRole): boolean {
	if (!previous) return true
	const nextExpiry = expiry(next.membership.expiresAt)
	const prevExpiry = expiry(previous.membership.expiresAt)
	if (nextExpiry !== prevExpiry) return nextExpiry > prevExpiry
	const nextDirect = next.inheritedFromRoleId === undefined
	const prevDirect = previous.inheritedFromRoleId === undefined
	if (nextDirect !== prevDirect) return nextDirect
	return next.membership.membershipId < previous.membership.membershipId
}

function collectActive(
	memberships: readonly StoredMembership[],
	snapshot: PolicySnapshot,
	scopes: PermissionEngine.ScopeCatalog,
	request: RequestKeys,
	now: number,
): Map<number, ActivatedRole> {
	const active = new Map<number, ActivatedRole>()
	for (const row of memberships) {
		if (!snapshot.roles.has(row.roleId) || status(row, scopes, request, now) !== 'matched') continue
		const direct: ActivatedRole = { membership: row }
		if (shouldReplaceActivated(active.get(row.roleId), direct)) {
			active.set(row.roleId, direct)
		}
		const ancestors = snapshot.roleAncestors.get(row.roleId)
		if (ancestors) {
			for (const ancestorId of ancestors) {
				if (!snapshot.roles.has(ancestorId)) continue
				const inherited: ActivatedRole = { membership: row, inheritedFromRoleId: row.roleId }
				if (shouldReplaceActivated(active.get(ancestorId), inherited)) {
					active.set(ancestorId, inherited)
				}
			}
		}
	}
	return active
}

function explainTarget(
	runtime: PermissionRuntime,
	snapshot: PolicySnapshot,
	policyRevision: number,
	catalogRevision: number,
	definitionKey: string,
	name: string,
	subjectGrants: readonly StoredGrant[],
	subjectMemberships: readonly StoredMembership[],
	roleGrants: ReadonlyMap<number, readonly StoredGrant[]>,
	active: ReadonlyMap<number, ActivatedRole>,
	request: RequestKeys,
	now: number,
): PermissionExplanation {
	const { catalog } = runtime
	const scopes = catalog.scopes
	const action = catalog.action(definitionKey, name)
	const patterns = new Set(patternsOf(name))
	const matchesAction = (row: StoredGrant) =>
		(row.definitionKey === ALL_PERMISSIONS_DEFINITION && row.pattern === '*') ||
		(row.definitionKey === definitionKey && patterns.has(row.pattern))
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
		activated?: ActivatedRole,
	) {
		const buckets = new Map<string, Source>()
		for (const row of grants) {
			if (!matchesAction(row)) continue
			const source: Source = {
				row,
				tier,
				rank,
				...(activated ? { membership: activated.membership } : {}),
				...(activated?.inheritedFromRoleId !== undefined
					? { inheritedFromRoleId: activated.inheritedFromRoleId }
					: {}),
			}
			const match = status(row, scopes, request, now)
			if (match !== 'matched') {
				detail(match, () => ({ ...sourceDto(source), status: match }))
				continue
			}
			const key = JSON.stringify([row.selectorJson, row.expiresAt])
			const previous = buckets.get(key)
			if (
				!previous ||
				specificity(row.pattern, row.definitionKey) >
					specificity(previous.row.pattern, previous.row.definitionKey)
			) {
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
	for (const row of subjectMemberships) {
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
	visitTier(visitOwner(subjectGrants, 'subject', null), 'subject', null)
	const levels = new Map<number, Source[]>()
	for (const [id, activated] of active) {
		const rank = snapshot.roles.get(id)!.rank
		if (rank !== null) maxRank = Math.max(maxRank ?? 0, rank)
		expiresAt = Math.min(expiresAt, expiry(activated.membership.expiresAt))
		const level = rank ?? 0
		let sources = levels.get(level)
		if (!sources) levels.set(level, (sources = []))
		for (const source of visitOwner(roleGrants.get(id) ?? [], 'role', rank, activated))
			sources.push(source)
	}
	if (levels.size === 0) visitTier([], 'role', null)
	for (const level of [...levels.keys()].sort((a, b) => b - a))
		visitTier(levels.get(level)!, 'role', level)
	visitTier(visitOwner(roleGrants.get(BASE_ROLE_ID) ?? [], 'base', null), 'base', null)
	const defaultEffect = action?.descriptor.defaultEffect ?? 'deny'
	add({ kind: 'default', effect: defaultEffect })
	const source = !action
		? ({ kind: 'undeclared' } as const)
		: winning
			? sourceDto(winning)
			: ({ kind: 'default' } as const)
	const steps = traceSteps(pipeline, evidence, noise, source)
	const decision = explanationDecision(action, winning, defaultEffect)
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
}

export function explain(
	runtime: PermissionRuntime,
	definitionKey: string,
	name: string,
	request: RequestKeys,
): Promise<PermissionExplanation> {
	return batchExplain(runtime, [{ definitionKey, name }], request).then(
		({ results }) => results[0]!,
	)
}

export function batchExplain(
	runtime: PermissionRuntime,
	targets: readonly { readonly definitionKey: string; readonly name: string }[],
	request: RequestKeys,
): Promise<PermissionBatchExplainResult> {
	return runtime.stable(async (stamp) => {
		const { catalog, store } = runtime
		const { snapshot, policyRevision, catalogRevision } = stamp
		if (targets.length === 0) {
			return { policyRevision, catalogRevision, results: [] }
		}
		const patternsByDef = new Map<string, Set<string>>()
		for (const target of targets) {
			let set = patternsByDef.get(target.definitionKey)
			if (!set) patternsByDef.set(target.definitionKey, (set = new Set()))
			for (const pattern of patternsOf(target.name)) set.add(pattern)
		}
		const actionFilters = [...patternsByDef].map(([definitionKey, patterns]) => ({
			definitionKey,
			patterns: [...patterns],
		}))
		const { rows } = await runtime.read(
			stamp,
			() =>
				store.readOwners([subjectOwner(request.subjectKey)], {
					now: runtime.clock(),
					actions: actionFilters,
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
							actions: actionFilters,
							raw: true,
						}),
					request.signal,
				)
				for (const [i, id] of part.entries()) roleGrants.set(id, roleRows[i]!.grants)
			}),
		)
		const now = runtime.clock()
		const active = collectActive(subject.memberships, snapshot, scopes, request, now)
		const results = targets.map(({ definitionKey, name }) =>
			explainTarget(
				runtime,
				snapshot,
				policyRevision,
				catalogRevision,
				definitionKey,
				name,
				subject.grants,
				subject.memberships,
				roleGrants,
				active,
				request,
				now,
			),
		)
		return { policyRevision, catalogRevision, results }
	}, request.signal)
}

export function ownerPolicy(
	runtime: PermissionRuntime,
	owner: PermissionOwner,
	signal?: AbortSignal,
): Promise<PermissionOwnerPolicy> {
	return runtime.stable<PermissionOwnerPolicy>(async (stamp) => {
		const { snapshot, policyRevision } = stamp
		if (owner.kind === 'role') {
			const role = snapshot.roles.get(owner.roleId)
			if (!role) {
				const empty: PermissionOwnerPolicy = {
					policyRevision,
					owner,
					directGrants: [],
					inheritedGrants: [],
					memberships: [],
					childRoleIds: [],
					truncated: false,
				}
				return empty
			}
			const own = await runtime.read(
				stamp,
				() => runtime.store.readOwnerPolicyRows(storedOwner(owner), OWNER_POLICY_LIMIT + 1),
				signal,
			)
			let truncated =
				own.directGrants.length > OWNER_POLICY_LIMIT || own.memberships.length > OWNER_POLICY_LIMIT
			const directGrants = own.directGrants.slice(0, OWNER_POLICY_LIMIT).map(publicGrant)
			const memberships = own.memberships.slice(0, OWNER_POLICY_LIMIT).map(publicMembership)
			const childRoleIds = [...snapshot.roles.values()]
				.filter((candidate) => candidate.parentIds.includes(role.roleId))
				.map((candidate) => candidate.roleId)
				.sort((a, b) => a - b)

			const viaByAncestor = new Map<number, number>()
			for (const parentId of role.parentIds) {
				if (!snapshot.roles.has(parentId)) continue
				if (!viaByAncestor.has(parentId)) viaByAncestor.set(parentId, parentId)
				for (const ancestorId of snapshot.roleAncestors.get(parentId) ?? []) {
					if (snapshot.roles.has(ancestorId) && !viaByAncestor.has(ancestorId)) {
						viaByAncestor.set(ancestorId, parentId)
					}
				}
			}

			let inheritedGrants: PermissionInheritedGrant[] = []
			if (viaByAncestor.size > 0) {
				const inherited = await runtime.read(
					stamp,
					() => runtime.store.readRolesGrants([...viaByAncestor.keys()], OWNER_POLICY_LIMIT + 1),
					signal,
				)
				if (inherited.grants.length > OWNER_POLICY_LIMIT) truncated = true
				inheritedGrants = inherited.grants.slice(0, OWNER_POLICY_LIMIT).map((row) => {
					const fromRoleId = Number(row.ownerId)
					return {
						grant: publicGrant(row),
						fromRoleId,
						viaRoleId: viaByAncestor.get(fromRoleId) ?? fromRoleId,
					}
				})
			}

			return {
				policyRevision,
				owner,
				role,
				directGrants,
				inheritedGrants,
				memberships,
				childRoleIds,
				truncated,
			}
		}

		// Subject owner
		const own = await runtime.read(
			stamp,
			() => runtime.store.readOwnerPolicyRows(storedOwner(owner), OWNER_POLICY_LIMIT + 1),
			signal,
		)
		let truncated =
			own.directGrants.length > OWNER_POLICY_LIMIT || own.memberships.length > OWNER_POLICY_LIMIT
		const directGrants = own.directGrants.slice(0, OWNER_POLICY_LIMIT).map(publicGrant)
		const memberships = own.memberships.slice(0, OWNER_POLICY_LIMIT).map(publicMembership)
		const directRoleIds = [...new Set(memberships.map((m) => m.roleId))]
			.filter((id) => snapshot.roles.has(id))
			.sort((a, b) => a - b)

		const viaByRole = new Map<number, number>()
		for (const id of directRoleIds) viaByRole.set(id, id)
		for (const id of directRoleIds) {
			for (const ancestorId of snapshot.roleAncestors.get(id) ?? []) {
				if (snapshot.roles.has(ancestorId) && !viaByRole.has(ancestorId)) {
					viaByRole.set(ancestorId, id)
				}
			}
		}
		viaByRole.set(BASE_ROLE_ID, BASE_ROLE_ID)

		const inherited = await runtime.read(
			stamp,
			() => runtime.store.readRolesGrants([...viaByRole.keys()], OWNER_POLICY_LIMIT + 1),
			signal,
		)
		if (inherited.grants.length > OWNER_POLICY_LIMIT) truncated = true
		const inheritedGrants: PermissionInheritedGrant[] = inherited.grants
			.slice(0, OWNER_POLICY_LIMIT)
			.map((row) => {
				const fromRoleId = Number(row.ownerId)
				return {
					grant: publicGrant(row),
					fromRoleId,
					viaRoleId: viaByRole.get(fromRoleId) ?? fromRoleId,
				}
			})

		return {
			policyRevision,
			owner,
			directGrants,
			inheritedGrants,
			memberships,
			childRoleIds: [],
			truncated,
		}
	}, signal)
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
	winning: Source | undefined,
	defaultEffect: Perm.ActionEffect,
): PermissionDecision {
	if (!action) return { allowed: false, reason: 'undeclared' }
	if (!winning)
		return defaultEffect === 'allow'
			? { allowed: true, reason: 'default' }
			: { allowed: false, reason: 'default_deny' }
	if (winning.row.effect === 'allow') return { allowed: true, reason: 'rule' }
	const expiresAt = until(winning)
	return {
		allowed: false,
		reason: 'explicit_deny',
		...(expiresAt !== Infinity ? { until: expiresAt } : {}),
	}
}
