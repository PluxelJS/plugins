import {
	formatScopeId,
	type ActionDef,
	type ActionPatternDef,
	type Perm,
	type PermissionEngine,
} from '@pluxel/services/permissions'
import type { PluginDefinitionAddress } from '@pluxel/core'
import { parsePattern, type PermissionCatalog } from './catalog.ts'
import {
	BASE_ROLE_ID,
	type PermissionChangeOwner,
	type PermissionEffect,
	type PermissionGrantKey,
	type PermissionMembershipKey,
	type PermissionRole,
	type PermissionSelector,
	type PolicyChange,
	type PolicyRoleRef,
} from './contracts.ts'
import {
	definitionKey,
	effect,
	fields,
	integer,
	InvalidPolicy,
	parseGrantTargetDef,
	permissionOwner,
	roleId,
	textKey,
} from './input.ts'
import {
	storedOwner,
	type StoredBatch,
	type StoredChange,
	type StoredRole,
	type StoredScope,
} from './policy-store.ts'
import { publicRole, type PolicySnapshot } from './runtime.ts'
import { encodeStoredSelector } from './scope.ts'
import { sha256 } from './sha256.ts'

export function policyField<T>(field: string, normalize: () => T): T {
	try {
		return normalize()
	} catch (error) {
		if (error instanceof TypeError) throw new InvalidPolicy(field, error.message)
		throw error
	}
}

export function checkedRank(value: number | null, field = 'rank'): number | null {
	if (value === null) return null
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
		throw new InvalidPolicy(field, 'Rank must be null or a nonnegative safe integer')
	return value === 0 ? 0 : value
}

export function checkedDescription(
	value: string | null | undefined,
	field = 'description',
): string | null | undefined {
	if (value === undefined || value === null) return value
	return policyField(field, () => textKey(value, 'description'))
}

export function storeSelector(
	scopes: PermissionEngine.Scopes,
	selector: PermissionSelector | undefined,
): StoredScope {
	const native = Array.isArray(selector)
		? scopes.selectorFromDto(selector)
		: (selector as Perm.ScopeSelector | undefined)
	const terms = scopes.serialize(native)
	const selectorJson = encodeStoredSelector(terms)
	const single = terms.length === 1 && terms[0]!.values.length === 1 ? terms[0] : undefined
	return {
		selectorJson,
		selectorHash: terms.length > 0 ? sha256(selectorJson) : '',
		primaryScopeKey: single ? formatScopeId(single.definition, single.key) : null,
		primaryScopeVal: single?.values[0] ?? null,
	}
}

function normalizeChangeOwner(input: PermissionChangeOwner, field: string): PermissionChangeOwner {
	if (input?.kind === 'new-role') {
		policyField(field, () => fields(input, ' kind ref ', 'owner'))
		return { kind: 'new-role', ref: policyField(`${field}.ref`, () => textKey(input.ref, 'ref')) }
	}
	return policyField(field, () => permissionOwner(input))
}

function normalizeRoleRef(input: PolicyRoleRef, field: string): PolicyRoleRef {
	if (input?.kind === 'role') {
		policyField(field, () => fields(input, ' kind roleId ', 'role reference'))
		return { kind: 'role', roleId: policyField(`${field}.roleId`, () => roleId(input.roleId)) }
	}
	if (input?.kind === 'new-role') {
		policyField(field, () => fields(input, ' kind ref ', 'role reference'))
		return { kind: 'new-role', ref: policyField(`${field}.ref`, () => textKey(input.ref, 'ref')) }
	}
	throw new InvalidPolicy(field, 'role reference kind must be role or new-role')
}

function normalizeRoleRefList(
	input: readonly PolicyRoleRef[],
	field: string,
): readonly PolicyRoleRef[] {
	if (!Array.isArray(input)) throw new InvalidPolicy(field, 'parents must be an array')
	return input.map((entry, idx) => normalizeRoleRef(entry, `${field}[${idx}]`))
}

function resolveGrantTarget(
	input: {
		readonly target?: ActionDef | ActionPatternDef
		readonly definition?: PluginDefinitionAddress
		readonly pattern?: string
	},
	field: string,
): { readonly definitionKey: string; readonly pattern: string } {
	const hasTarget = 'target' in input && input.target !== undefined
	const hasDefinition = 'definition' in input && input.definition !== undefined
	const hasPattern = 'pattern' in input && input.pattern !== undefined
	if (hasTarget && (hasDefinition || hasPattern)) {
		throw new InvalidPolicy(
			`${field}.target`,
			'target cannot be combined with definition or pattern',
		)
	}
	if (!hasTarget && !hasDefinition && !hasPattern) {
		throw new InvalidPolicy(
			`${field}.target`,
			'Grant requires either target or definition and pattern',
		)
	}
	if (hasTarget) {
		return policyField(`${field}.target`, () => parseGrantTargetDef(input.target))
	}
	return {
		definitionKey: policyField(`${field}.definition`, () => definitionKey(input.definition)),
		pattern: policyField(`${field}.pattern`, () => parsePattern(input.pattern)),
	}
}

function grantKey(input: PermissionGrantKey, scopes: PermissionEngine.Scopes, field: string) {
	return {
		...storedOwner(policyField(`${field}.owner`, () => permissionOwner(input.owner))),
		...resolveGrantTarget(input, field),
		...policyField(`${field}.selector`, () => storeSelector(scopes, input.selector)),
	}
}

function membershipKey(
	input: PermissionMembershipKey,
	scopes: PermissionEngine.Scopes,
	field: string,
) {
	return {
		subjectKey: policyField(`${field}.subjectKey`, () => textKey(input.subjectKey, 'subjectKey')),
		roleId: policyField(`${field}.roleId`, () => roleId(input.roleId)),
		...policyField(`${field}.selector`, () => storeSelector(scopes, input.selector)),
	}
}

export type NormalizedChange =
	| {
			readonly kind: 'set-grant'
			readonly owner: PermissionChangeOwner
			readonly definitionKey: string
			readonly pattern: string
			readonly scope: StoredScope
			readonly effect: PermissionEffect
			readonly expiresAt: number | null
			readonly allowInactive: boolean
	  }
	| {
			readonly kind: 'update-grant'
			readonly grantId: number
			readonly pattern?: string
			readonly scope?: StoredScope
			readonly effect?: PermissionEffect
			readonly expiresAt?: number | null
			readonly allowInactive: boolean
	  }
	| { readonly kind: 'revoke-grant'; readonly grantId: number }
	| { readonly kind: 'revoke-grant-by-key'; readonly row: ReturnType<typeof grantKey> }
	| {
			readonly kind: 'assign-role'
			readonly subjectKey: string
			readonly role: PolicyRoleRef
			readonly scope: StoredScope
			readonly expiresAt: number | null
	  }
	| {
			readonly kind: 'update-membership'
			readonly membershipId: number
			readonly scope?: StoredScope
			readonly expiresAt?: number | null
	  }
	| { readonly kind: 'revoke-membership'; readonly membershipId: number }
	| { readonly kind: 'revoke-membership-by-key'; readonly row: ReturnType<typeof membershipKey> }
	| {
			readonly kind: 'create-role'
			readonly ref?: string
			readonly name: string
			readonly rank: number | null
			readonly description: string | null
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

export function normalizeChange(
	change: PolicyChange,
	catalog: PermissionCatalog,
	index: number,
): NormalizedChange {
	const field = `changes[${index}]`
	const assertFields = (names: string) =>
		policyField(field, () => fields(change, names, 'policy change'))
	switch (change?.kind) {
		case 'set-grant': {
			assertFields(' kind owner target definition pattern selector effect expiresAt allowInactive ')
			if (change.allowInactive !== undefined && typeof change.allowInactive !== 'boolean')
				throw new InvalidPolicy(`${field}.allowInactive`, 'allowInactive must be a boolean')
			const resolved = resolveGrantTarget(change, field)
			return {
				kind: change.kind,
				allowInactive: change.allowInactive === true,
				owner: normalizeChangeOwner(change.owner, `${field}.owner`),
				...resolved,
				scope: policyField(`${field}.selector`, () =>
					storeSelector(catalog.scopes, change.selector),
				),
				effect: policyField(`${field}.effect`, () => effect(change.effect)),
				expiresAt: change.expiresAt ?? null,
			}
		}
		case 'update-grant':
			assertFields(' kind grantId pattern selector effect expiresAt allowInactive ')
			if (change.allowInactive !== undefined && typeof change.allowInactive !== 'boolean')
				throw new InvalidPolicy(`${field}.allowInactive`, 'allowInactive must be a boolean')
			return {
				kind: change.kind,
				grantId: policyField(`${field}.grantId`, () => integer(change.grantId, 'grantId', 1)),
				allowInactive: change.allowInactive === true,
				...(change.pattern !== undefined
					? { pattern: policyField(`${field}.pattern`, () => parsePattern(change.pattern)) }
					: {}),
				...(change.selector !== undefined
					? {
							scope: policyField(`${field}.selector`, () =>
								storeSelector(catalog.scopes, change.selector),
							),
						}
					: {}),
				...(change.effect !== undefined
					? { effect: policyField(`${field}.effect`, () => effect(change.effect)) }
					: {}),
				...(change.expiresAt !== undefined ? { expiresAt: change.expiresAt } : {}),
			}
		case 'revoke-grant':
			assertFields(' kind grantId ')
			return {
				kind: change.kind,
				grantId: policyField(`${field}.grantId`, () => integer(change.grantId, 'grantId', 1)),
			}
		case 'revoke-grant-by-key':
			assertFields(' kind owner target definition pattern selector ')
			return { kind: change.kind, row: grantKey(change, catalog.scopes, field) }
		case 'assign-role': {
			assertFields(' kind subjectKey roleId roleRef selector expiresAt ')
			const hasRoleId = 'roleId' in change && change.roleId !== undefined
			const hasRoleRef = 'roleRef' in change && change.roleRef !== undefined
			if (hasRoleId === hasRoleRef) {
				throw new InvalidPolicy(
					`${field}.roleId`,
					'assign-role requires exactly one of roleId or roleRef',
				)
			}
			const role: PolicyRoleRef = hasRoleId
				? { kind: 'role', roleId: policyField(`${field}.roleId`, () => roleId(change.roleId)) }
				: {
						kind: 'new-role',
						ref: policyField(`${field}.roleRef`, () => textKey(change.roleRef, 'roleRef')),
					}
			return {
				kind: change.kind,
				subjectKey: policyField(`${field}.subjectKey`, () =>
					textKey(change.subjectKey, 'subjectKey'),
				),
				role,
				scope: policyField(`${field}.selector`, () =>
					storeSelector(catalog.scopes, change.selector),
				),
				expiresAt: change.expiresAt ?? null,
			}
		}
		case 'update-membership':
			assertFields(' kind membershipId selector expiresAt ')
			return {
				kind: change.kind,
				membershipId: policyField(`${field}.membershipId`, () =>
					integer(change.membershipId, 'membershipId', 1),
				),
				...(change.selector !== undefined
					? {
							scope: policyField(`${field}.selector`, () =>
								storeSelector(catalog.scopes, change.selector),
							),
						}
					: {}),
				...(change.expiresAt !== undefined ? { expiresAt: change.expiresAt } : {}),
			}
		case 'revoke-membership':
			assertFields(' kind membershipId ')
			return {
				kind: change.kind,
				membershipId: policyField(`${field}.membershipId`, () =>
					integer(change.membershipId, 'membershipId', 1),
				),
			}
		case 'revoke-membership-by-key':
			assertFields(' kind subjectKey roleId selector ')
			return { kind: change.kind, row: membershipKey(change, catalog.scopes, field) }
		case 'create-role':
			assertFields(' kind ref name rank description parents ')
			return {
				kind: change.kind,
				...(change.ref !== undefined
					? { ref: policyField(`${field}.ref`, () => textKey(change.ref, 'ref')) }
					: {}),
				name: policyField(`${field}.name`, () => textKey(change.name, 'name')),
				rank: checkedRank(change.rank ?? null, `${field}.rank`),
				description: checkedDescription(change.description ?? null, `${field}.description`) ?? null,
				...(change.parents !== undefined
					? { parents: normalizeRoleRefList(change.parents, `${field}.parents`) }
					: {}),
			}
		case 'update-role':
			assertFields(' kind roleId name rank description ')
			return {
				kind: change.kind,
				roleId: policyField(`${field}.roleId`, () => roleId(change.roleId)),
				...(change.name !== undefined
					? { name: policyField(`${field}.name`, () => textKey(change.name, 'name')) }
					: {}),
				...(change.rank !== undefined ? { rank: checkedRank(change.rank, `${field}.rank`) } : {}),
				...(change.description !== undefined
					? { description: checkedDescription(change.description, `${field}.description`) ?? null }
					: {}),
			}
		case 'delete-role': {
			assertFields(' kind roleId ')
			const id = policyField(`${field}.roleId`, () => roleId(change.roleId))
			if (id === BASE_ROLE_ID)
				throw new InvalidPolicy(`${field}.roleId`, 'Base role cannot be deleted')
			return { kind: change.kind, roleId: id }
		}
		case 'set-role-parents':
			assertFields(' kind role parents ')
			return {
				kind: change.kind,
				role: normalizeRoleRef(change.role, `${field}.role`),
				parents: normalizeRoleRefList(change.parents, `${field}.parents`),
			}
		default:
			throw new InvalidPolicy(`${field}.kind`, 'Unknown policy change kind')
	}
}

export function requireRole(snapshot: PolicySnapshot, id: number, field: string) {
	const role = snapshot.roles.get(id)
	if (!role) throw new InvalidPolicy(field, 'Permission role does not exist')
	return role
}

export function requireExplicitRole(id: number, field: string) {
	if (id === BASE_ROLE_ID) throw new InvalidPolicy(field, 'Base role has no explicit memberships')
}

function assertFutureExpiry(expiresAt: number | null, now: number, field: string) {
	if (
		expiresAt !== null &&
		(typeof expiresAt !== 'number' ||
			!Number.isSafeInteger(expiresAt) ||
			expiresAt <= now ||
			expiresAt < 0)
	) {
		throw new InvalidPolicy(field, 'Expiry must be Unix milliseconds after the current time')
	}
}

export function assertPatternActive(
	catalog: PermissionCatalog,
	definition: string,
	pattern: string,
	field: string,
) {
	if (catalog.expand(definition, pattern).next().done) {
		throw new InvalidPolicy(
			field,
			catalog.entries(definition).next().done
				? 'Plugin definition has no active actions'
				: 'Pattern matches no active action of this definition',
		)
	}
}

function sameNumberList(left: readonly number[], right: readonly number[]): boolean {
	if (left.length !== right.length) return false
	for (let index = 0; index < left.length; index++) {
		if (left[index] !== right[index]) return false
	}
	return true
}

export interface ResolvedBatch {
	readonly batch: StoredBatch
	readonly nextRoles: ReadonlyMap<number, PermissionRole> | undefined
	readonly nextRoleId: number
	readonly createdRoles: Readonly<Record<string, number>> | undefined
	readonly deletedRoles: ReadonlySet<number>
	readonly changedParentRoles: ReadonlySet<number>
}

export function resolveChanges(
	changes: readonly NormalizedChange[],
	catalog: PermissionCatalog,
	snapshot: PolicySnapshot,
	now: number,
): ResolvedBatch {
	catalog.refresh()

	// 1. Allocate deterministic IDs for create-role operations.
	let nextRoleId = snapshot.nextRoleId
	const createdRefs = new Map<string, number>()
	const createdByIndex = new Map<number, number>()
	for (const [index, change] of changes.entries()) {
		if (change.kind !== 'create-role') continue
		const field = `changes[${index}]`
		if (change.ref !== undefined && createdRefs.has(change.ref)) {
			throw new InvalidPolicy(`${field}.ref`, `Duplicate new-role ref: ${change.ref}`)
		}
		if (!Number.isSafeInteger(nextRoleId) || nextRoleId > Number.MAX_SAFE_INTEGER) {
			throw new InvalidPolicy(field, 'Role ID space exhausted')
		}
		const id = nextRoleId++
		if (change.ref !== undefined) createdRefs.set(change.ref, id)
		createdByIndex.set(index, id)
	}

	const resolveRef = (ref: PolicyRoleRef, field: string): number => {
		if (ref.kind === 'role') return ref.roleId
		const allocated = createdRefs.get(ref.ref)
		if (allocated === undefined) {
			throw new InvalidPolicy(field, `Unknown new-role ref: ${ref.ref}`)
		}
		return allocated
	}

	// 2. Construct working role table.
	type WorkingRole = {
		roleId: number
		name: string
		rank: number | null
		description: string | null
		parentIds: number[]
		isBase: boolean
	}
	const working = new Map<number, WorkingRole>()
	for (const [id, role] of snapshot.roles) {
		working.set(id, {
			roleId: role.roleId,
			name: role.name,
			rank: role.rank,
			description: role.description,
			parentIds: [...role.parentIds],
			isBase: role.isBase,
		})
	}
	const roleInserts: StoredRole[] = []
	for (const [index, change] of changes.entries()) {
		if (change.kind !== 'create-role') continue
		const id = createdByIndex.get(index)!
		const row: StoredRole = {
			roleId: id,
			name: change.name,
			rank: change.rank,
			description: change.description,
		}
		roleInserts.push(row)
		working.set(id, { ...row, parentIds: [], isBase: false })
	}

	// 3. Apply update-role and delete-role.
	const updatedRoles = new Set<number>()
	const deletedRolesSeen = new Set<number>()
	const actuallyDeletedRoles = new Set<number>()
	const roleUpdates: StoredRole[] = []

	for (const [index, change] of changes.entries()) {
		const field = `changes[${index}]`
		if (change.kind === 'update-role') {
			const id = change.roleId
			if (deletedRolesSeen.has(id)) {
				throw new InvalidPolicy(
					`${field}.roleId`,
					'Role cannot be updated and deleted in the same batch',
				)
			}
			if (updatedRoles.has(id)) {
				throw new InvalidPolicy(field, 'The same role is updated more than once')
			}
			updatedRoles.add(id)
			const existing = snapshot.roles.get(id)
			if (!existing) throw new InvalidPolicy(`${field}.roleId`, 'Permission role does not exist')
			const nextRank = change.rank === undefined ? existing.rank : change.rank
			if (existing.isBase && nextRank !== null) {
				throw new InvalidPolicy(`${field}.rank`, 'Base role rank must be null')
			}
			const nextName = change.name ?? existing.name
			const nextDescription =
				change.description === undefined ? existing.description : change.description
			const entry = working.get(id)!
			entry.name = nextName
			entry.rank = nextRank
			entry.description = nextDescription
			if (
				nextName !== existing.name ||
				nextRank !== existing.rank ||
				nextDescription !== existing.description
			) {
				roleUpdates.push({
					roleId: id,
					name: nextName,
					rank: nextRank,
					description: nextDescription,
				})
			}
		} else if (change.kind === 'delete-role') {
			const id = change.roleId
			if (id === BASE_ROLE_ID)
				throw new InvalidPolicy(`${field}.roleId`, 'Base role cannot be deleted')
			if (updatedRoles.has(id)) {
				throw new InvalidPolicy(
					`${field}.roleId`,
					'Role cannot be updated and deleted in the same batch',
				)
			}
			if (deletedRolesSeen.has(id)) {
				throw new InvalidPolicy(field, 'The same role is deleted more than once')
			}
			deletedRolesSeen.add(id)
			if (snapshot.roles.has(id)) {
				actuallyDeletedRoles.add(id)
				working.delete(id)
			}
		}
	}

	// Mirror SQLite ON DELETE CASCADE on remaining roles' parentIds before applying explicit parent edits.
	const preCascadeParents = new Map<number, number[]>()
	for (const [id, entry] of working) {
		if (actuallyDeletedRoles.size > 0 && entry.parentIds.length > 0) {
			entry.parentIds = entry.parentIds.filter((pid) => !actuallyDeletedRoles.has(pid))
		}
		preCascadeParents.set(id, [...entry.parentIds])
	}

	// 4. Apply parents from create-role and set-role-parents.
	const parentsSet = new Set<number>()
	const parentEditIndex = new Map<number, number>()

	const applyParents = (
		targetId: number,
		parents: readonly PolicyRoleRef[],
		field: string,
		roleField: string,
		index: number,
	) => {
		if (targetId === BASE_ROLE_ID) {
			throw new InvalidPolicy(roleField, 'Base role cannot inherit from other roles')
		}
		if (!working.has(targetId)) {
			throw new InvalidPolicy(
				roleField,
				deletedRolesSeen.has(targetId)
					? 'Role is deleted in this batch'
					: 'Permission role does not exist',
			)
		}
		if (parentsSet.has(targetId)) {
			throw new InvalidPolicy(field, 'Parents for the same role are specified more than once')
		}
		parentsSet.add(targetId)
		parentEditIndex.set(targetId, index)
		const resolved = new Set<number>()
		for (const [pIndex, ref] of parents.entries()) {
			const pField = `${field}.parents[${pIndex}]`
			const parentId = resolveRef(ref, pField)
			if (parentId === BASE_ROLE_ID) {
				throw new InvalidPolicy(pField, 'Base role cannot be a parent role')
			}
			if (parentId === targetId) {
				throw new InvalidPolicy(pField, 'A role cannot inherit from itself')
			}
			if (!working.has(parentId)) {
				throw new InvalidPolicy(
					pField,
					deletedRolesSeen.has(parentId)
						? 'Parent role is deleted in this batch'
						: 'Parent role does not exist',
				)
			}
			resolved.add(parentId)
		}
		working.get(targetId)!.parentIds = [...resolved].sort((a, b) => a - b)
	}

	for (const [index, change] of changes.entries()) {
		const field = `changes[${index}]`
		if (change.kind === 'create-role' && change.parents !== undefined) {
			applyParents(createdByIndex.get(index)!, change.parents, field, field, index)
		} else if (change.kind === 'set-role-parents') {
			const targetId = resolveRef(change.role, `${field}.role`)
			applyParents(targetId, change.parents, field, `${field}.role`, index)
		}
	}

	// 5. Full DAG cycle check on the resulting role graph.
	const color = new Map<number, 0 | 1 | 2>()
	const stack: number[] = []
	const dfs = (nodeId: number) => {
		color.set(nodeId, 1)
		stack.push(nodeId)
		const entry = working.get(nodeId)
		if (entry) {
			for (const parentId of entry.parentIds) {
				const state = color.get(parentId) ?? 0
				if (state === 1) {
					const cycleStart = stack.indexOf(parentId)
					const cycleNodes = stack.slice(cycleStart)
					const culprit = cycleNodes.find((id) => parentEditIndex.has(id))
					const editIdx = culprit !== undefined ? parentEditIndex.get(culprit)! : 0
					throw new InvalidPolicy(`changes[${editIdx}].parents`, 'Role inheritance cycle detected')
				}
				if (state === 0) dfs(parentId)
			}
		}
		stack.pop()
		color.set(nodeId, 2)
	}
	for (const id of working.keys()) {
		if ((color.get(id) ?? 0) === 0) dfs(id)
	}

	// 6. Compute minimal parent SQL operations and cache invalidation set.
	const parentDeletes: number[] = []
	const parentInserts: { readonly childRoleId: number; readonly parentRoleId: number }[] = []
	const changedParentRoles = new Set<number>()

	for (const id of parentsSet) {
		const entry = working.get(id)!
		const before = preCascadeParents.get(id) ?? []
		const isNew = !snapshot.roles.has(id)
		if (!sameNumberList(before, entry.parentIds)) {
			if (!isNew && before.length > 0) parentDeletes.push(id)
			for (const parentRoleId of entry.parentIds) {
				parentInserts.push({ childRoleId: id, parentRoleId })
			}
		}
	}

	for (const [id, entry] of working) {
		const prior = snapshot.roles.get(id)
		if (prior && !sameNumberList(prior.parentIds, entry.parentIds)) {
			changedParentRoles.add(id)
		}
	}

	// 7. Resolve and validate grant and membership changes against working roles.
	const storedChanges: StoredChange[] = []
	for (const [index, change] of changes.entries()) {
		const field = `changes[${index}]`
		switch (change.kind) {
			case 'set-grant': {
				const owner =
					change.owner.kind === 'new-role'
						? ({
								kind: 'role',
								roleId: resolveRef(change.owner, `${field}.owner.ref`),
							} as const)
						: change.owner
				if (owner.kind === 'role' && !working.has(owner.roleId)) {
					throw new InvalidPolicy(
						`${field}.owner.roleId`,
						deletedRolesSeen.has(owner.roleId)
							? 'Role is deleted in this batch'
							: 'Permission role does not exist',
					)
				}
				if (!change.allowInactive) {
					assertPatternActive(catalog, change.definitionKey, change.pattern, `${field}.pattern`)
				}
				assertFutureExpiry(change.expiresAt, now, `${field}.expiresAt`)
				storedChanges.push({
					kind: 'set-grant',
					index,
					row: {
						...storedOwner(owner),
						definitionKey: change.definitionKey,
						pattern: change.pattern,
						...change.scope,
						effect: change.effect,
						expiresAt: change.expiresAt,
					},
				})
				break
			}
			case 'update-grant': {
				if (change.expiresAt !== undefined) {
					assertFutureExpiry(change.expiresAt, now, `${field}.expiresAt`)
				}
				storedChanges.push({
					kind: 'update-grant',
					index,
					grantId: change.grantId,
					allowInactive: change.allowInactive,
					...(change.pattern !== undefined ? { pattern: change.pattern } : {}),
					...(change.scope !== undefined ? { scope: change.scope } : {}),
					...(change.effect !== undefined ? { effect: change.effect } : {}),
					...(change.expiresAt !== undefined ? { expiresAt: change.expiresAt } : {}),
				})
				break
			}
			case 'revoke-grant':
				storedChanges.push({ kind: 'revoke-grant', index, grantId: change.grantId })
				break
			case 'revoke-grant-by-key':
				storedChanges.push({ kind: 'revoke-grant-by-key', index, row: change.row })
				break
			case 'assign-role': {
				const roleField = change.role.kind === 'role' ? `${field}.roleId` : `${field}.roleRef`
				const resolvedRoleId = resolveRef(change.role, roleField)
				requireExplicitRole(resolvedRoleId, roleField)
				if (!working.has(resolvedRoleId)) {
					throw new InvalidPolicy(
						roleField,
						deletedRolesSeen.has(resolvedRoleId)
							? 'Role is deleted in this batch'
							: 'Permission role does not exist',
					)
				}
				assertFutureExpiry(change.expiresAt, now, `${field}.expiresAt`)
				storedChanges.push({
					kind: 'assign-role',
					index,
					row: {
						subjectKey: change.subjectKey,
						roleId: resolvedRoleId,
						...change.scope,
						expiresAt: change.expiresAt,
					},
				})
				break
			}
			case 'update-membership': {
				if (change.expiresAt !== undefined) {
					assertFutureExpiry(change.expiresAt, now, `${field}.expiresAt`)
				}
				storedChanges.push({
					kind: 'update-membership',
					index,
					membershipId: change.membershipId,
					...(change.scope !== undefined ? { scope: change.scope } : {}),
					...(change.expiresAt !== undefined ? { expiresAt: change.expiresAt } : {}),
				})
				break
			}
			case 'revoke-membership':
				storedChanges.push({
					kind: 'revoke-membership',
					index,
					membershipId: change.membershipId,
				})
				break
			case 'revoke-membership-by-key':
				requireExplicitRole(change.row.roleId, `${field}.roleId`)
				storedChanges.push({ kind: 'revoke-membership-by-key', index, row: change.row })
				break
			case 'create-role':
			case 'update-role':
			case 'delete-role':
			case 'set-role-parents':
				break
		}
	}

	const rolesModified =
		roleInserts.length > 0 ||
		roleUpdates.length > 0 ||
		actuallyDeletedRoles.size > 0 ||
		parentDeletes.length > 0 ||
		parentInserts.length > 0

	let nextRoles: ReadonlyMap<number, PermissionRole> | undefined
	if (rolesModified) {
		const built = new Map<number, PermissionRole>()
		for (const [id, entry] of working) {
			built.set(
				id,
				publicRole(
					{
						roleId: entry.roleId,
						name: entry.name,
						rank: entry.rank,
						description: entry.description,
					},
					entry.parentIds,
				),
			)
		}
		nextRoles = built
	}

	const createdRoles =
		createdRefs.size > 0 ? Object.freeze(Object.fromEntries(createdRefs)) : undefined

	return {
		batch: {
			roleInserts,
			roleUpdates,
			roleDeletes: [...actuallyDeletedRoles],
			parentDeletes,
			parentInserts,
			changes: storedChanges,
			allocatedRoles: roleInserts.length,
			validatePattern: (definition, pattern, field) =>
				assertPatternActive(catalog, definition, pattern, field),
		},
		nextRoles,
		nextRoleId,
		createdRoles,
		deletedRoles: actuallyDeletedRoles,
		changedParentRoles,
	}
}
