import {
	formatPluginDefinitionReference,
	parsePluginDefinitionReference,
	type PluginDefinitionAddress,
} from '@pluxel/core'
import {
	formatPermissionScopeId,
	type Perm,
	type PermissionEngine,
} from '@pluxel/services/permissions'
import type { PermissionScopeSelectorDto, PermissionScopeTermDto } from './contracts.ts'
import { fields, textKey } from './input.ts'

export type ContextValues = ReturnType<PermissionEngine.ScopeCatalog['contextValues']>

export interface ScopeTerm {
	readonly ordinal: number
	readonly values: readonly Perm.ScopeValue[]
	readonly set?: ReadonlySet<Perm.ScopeValue>
}

interface StoredSelectorTerm {
	readonly definition?: string
	readonly key: string
	readonly values: readonly string[]
}

const MAX_VALUES = 128

export function encodeStoredSelector(input: PermissionScopeSelectorDto): string {
	return JSON.stringify(
		input.map((term) =>
			term.definition !== undefined
				? {
						definition: formatPluginDefinitionReference(term.definition),
						key: term.key,
						values: term.values,
					}
				: { key: term.key, values: term.values },
		),
	)
}

export function compileSelector(
	scopes: PermissionEngine.ScopeCatalog,
	input: PermissionScopeSelectorDto,
): readonly ScopeTerm[] | undefined {
	const terms: ScopeTerm[] = []
	for (const { definition, key, values } of input) {
		const scope = scopes.scope(formatPermissionScopeId({ definition, key }))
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
export function storedSelector(json: string): PermissionScopeSelectorDto {
	const input: unknown = JSON.parse(json)
	if (!Array.isArray(input)) throw new TypeError('Stored selector must be an array')
	const terms: PermissionScopeTermDto[] = []
	let previous: string | undefined
	for (const term of input as StoredSelectorTerm[]) {
		fields(term, ' definition key values ', 'stored scope term')
		const key = textKey(term.key, 'scope key')
		let definition: PluginDefinitionAddress | undefined
		if (term.definition !== undefined) {
			if (typeof term.definition !== 'string')
				throw new TypeError('Stored scope definition must be a string')
			definition = parsePluginDefinitionReference(term.definition)
		}
		const scopeId = formatPermissionScopeId({ definition, key })
		if (previous !== undefined && previous >= scopeId)
			throw new TypeError('Stored scope keys must be sorted and unique')
		previous = scopeId
		if (!Array.isArray(term.values) || term.values.length === 0 || term.values.length > MAX_VALUES)
			throw new TypeError('Stored scope term has an invalid value count')
		let last: string | undefined
		for (const item of term.values) {
			const value = textKey(item, 'scope value')
			if (last !== undefined && last >= value)
				throw new TypeError('Stored scope values must be sorted and unique')
			last = value
		}
		terms.push(
			definition !== undefined
				? { definition, key, values: term.values }
				: { key, values: term.values },
		)
	}
	return terms
}
