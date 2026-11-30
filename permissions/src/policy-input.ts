import type { Perm, PermissionEngine } from '@pluxel/services/permissions'
import { parsePattern, type PermissionCatalog } from './catalog.ts'
import {
	BASE_ROLE_ID,
	type PermissionGrantKey,
	type PermissionMembershipKey,
	type PermissionSelector,
	type PolicyChange,
} from './contracts.ts'
import {
	definitionKey,
	effect,
	fields,
	integer,
	InvalidPolicy,
	permissionOwner,
	roleId,
	textKey,
} from './input.ts'
import { storedOwner, type StoredChange, type StoredScope } from './policy-store.ts'
import type { PolicySnapshot } from './runtime.ts'
import { sha256 } from './sha256.ts'

export function policyField<T>(field: string, normalize: () => T): T {
	try {
		return normalize()
	} catch (error) {
		if (error instanceof TypeError) throw new InvalidPolicy(field, error.message)
		throw error
	}
}

export function storeSelector(
	scopes: PermissionEngine.Scopes,
	selector: PermissionSelector | undefined,
): StoredScope {
	const native = Array.isArray(selector)
		? scopes.selectorFromDto(selector)
		: (selector as Perm.ScopeSelector | undefined)
	const terms = scopes.serialize(native)
	const selectorJson = JSON.stringify(terms)
	const single = terms.length === 1 && terms[0]!.values.length === 1 ? terms[0] : undefined
	return {
		selectorJson,
		selectorHash: terms.length > 0 ? sha256(selectorJson) : '',
		primaryScopeKey: single?.key ?? null,
		primaryScopeVal: single?.values[0] ?? null,
	}
}

function grantKey(input: PermissionGrantKey, scopes: PermissionEngine.Scopes, field: string) {
	return {
		...storedOwner(policyField(`${field}.owner`, () => permissionOwner(input.owner))),
		definitionKey: policyField(`${field}.definition`, () => definitionKey(input.definition)),
		pattern: policyField(`${field}.pattern`, () => parsePattern(input.pattern)),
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

type NormalizedChange = StoredChange & { readonly allowInactive?: boolean }

export function normalizeChange(
	change: PolicyChange,
	catalog: PermissionCatalog,
	index: number,
): NormalizedChange {
	const field = `changes[${index}]`
	const assertFields = (names: string) =>
		policyField(field, () => fields(change, names, 'policy change'))
	switch (change?.kind) {
		case 'set-grant':
			assertFields(' kind owner definition pattern selector effect expiresAt allowInactive ')
			if (change.allowInactive !== undefined && typeof change.allowInactive !== 'boolean')
				throw new InvalidPolicy(`${field}.allowInactive`, 'allowInactive must be a boolean')
			return {
				kind: change.kind,
				allowInactive: change.allowInactive === true,
				row: {
					...grantKey(change, catalog.scopes, field),
					effect: policyField(`${field}.effect`, () => effect(change.effect)),
					expiresAt: change.expiresAt ?? null,
				},
			}
		case 'revoke-grant':
			assertFields(' kind grantId ')
			return {
				kind: change.kind,
				grantId: policyField(`${field}.grantId`, () => integer(change.grantId, 'grantId', 1)),
			}
		case 'revoke-grant-by-key':
			assertFields(' kind owner definition pattern selector ')
			return { kind: change.kind, row: grantKey(change, catalog.scopes, field) }
		case 'assign-role':
			assertFields(' kind subjectKey roleId selector expiresAt ')
			return {
				kind: change.kind,
				row: {
					...membershipKey(change, catalog.scopes, field),
					expiresAt: change.expiresAt ?? null,
				},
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

export function validateChanges(
	changes: readonly NormalizedChange[],
	catalog: PermissionCatalog,
	snapshot: PolicySnapshot,
	now: number,
): void {
	catalog.refresh()
	for (const [index, change] of changes.entries()) {
		const field = `changes[${index}]`
		if (change.kind === 'set-grant') {
			const { ownerKind, ownerId, definitionKey: definition, pattern } = change.row
			if (ownerKind === 'role') requireRole(snapshot, Number(ownerId), `${field}.owner.roleId`)
			if (!change.allowInactive && catalog.expand(definition, pattern).next().done)
				throw new InvalidPolicy(
					`${field}.pattern`,
					catalog.entries(definition).next().done
						? 'Plugin definition has no active actions'
						: 'Pattern matches no active action of this definition',
				)
		}
		if (change.kind === 'assign-role' || change.kind === 'revoke-membership-by-key') {
			requireExplicitRole(change.row.roleId, `${field}.roleId`)
			if (change.kind === 'assign-role') requireRole(snapshot, change.row.roleId, `${field}.roleId`)
		}
		if (change.kind === 'set-grant' || change.kind === 'assign-role') {
			const { expiresAt } = change.row
			if (
				expiresAt !== null &&
				(!Number.isSafeInteger(expiresAt) || expiresAt <= now || expiresAt < 0)
			)
				throw new InvalidPolicy(
					`${field}.expiresAt`,
					'Expiry must be Unix milliseconds after the current time',
				)
		}
	}
}
