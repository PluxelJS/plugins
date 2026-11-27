import { formatPluginDefinitionReference, parsePluginDefinitionAddress } from '@pluxel/core'
import type { PermissionEffect, PermissionOwner } from './contracts.ts'

export function fields(input: unknown, names: string, label = 'request'): void {
	if (!input || typeof input !== 'object') throw new TypeError(`${label} must be an object`)
	const prototype = Object.getPrototypeOf(input)
	if (prototype !== Object.prototype && prototype !== null)
		throw new TypeError(`${label} must be a plain object`)
	for (const key of Reflect.ownKeys(input)) {
		if (typeof key !== 'string' || !key || key.includes(' ') || !names.includes(` ${key} `))
			throw new TypeError(`Unexpected ${label} field: ${String(key)}`)
	}
}

export function isText(value: unknown): value is string {
	return (
		typeof value === 'string' &&
		value.length > 0 &&
		!/[\ud800-\udfff]/u.test(value) &&
		!value.includes('\0')
	)
}

export function textKey(value: unknown, field: string): string {
	if (!isText(value))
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

export function requestSignal(signal: AbortSignal | undefined): AbortSignal | undefined {
	if (signal !== undefined) {
		if (!(signal instanceof AbortSignal)) throw new TypeError('signal must be an AbortSignal')
		signal.throwIfAborted()
	}
	return signal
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
