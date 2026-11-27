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

interface ContextEntry {
	readonly ordinal: number
	readonly value: ScopeValue
}

interface ValueEntry extends ContextEntry {
	readonly owner: object
	readonly key: string
}

const tokenIssuer = Symbol('Permissions scope tokens')
let readValue: (token: ScopeValueToken, owner: object) => ValueEntry
let readContext: (token: PermissionContext, owner: object) => ContextValues

class ValueToken {
	readonly #entry: ValueEntry

	constructor(issuer: symbol, entry: ValueEntry) {
		if (issuer !== tokenIssuer) throw new TypeError('Expected a registered scope value')
		this.#entry = entry
	}

	static {
		Object.freeze(this.prototype)
		readValue = (token, owner) => {
			if (token && typeof token === 'object' && #entry in token && token.#entry.owner === owner)
				return token.#entry
			throw new TypeError('Context value belongs to another Permissions node or generation')
		}
	}
}

/** The first two values avoid an entries array and an iterator on ordinary events. */
export class ContextValues {
	readonly size: number
	#restByOrdinal: ReadonlyMap<number, ScopeValue> | undefined

	constructor(
		readonly first: ContextEntry | undefined,
		readonly second: ContextEntry | undefined,
		readonly rest: readonly ContextEntry[] | undefined,
	) {
		this.size = rest ? rest.length + 2 : second ? 2 : first ? 1 : 0
	}

	at(index: number): ContextEntry {
		if (index === 0) return this.first!
		if (index === 1) return this.second!
		return this.rest![index - 2]!
	}

	get(ordinal: number): ScopeValue | undefined {
		const { first, second, rest } = this
		if (first?.ordinal === ordinal) return first.value
		if (second?.ordinal === ordinal) return second.value
		if (!rest) return undefined
		if (rest.length > 6) {
			// Bound lookup cost when a Selector tests many different dimensions.
			if (!this.#restByOrdinal) {
				const values = new Map<number, ScopeValue>()
				for (const entry of rest) values.set(entry.ordinal, entry.value)
				this.#restByOrdinal = values
			}
			return this.#restByOrdinal.get(ordinal)
		}
		for (const entry of rest) if (entry.ordinal === ordinal) return entry.value
		return undefined
	}
}

class ContextToken {
	readonly #owner: object
	readonly #values: ContextValues

	constructor(issuer: symbol, owner: object, values: ContextValues) {
		if (issuer !== tokenIssuer) throw new TypeError('Expected a Permissions context')
		this.#owner = owner
		this.#values = values
	}

	static {
		Object.freeze(this.prototype)
		readContext = (token, owner) => {
			if (token && typeof token === 'object' && #owner in token && token.#owner === owner)
				return token.#values
			throw new TypeError('Context belongs to another Permissions node or generation')
		}
	}
}

const definitions = new WeakSet<object>()
const selectors = new WeakMap<ScopeSelector, readonly Term[]>()
const MAX_VALUES = 128
const emptyContext = new ContextValues(undefined, undefined, undefined)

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
	readonly #identity = {}
	readonly #empty = Object.freeze(
		new ContextToken(tokenIssuer, this.#identity, emptyContext),
	) as unknown as PermissionContext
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
		const owner = this.#identity
		const ordinal = this.#byName.size
		const token: ScopeKey<T> = Object.freeze({
			key,
			value(value: T) {
				return new ValueToken(tokenIssuer, {
					owner,
					ordinal,
					key,
					value: codec.normalize(value),
				}) as unknown as ScopeValueToken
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
			ordinal,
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
		if (tokens.length === 0) return this.#empty
		const first = readValue(tokens[0]!, this.#identity)
		const second = tokens.length > 1 ? readValue(tokens[1]!, this.#identity) : undefined
		if (second?.ordinal === first.ordinal) throw new TypeError(`Duplicate scope key: ${second.key}`)
		let rest: ContextEntry[] | undefined
		if (tokens.length > 2) {
			rest = []
			const used = new Set([first.ordinal, second!.ordinal])
			for (let index = 2; index < tokens.length; index++) {
				const entry = readValue(tokens[index]!, this.#identity)
				if (used.has(entry.ordinal)) throw new TypeError(`Duplicate scope key: ${entry.key}`)
				used.add(entry.ordinal)
				rest.push(entry)
			}
		}
		return this.bindContext(first, second, rest)
	}

	private bindContext(
		first: ContextEntry | undefined,
		second: ContextEntry | undefined,
		rest: readonly ContextEntry[] | undefined,
	): PermissionContext {
		return new ContextToken(
			tokenIssuer,
			this.#identity,
			new ContextValues(first, second, rest),
		) as unknown as PermissionContext
	}

	contextValues(context: PermissionContext | undefined): ContextValues {
		return context === undefined ? emptyContext : readContext(context, this.#identity)
	}

	contextFromDto(input: SerializedScopeSelector): PermissionContext {
		const entries = this.decodeDto(input).map(({ scope, values }) => {
			if (values.length !== 1) throw new TypeError('Context requires one value per scope key')
			return { ordinal: scope.ordinal, value: values[0]! }
		})
		if (entries.length === 0) return this.#empty
		return this.bindContext(
			entries[0],
			entries[1],
			entries.length > 2 ? entries.slice(2) : undefined,
		)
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

	contextResources(context: ContextValues): readonly PermissionScopeResource[] {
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
