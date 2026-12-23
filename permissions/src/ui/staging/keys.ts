import { formatPluginDefinitionReference, type PluginDefinitionAddress } from '@pluxel/core'
import { formatPermissionScopeId } from '@pluxel/services/permissions'
import {
	ALL_PERMISSIONS_DEFINITION,
	BASE_ROLE_ID,
	type PermissionChangeOwner,
	type PermissionGrantDefinition,
	type PermissionRoleRef,
	type PermissionScopeSelectorDto,
} from '../../contracts.ts'
import type { EntitySelection } from './types.ts'

export function roleRefKey(ref: PermissionRoleRef): string {
	return ref.kind === 'role' ? `role:${ref.roleId}` : `new:${ref.ref}`
}

export function ownerRefKey(owner: PermissionChangeOwner): string {
	switch (owner.kind) {
		case 'role':
			return `role:${owner.roleId}`
		case 'new-role':
			return `new:${owner.ref}`
		case 'subject':
			return `subject:${owner.subjectKey}`
	}
}

export function selectionKey(selection: EntitySelection): string {
	return ownerRefKey(selection)
}

export function normalizeSelector(
	selector: PermissionScopeSelectorDto,
): PermissionScopeSelectorDto {
	const map = new Map<
		string,
		{
			readonly definition?: PluginDefinitionAddress
			readonly key: string
			readonly values: Set<string>
		}
	>()
	for (const term of selector) {
		const key = term.key.trim()
		if (!key) continue
		const scopeId = formatPermissionScopeId({ definition: term.definition, key })
		let entry = map.get(scopeId)
		for (const raw of term.values) {
			const val = raw.trim()
			if (!val) continue
			if (!entry) {
				entry = {
					...(term.definition ? { definition: term.definition } : {}),
					key,
					values: new Set(),
				}
				map.set(scopeId, entry)
			}
			entry.values.add(val)
		}
	}
	const sortedEntries = [...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
	const normalized: {
		readonly definition?: PluginDefinitionAddress
		readonly key: string
		readonly values: readonly string[]
	}[] = []
	for (const [, entry] of sortedEntries) {
		const sortedValues = [...entry.values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
		normalized.push(
			entry.definition
				? { definition: entry.definition, key: entry.key, values: sortedValues }
				: { key: entry.key, values: sortedValues },
		)
	}
	return normalized
}

export function selectorKey(selector: PermissionScopeSelectorDto): string {
	return JSON.stringify(
		normalizeSelector(selector).map((term) => [
			formatPermissionScopeId({ definition: term.definition, key: term.key }),
			term.values,
		]),
	)
}

export function selectorsEqual(
	left: PermissionScopeSelectorDto,
	right: PermissionScopeSelectorDto,
): boolean {
	return selectorKey(left) === selectorKey(right)
}

export function mergeSelectorTerms(
	base: PermissionScopeSelectorDto,
	extra: PermissionScopeSelectorDto,
): PermissionScopeSelectorDto {
	return normalizeSelector([...base, ...extra])
}

export function normalizeDescription(value: string | null | undefined): string | null | undefined {
	if (value === undefined) return undefined
	if (value === null) return null
	const trimmed = value.trim()
	return trimmed.length === 0 ? null : trimmed
}

export function sortRoleRefs(refs: readonly PermissionRoleRef[]): readonly PermissionRoleRef[] {
	const dedup = new Map<string, PermissionRoleRef>()
	for (const ref of refs) {
		if (ref.kind === 'role' && ref.roleId === BASE_ROLE_ID) continue
		dedup.set(roleRefKey(ref), ref)
	}
	return [...dedup.values()].sort((a, b) => {
		const ka = roleRefKey(a)
		const kb = roleRefKey(b)
		return ka < kb ? -1 : ka > kb ? 1 : 0
	})
}

export function roleRefListsEqual(
	left: readonly PermissionRoleRef[],
	right: readonly PermissionRoleRef[],
): boolean {
	const a = sortRoleRefs(left)
	const b = sortRoleRefs(right)
	if (a.length !== b.length) return false
	for (let index = 0; index < a.length; index++) {
		if (roleRefKey(a[index]!) !== roleRefKey(b[index]!)) return false
	}
	return true
}

export function grantIdentityKey(
	owner: PermissionChangeOwner,
	definition: PermissionGrantDefinition,
	pattern: string,
	selector: PermissionScopeSelectorDto,
): string {
	return JSON.stringify([
		ownerRefKey(owner),
		definition === ALL_PERMISSIONS_DEFINITION
			? ALL_PERMISSIONS_DEFINITION
			: formatPluginDefinitionReference(definition),
		pattern,
		selectorKey(selector),
	])
}

export function membershipIdentityKey(
	subjectKey: string,
	role: PermissionRoleRef,
	selector: PermissionScopeSelectorDto,
): string {
	return JSON.stringify([subjectKey, roleRefKey(role), selectorKey(selector)])
}
