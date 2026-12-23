import {
	formatPluginDefinitionReference,
	resolvePluginDefinitionAddress,
	type PluginDefinitionTarget,
} from '@pluxel/core'
import {
	parsePermissionScopeId,
	type Perm,
	type PermissionEngine,
} from '@pluxel/services/permissions'
import { parseAction, parsePattern } from './catalog.ts'
import {
	ALL_PERMISSIONS_DEFINITION,
	type PermissionActionAddress,
	type PermissionContextInput,
	type PermissionGrantTarget,
	type PermissionOwner,
	type PermissionScopeFilter,
	type PermissionScopeInput,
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

export function effect(value: unknown): Perm.ActionEffect {
	if (value !== 'allow' && value !== 'deny') throw new TypeError('effect must be allow or deny')
	return value
}

export function optionalSignal(value: unknown): AbortSignal | undefined {
	if (value === undefined) return undefined
	if (!(value instanceof AbortSignal)) throw new TypeError('signal must be an AbortSignal')
	return value
}

export function definitionKey(value: unknown): string {
	const raw =
		value !== null &&
		typeof value === 'object' &&
		'definition' in value &&
		'actions' in value &&
		'scopes' in value
			? (value as { readonly definition: PluginDefinitionTarget }).definition
			: (value as PluginDefinitionTarget)
	return formatPluginDefinitionReference(resolvePluginDefinitionAddress(raw))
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

export function contextKeys(
	scopes: PermissionEngine.ScopeCatalog,
	event: Perm.Context,
): RequestKeys {
	const context = scopes.contextValues(event)
	const { subjectKey, signal } = event
	signal?.throwIfAborted()
	return { subjectKey, context, signal, event }
}

export function isNativeContext(input: unknown): input is Perm.Context {
	return Boolean(input && typeof input === 'object' && 'toScopes' in input)
}

function normalizeScopeInputs(
	scopes: PermissionEngine.ScopeCatalog,
	input: readonly PermissionScopeInput[] | undefined,
): readonly Perm.ScopeResource[] | undefined {
	if (input === undefined) return undefined
	if (!Array.isArray(input)) throw new TypeError('Permission scopes must be an array')
	let resources: Perm.ScopeResource[] | undefined
	for (let index = 0; index < input.length; index++) {
		const item: PermissionScopeInput = input[index]!
		// Context construction validates resources against the committed catalog.
		if (item && typeof item === 'object' && 'key' in item) {
			resources?.push(item)
		} else {
			resources ??= (input as readonly Perm.ScopeResource[]).slice(0, index)
			resources.push(scopes.resource(item))
		}
	}
	return resources ?? (input as readonly Perm.ScopeResource[])
}

export function resolveScopeFilter(
	scopes: PermissionEngine.ScopeCatalog,
	input: PermissionScopeFilter,
): Perm.ScopeResource {
	const hasScope = 'scope' in input && input.scope !== undefined
	const hasScopeId = 'scopeId' in input && input.scopeId !== undefined
	const hasKey = 'key' in input && input.key !== undefined
	const hasDefinition = 'definition' in input && input.definition !== undefined
	if (hasScope) {
		if (hasScopeId || hasKey || hasDefinition || ('value' in input && input.value !== undefined)) {
			throw new TypeError('scope cannot be combined with scopeId, definition, key, or value')
		}
		return scopes.resource(input.scope!)
	}
	if (hasScopeId) {
		if (hasKey || hasDefinition) {
			throw new TypeError('scopeId cannot be combined with definition or key')
		}
		const { definition, key } = parsePermissionScopeId(input.scopeId!)
		return scopes.resource(
			definition !== undefined
				? { definition, key, value: input.value! }
				: { key, value: input.value! },
		)
	}
	if (hasKey) {
		const resource = input as Perm.ScopeResource
		return scopes.resource(
			resource.definition !== undefined
				? { definition: resource.definition, key: resource.key, value: resource.value }
				: { key: resource.key, value: resource.value },
		)
	}
	throw new TypeError('Expected scope, scopeId and value, or key and value')
}

export function resolveActionAddress({ definition, action }: PermissionActionAddress): {
	readonly definitionKey: string
	readonly name: string
} {
	return {
		definitionKey: definitionKey(definition),
		name: parseAction(action),
	}
}

export function parseGrantTarget(target: PermissionGrantTarget): {
	readonly definitionKey: string
	readonly pattern: string
} {
	if (!target || typeof target !== 'object') {
		throw new TypeError('Grant target must be an action declaration or a pattern address')
	}
	if ('pattern' in target && !('action' in target)) {
		fields(target, ' definition pattern ', 'grant target')
		if (target.definition === ALL_PERMISSIONS_DEFINITION) {
			if (target.pattern !== '*') {
				throw new TypeError('Global wildcard target only supports pattern "*"')
			}
			return { definitionKey: ALL_PERMISSIONS_DEFINITION, pattern: '*' }
		}
		return {
			definitionKey: definitionKey(target.definition),
			pattern: parsePattern(target.pattern),
		}
	}
	if ('action' in target && !('pattern' in target)) {
		fields(
			target,
			' definition action label description defaultEffect scopes ',
			'permission action',
		)
		const { definitionKey: defKey, name } = resolveActionAddress(target)
		return { definitionKey: defKey, pattern: name }
	}
	throw new TypeError('Grant target must be an action declaration or a pattern address')
}

export function decisionContext(
	scopes: PermissionEngine.ScopeCatalog,
	input: PermissionContextInput,
): Perm.Context {
	if (isNativeContext(input)) return input
	requirePlainObject(input, 'request')
	const keys = Reflect.ownKeys(input)
	for (let index = 0; index < keys.length; index++) {
		const key = keys[index]!
		if (key !== 'subjectKey' && key !== 'scopes' && key !== 'signal') {
			throw new TypeError(`Unexpected request field: ${String(key)}`)
		}
	}
	const resources = normalizeScopeInputs(scopes, input.scopes)
	return scopes.contextFromDto(input.subjectKey, {
		...(resources !== undefined ? { scopes: resources } : {}),
		...(input.signal !== undefined ? { signal: input.signal } : {}),
	})
}

export function subjectContextKeys(
	scopes: PermissionEngine.ScopeCatalog,
	input: PermissionContextInput,
): RequestKeys {
	return contextKeys(scopes, decisionContext(scopes, input))
}

export function compareText(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0
}

export class InvalidPolicy extends Error {
	override readonly name = 'InvalidPolicy'
	readonly code = 'invalid_policy'
	readonly field: string

	constructor(field: string, message: string) {
		super(message)
		this.field = field
	}
}
