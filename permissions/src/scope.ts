import type {
	PermissionScope,
	PermissionScopeResource,
	SerializedScopeSelector,
} from './contracts.ts'
import { compareText, fields, textKey } from './input.ts'

export type ScopeValue = string | number | bigint

export interface ScopeCodec<T extends ScopeValue> {
	readonly name: PermissionScope['codec']
	readonly normalize: (value: unknown) => T
	readonly encodeText: (value: T) => string
	readonly decodeText: (text: string) => T
}

function canonicalNumber<T>(
	text: string,
	parse: (value: string) => T,
	encode: (value: T) => string,
): T {
	if (!/^-?(0|[1-9][0-9]*)$/.test(text))
		throw new TypeError('Scope value must use canonical decimal text')
	const value = parse(text)
	if (encode(value) !== text) throw new TypeError('Scope value must use canonical decimal text')
	return value
}

const stringId: ScopeCodec<string> = Object.freeze({
	name: 'stringId',
	normalize: (value: unknown) => textKey(value, 'scope value'),
	encodeText: (value: string) => textKey(value, 'scope value'),
	decodeText: (value: string) => textKey(value, 'scope value'),
})

function normalizeInteger(value: unknown): number {
	if (typeof value !== 'number' || !Number.isSafeInteger(value))
		throw new TypeError('Scope value must be a safe integer')
	return value === 0 ? 0 : value
}

function normalizeBigInt(value: unknown): bigint {
	if (typeof value !== 'bigint') throw new TypeError('Scope value must be a bigint')
	return value
}

export const codecs = Object.freeze({
	stringId,
	integerId: Object.freeze<ScopeCodec<number>>({
		name: 'integerId',
		normalize: normalizeInteger,
		encodeText: (value) => String(normalizeInteger(value)),
		decodeText: (text) => canonicalNumber(text, (value) => normalizeInteger(Number(value)), String),
	}),
	bigintId: Object.freeze<ScopeCodec<bigint>>({
		name: 'bigintId',
		normalize: normalizeBigInt,
		encodeText: (value) => String(normalizeBigInt(value)),
		decodeText: (text) => canonicalNumber(text, BigInt, String),
	}),
})

declare const definitionBrand: unique symbol
declare const selectorBrand: unique symbol
declare const valueBrand: unique symbol
declare const contextBrand: unique symbol

export interface ScopeKeyDefinition<T extends ScopeValue> {
	readonly key: string
	readonly codec: ScopeCodec<T>
	readonly [definitionBrand]: true
}

export type ScopeSelector = { readonly [selectorBrand]: true }
export type ScopeValueToken = { readonly [valueBrand]: true }
export type PermissionContext = { readonly [contextBrand]: true }

export interface ScopeKey<T extends ScopeValue> {
	readonly key: string
	value(value: T): ScopeValueToken
	eq(value: T): ScopeSelector
	oneOf(values: readonly T[]): ScopeSelector
}

interface RegisteredScope {
	readonly ordinal: number
	readonly key: string
	readonly codec: {
		readonly name: PermissionScope['codec']
		encodeText(value: ScopeValue): string
		decodeText(text: string): ScopeValue
	}
	readonly codecIdentity: object
	readonly token: ScopeKey<ScopeValue>
}

export interface ScopeTerm {
	readonly ordinal: number
	readonly values: readonly ScopeValue[]
	readonly set?: ReadonlySet<ScopeValue>
}

interface Term {
	readonly scope: RegisteredScope
	readonly values: readonly ScopeValue[]
}

const definitions = new WeakSet<object>()
const selectors = new WeakMap<ScopeSelector, readonly Term[]>()
const contextTokens = new WeakMap<ScopeValueToken, { scope: RegisteredScope; value: ScopeValue }>()
const MAX_VALUES = 128
const emptyContext: ReadonlyMap<number, ScopeValue> = new Map()

export function defineScopeKey<T extends ScopeValue>(
	key: string,
	codec: ScopeCodec<T>,
): ScopeKeyDefinition<T> {
	textKey(key, 'scope key')
	if (!Object.values(codecs).some((known) => Object.is(known, codec)))
		throw new TypeError('Scope key requires a codec from codecs')
	const definition = Object.freeze({ key, codec }) as ScopeKeyDefinition<T>
	definitions.add(definition)
	return definition
}

export const DEFAULT_SCOPE = defineScopeKey('scope', codecs.stringId)

function selector(terms: readonly Term[]): ScopeSelector {
	const token = Object.freeze({}) as ScopeSelector
	selectors.set(token, terms)
	return token
}

function selectorTerms(token: ScopeSelector): readonly Term[] {
	const terms = selectors.get(token)
	if (!terms) throw new TypeError('Expected a registered scope selector')
	return terms
}

function uniqueTerms(terms: readonly Term[]): readonly Term[] {
	const keys = new Set<string>()
	for (const { scope } of terms) {
		if (keys.has(scope.key)) throw new TypeError(`Duplicate scope key: ${scope.key}`)
		keys.add(scope.key)
	}
	return terms
}

export function allOf(...terms: readonly ScopeSelector[]): ScopeSelector {
	return selector(uniqueTerms(terms.flatMap(selectorTerms)))
}

export class ScopeRegistry {
	readonly #byName = new Map<string, RegisteredScope>()
	readonly #contexts = new WeakMap<PermissionContext, ReadonlyMap<number, ScopeValue>>()
	readonly defaultScope: ScopeKey<string>

	constructor(private readonly changed: () => void) {
		this.defaultScope = this.register(DEFAULT_SCOPE)
	}

	register<T extends ScopeValue>(definition: ScopeKeyDefinition<T>): ScopeKey<T> {
		if (!definitions.has(definition))
			throw new TypeError('Expected a definition from defineScopeKey')
		const { key, codec } = definition
		const existing = this.#byName.get(key)
		if (existing) {
			if (existing.codecIdentity !== codec)
				throw new TypeError(`Conflicting codecs for scope key ${key}`)
			return existing.token as ScopeKey<T>
		}
		const token: ScopeKey<T> = Object.freeze({
			key,
			value(value: T) {
				const valueToken = Object.freeze({}) as ScopeValueToken
				contextTokens.set(valueToken, { scope, value: codec.normalize(value) })
				return valueToken
			},
			eq(value: T) {
				return selector([{ scope, values: [codec.normalize(value)] }])
			},
			oneOf(items: readonly T[]) {
				if (!Array.isArray(items) || items.length === 0 || items.length > MAX_VALUES)
					throw new TypeError(`oneOf requires 1 to ${MAX_VALUES} values`)
				return selector([{ scope, values: [...new Set(Array.from(items, codec.normalize))] }])
			},
		})
		// All codecs accept and validate an unknown input at runtime. The registry is heterogeneous.
		const scope: RegisteredScope = {
			key,
			ordinal: this.#byName.size,
			codec: {
				name: codec.name,
				encodeText: (value) => codec.encodeText(codec.normalize(value)),
				decodeText: codec.decodeText,
			},
			codecIdentity: codec,
			token,
		}
		this.#byName.set(key, scope)
		this.changed()
		return token
	}

	context(tokens: readonly ScopeValueToken[]): PermissionContext {
		const map = new Map<number, ScopeValue>()
		for (const token of tokens) {
			const term = contextTokens.get(token)
			if (!term || this.#byName.get(term.scope.key) !== term.scope)
				throw new TypeError('Context value belongs to another Permissions node or generation')
			if (map.has(term.scope.ordinal)) throw new TypeError(`Duplicate scope key: ${term.scope.key}`)
			map.set(term.scope.ordinal, term.value)
		}
		return this.bindContext(map)
	}

	private bindContext(map: Map<number, ScopeValue>): PermissionContext {
		const context = Object.freeze({}) as PermissionContext
		this.#contexts.set(context, map)
		return context
	}

	contextValues(context: PermissionContext | undefined): ReadonlyMap<number, ScopeValue> {
		if (context === undefined) return emptyContext
		const map = this.#contexts.get(context)
		if (!map) throw new TypeError('Context belongs to another Permissions node or generation')
		return map
	}

	contextFromDto(input: SerializedScopeSelector): PermissionContext {
		const map = new Map<number, ScopeValue>()
		for (const { scope, values } of this.decodeDto(input)) {
			if (values.length !== 1) throw new TypeError('Context requires one value per scope key')
			map.set(scope.ordinal, values[0]!)
		}
		return this.bindContext(map)
	}

	selectorFromDto(input: SerializedScopeSelector): ScopeSelector {
		return selector(this.decodeDto(input))
	}

	private decodeDto(input: SerializedScopeSelector): readonly Term[] {
		if (!Array.isArray(input)) throw new TypeError('Scope selector must be an array')
		const terms = Array.from(input as SerializedScopeSelector, (term) => {
			fields(term, ' key values ', 'scope term')
			const scope = this.#byName.get(textKey(term.key, 'scope key'))
			if (!scope) throw new TypeError(`Unknown scope key: ${term.key}`)
			if (
				!Array.isArray(term.values) ||
				term.values.length === 0 ||
				term.values.length > MAX_VALUES
			)
				throw new TypeError(`Scope term requires 1 to ${MAX_VALUES} values`)
			return {
				scope,
				values: Array.from(term.values, (value) =>
					scope.codec.decodeText(textKey(value, 'scope value')),
				),
			}
		})
		return uniqueTerms(terms)
	}

	serialize(input: ScopeSelector | undefined): SerializedScopeSelector {
		if (input === undefined) return []
		return selectorTerms(input)
			.map(({ scope, values }) => {
				if (this.#byName.get(scope.key) !== scope)
					throw new TypeError('Selector belongs to another Permissions node or generation')
				return {
					key: scope.key,
					values: [...new Set(values.map(scope.codec.encodeText))].sort(compareText),
				}
			})
			.sort((a, b) => compareText(a.key, b.key))
	}

	compile(input: SerializedScopeSelector): readonly ScopeTerm[] | undefined {
		const terms: ScopeTerm[] = []
		for (const { key, values } of input) {
			const scope = this.#byName.get(key)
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

	contextResources(context: ReadonlyMap<number, ScopeValue>): readonly PermissionScopeResource[] {
		const pairs: PermissionScopeResource[] = []
		for (const scope of this.#byName.values()) {
			const value = context.get(scope.ordinal)
			if (value !== undefined) pairs.push({ key: scope.key, value: scope.codec.encodeText(value) })
		}
		return pairs
	}

	resource(input: PermissionScopeResource): PermissionScopeResource {
		fields(input, ' key value ', 'scope resource')
		const key = textKey(input.key, 'scope key')
		const value = textKey(input.value, 'scope value')
		this.#byName.get(key)?.codec.decodeText(value)
		return { key, value }
	}

	list(): PermissionScope[] {
		return [...this.#byName.values()].map(({ key, codec }) => ({ key, codec: codec.name }))
	}
}

export function matchesScope(
	terms: readonly ScopeTerm[],
	context: ReadonlyMap<number, ScopeValue>,
): boolean {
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
