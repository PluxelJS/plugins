import { formatPluginDefinitionReference, parsePluginDefinitionAddress } from '@pluxel/core'
import type { Perm, PermissionEngine } from '@pluxel/services/permissions'
import type {
	PermissionEffect,
	PermissionOwner,
	PermissionRequest,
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
	return scopes.contextFromDto(input.subjectKey, input.scopes, input.signal)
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
	return contextKeys(scopes, scopes.contextFromDto(input.subjectKey, input.scopes, input.signal))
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
