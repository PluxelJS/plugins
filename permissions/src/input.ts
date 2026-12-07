import { formatPluginDefinitionReference, parsePluginDefinitionAddress } from '@pluxel/core'
import {
	createContext,
	parseScopeId,
	type ActionDef,
	type ActionPatternDef,
	type Perm,
	type PermissionEngine,
} from '@pluxel/services/permissions'
import { parseAction, parsePattern } from './catalog.ts'
import type {
	PermissionEffect,
	PermissionOwner,
	PermissionRequest,
	PermissionScopeFilter,
	PermissionScopeInput,
	PermissionScopeResource,
	PermissionSubjectRequest,
} from './contracts.ts'
import type { RequestKeys } from './runtime.ts'

function requirePlainObject(input: unknown, label: string): asserts input is object {
	if (!input || typeof input !== 'object') throw new TypeError(`${label} must be an object`)
	const prototype = Object.getPrototypeOf(input)
	if (prototype !== Object.prototype && prototype !== null)
		throw new TypeError(`${label} must be a plain object`)
}

export function fields(input: unknown, names: string, label = 'request'): void {
	requirePlainObject(input, label)
	for (const key of Reflect.ownKeys(input)) {
		if (typeof key !== 'string' || !key || key.includes(' ') || !names.includes(` ${key} `))
			throw new TypeError(`Unexpected ${label} field: ${String(key)}`)
	}
}

const nativeIsWellFormed = String.prototype.isWellFormed

export function isWellFormedText(value: unknown): value is string {
	return (
		typeof value === 'string' &&
		value.length > 0 &&
		(nativeIsWellFormed ? nativeIsWellFormed.call(value) : !/[\ud800-\udfff]/u.test(value))
	)
}

export function isTextKey(value: unknown): value is string {
	return isWellFormedText(value) && !value.includes('\0')
}

export function textKey(value: unknown, field: string): string {
	if (!isTextKey(value))
		throw new TypeError(`${field} must be a non-empty, well-formed string without NUL`)
	return value
}

export function integer(value: unknown, field: string, min: number): number {
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min)
		throw new TypeError(`${field} must be a safe integer ≥ ${min}`)
	return value === 0 ? 0 : value
}

export function roleId(value: unknown): number {
	return integer(value, 'roleId', 1)
}

export function rank(value: unknown): number | null {
	return value === null ? null : integer(value, 'rank', 0)
}

export function revision(value: unknown): number {
	return integer(value, 'expectedRevision', 0)
}

export function effect(value: unknown): PermissionEffect {
	if (value !== 'allow' && value !== 'deny') throw new TypeError('effect must be allow or deny')
	return value
}

export function definitionKey(value: unknown): string {
	return formatPluginDefinitionReference(parsePluginDefinitionAddress(value))
}

export function permissionOwner(input: PermissionOwner): PermissionOwner {
	if (input?.kind === 'role') {
		fields(input, ' kind roleId ', 'owner')
		return { kind: 'role', roleId: roleId(input.roleId) }
	}
	if (input?.kind === 'subject') {
		fields(input, ' kind subjectKey ', 'owner')
		return { kind: 'subject', subjectKey: textKey(input.subjectKey, 'subjectKey') }
	}
	throw new TypeError('owner.kind must be role or subject')
}

export function contextKeys(scopes: PermissionEngine.Scopes, event: Perm.Context): RequestKeys {
	const context = scopes.contextValues(event)
	const { subjectKey, signal } = event
	signal?.throwIfAborted()
	return { subjectKey, context, signal, event }
}

export function isNativeContext(input: unknown): input is Perm.Context {
	return Boolean(input && typeof input === 'object' && 'toScopes' in input)
}

function normalizeScopeInputs(
	scopes: PermissionEngine.Scopes,
	subjectKey: string,
	input: readonly PermissionScopeInput[] | undefined,
): readonly PermissionScopeResource[] | undefined {
	if (input === undefined) return undefined
	if (!Array.isArray(input)) throw new TypeError('Permission scopes must be an array')
	let hasTuple = false
	for (let i = 0; i < input.length; i++) {
		if (Array.isArray(input[i])) {
			hasTuple = true
			break
		}
	}
	if (!hasTuple) return input as readonly PermissionScopeResource[]
	return input.map((item) => {
		if (!Array.isArray(item)) return item as PermissionScopeResource
		const probe = createContext(subjectKey, { scopes: [item as unknown as Perm.ScopeEntry] })
		scopes.contextValues(probe)
		return probe.toScopes()[0]!
	})
}

export function resolveScopeFilter(
	scopes: PermissionEngine.Scopes,
	input: PermissionScopeFilter,
): PermissionScopeResource {
	const hasScope = 'scope' in input && input.scope !== undefined
	const hasScopeId = 'scopeId' in input && input.scopeId !== undefined
	if (hasScope) {
		if ('scopeId' in input || 'definition' in input || 'key' in input || 'value' in input) {
			throw new TypeError('scope cannot be combined with scopeId, definition, key, or value')
		}
		const probe = createContext('scope', { scopes: [input.scope] })
		scopes.contextValues(probe)
		const [resource] = probe.toScopes()
		return scopes.resource(resource!)
	}
	if (hasScopeId) {
		if ('scope' in input || 'definition' in input || 'key' in input) {
			throw new TypeError('scopeId cannot be combined with scope, definition, or key')
		}
		const parsed = parseScopeId(input.scopeId)
		return scopes.resource(
			parsed.definition !== undefined
				? { definition: parsed.definition, key: parsed.key, value: input.value }
				: { key: parsed.key, value: input.value },
		)
	}
	if ('scope' in input || 'scopeId' in input) {
		throw new TypeError('scope or scopeId must be defined when provided')
	}
	return scopes.resource(
		input.definition !== undefined
			? { definition: input.definition, key: input.key, value: input.value }
			: { key: input.key, value: input.value },
	)
}

export function parseActionDef(value: unknown): {
	readonly definitionKey: string
	readonly name: string
} {
	fields(value, ' definition action description defaultEffect scopes ', 'permission action')
	const def = value as ActionDef
	return {
		definitionKey: definitionKey(def.definition),
		name: parseAction(def.action),
	}
}

export function parseGrantTargetDef(target: unknown): {
	readonly definitionKey: string
	readonly pattern: string
} {
	if (!target || typeof target !== 'object') {
		throw new TypeError('Grant target must be an ActionDef or ActionPatternDef')
	}
	if ('pattern' in target && !('action' in target)) {
		fields(target, ' definition pattern ', 'grant target')
		const def = target as ActionPatternDef
		return {
			definitionKey: definitionKey(def.definition),
			pattern: parsePattern(def.pattern),
		}
	}
	if ('action' in target && !('pattern' in target)) {
		const { definitionKey: defKey, name } = parseActionDef(target)
		return { definitionKey: defKey, pattern: name }
	}
	throw new TypeError('Grant target must be an ActionDef or ActionPatternDef')
}

export function resolveActionTarget(input: {
	readonly definition?: unknown
	readonly action?: unknown
}): { readonly definitionKey: string; readonly name: string } {
	if (typeof input.action === 'object' && input.action !== null) {
		if ('definition' in input && input.definition !== undefined) {
			throw new TypeError('definition cannot be combined with an ActionDef target')
		}
		return parseActionDef(input.action)
	}
	return {
		definitionKey: definitionKey(input.definition),
		name: parseAction(input.action),
	}
}

export function resolveBatchActionTarget(entry: unknown): {
	readonly definitionKey: string
	readonly name: string
} {
	if (!entry || typeof entry !== 'object') {
		throw new TypeError('permission address must be an object')
	}
	if (
		'action' in entry &&
		typeof (entry as { action?: unknown }).action === 'object' &&
		(entry as { action?: unknown }).action !== null
	) {
		fields(entry, ' action ', 'permission address')
		return parseActionDef((entry as { action: unknown }).action)
	}
	if ('description' in entry || 'defaultEffect' in entry || 'scopes' in entry) {
		return parseActionDef(entry)
	}
	fields(entry, ' definition action ', 'permission address')
	const address = entry as { definition: unknown; action: unknown }
	return {
		definitionKey: definitionKey(address.definition),
		name: parseAction(address.action),
	}
}

export function decisionContextDto(
	scopes: PermissionEngine.Scopes,
	input: PermissionSubjectRequest,
): Perm.Context {
	requirePlainObject(input, 'request')
	const keys = Reflect.ownKeys(input)
	for (let i = 0; i < keys.length; i++) {
		const key = keys[i]
		if (key !== 'subjectKey' && key !== 'scopes' && key !== 'signal')
			throw new TypeError(`Unexpected request field: ${String(key)}`)
	}
	const resources = normalizeScopeInputs(scopes, input.subjectKey, input.scopes)
	return scopes.contextFromDto(input.subjectKey, resources, input.signal)
}

export function requestKeys(
	scopes: PermissionEngine.Scopes,
	input: PermissionRequest,
): RequestKeys {
	fields(input, ' subjectKey scopes context signal ')
	if ('context' in input) {
		if ('subjectKey' in input || 'scopes' in input || 'signal' in input)
			throw new TypeError('context cannot be combined with subjectKey, scopes or signal')
		return contextKeys(scopes, input.context!)
	}
	const resources = normalizeScopeInputs(scopes, input.subjectKey, input.scopes)
	return contextKeys(scopes, scopes.contextFromDto(input.subjectKey, resources, input.signal))
}

export function compareText(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0
}

export class InvalidPolicy extends Error {
	constructor(
		readonly field: string,
		message: string,
	) {
		super(message)
	}
}
