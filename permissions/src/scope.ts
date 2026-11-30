import type { PermissionEngine } from '@pluxel/services/permissions'
import type { SerializedScopeSelector } from './contracts.ts'
import { fields, textKey } from './input.ts'

export type ScopeValue = string | number | bigint
export type ContextValues = ReturnType<PermissionEngine.Scopes['contextValues']>

export interface ScopeTerm {
	readonly ordinal: number
	readonly values: readonly ScopeValue[]
	readonly set?: ReadonlySet<ScopeValue>
}

const MAX_VALUES = 128

export function compileSelector(
	scopes: PermissionEngine.Scopes,
	input: SerializedScopeSelector,
): readonly ScopeTerm[] | undefined {
	const terms: ScopeTerm[] = []
	for (const { key, values } of input) {
		const scope = scopes.scope(key)
		if (!scope) return undefined
		const decoded = values.map(scope.codec.decodeText)
		terms.push({
			ordinal: scope.ordinal,
			values: decoded,
			...(decoded.length > 4 ? { set: new Set(decoded) } : {}),
		})
	}
	return terms
}

export function matchesScope(terms: readonly ScopeTerm[], context: ContextValues): boolean {
	for (const { ordinal, values, set } of terms) {
		const value = context.get(ordinal)
		if (value === undefined || !(set ? set.has(value) : values.includes(value))) return false
	}
	return true
}

/** Stored selectors can refer to offline keys, but their structure must still be valid. */
export function storedSelector(json: string): SerializedScopeSelector {
	const input: unknown = JSON.parse(json)
	if (!Array.isArray(input)) throw new TypeError('Stored selector must be an array')
	let previous: string | undefined
	for (const term of input as SerializedScopeSelector) {
		fields(term, ' key values ', 'stored scope term')
		const key = textKey(term.key, 'scope key')
		if (previous !== undefined && previous >= key)
			throw new TypeError('Stored scope keys must be sorted and unique')
		previous = key
		if (!Array.isArray(term.values) || term.values.length === 0 || term.values.length > MAX_VALUES)
			throw new TypeError('Stored scope term has an invalid value count')
		let last: string | undefined
		for (const item of term.values) {
			const value = textKey(item, 'scope value')
			if (last !== undefined && last >= value)
				throw new TypeError('Stored scope values must be sorted and unique')
			last = value
		}
	}
	return input as SerializedScopeSelector
}
