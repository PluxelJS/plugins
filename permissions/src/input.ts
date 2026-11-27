import { formatPluginDefinitionReference, parsePluginDefinitionAddress } from '@pluxel/core'
import type { PermissionEffect, PermissionRequest, PermissionRuleOwner } from './contracts.ts'
import { encodeScopeKey } from './policy.ts'

export function fields(input: unknown, names: string, label = 'request'): void {
	if (!input || typeof input !== 'object') throw new TypeError(`${label} must be an object`)
	const prototype = Object.getPrototypeOf(input)
	if (prototype !== Object.prototype && prototype !== null)
		throw new TypeError(`${label} must be a plain object`)
	for (const key in input) {
		if (!Object.hasOwn(input, key) || !key || key.includes(' ') || !names.includes(` ${key} `))
			throw new TypeError(`Unexpected ${label} field: ${key}`)
	}
}

export function textKey(value: unknown, field: string): string {
	if (
		typeof value !== 'string' ||
		value.length === 0 ||
		!value.isWellFormed() ||
		value.includes('\0')
	)
		throw new TypeError(`${field} must be a non-empty, well-formed string without NUL`)
	return value
}

export function integer(value: unknown, field: string, min: number): number {
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min)
		throw new TypeError(`${field} must be a safe integer ≥ ${min}`)
	return value
}

export function groupKey(value: unknown, field = 'groupId'): number {
	return integer(value, field, 1)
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

export function ruleOwner(input: PermissionRuleOwner): PermissionRuleOwner {
	if (input?.kind === 'group') {
		fields(input, ' kind groupId ', 'owner')
		return { kind: 'group', groupId: groupKey(input.groupId) }
	}
	if (input?.kind === 'subject') {
		fields(input, ' kind subjectKey ', 'owner')
		return { kind: 'subject', subjectKey: textKey(input.subjectKey, 'subjectKey') }
	}
	throw new TypeError('owner.kind must be group or subject')
}

export function checkRequest(input: PermissionRequest) {
	fields(input, ' subjectKey scopeKey signal ')
	const subjectKey = textKey(input.subjectKey, 'subjectKey')
	const scopeKey = encodeScopeKey(input.scopeKey)
	const signal = input.signal
	if (signal !== undefined) {
		if (!(signal instanceof AbortSignal)) throw new TypeError('signal must be an AbortSignal')
		signal.throwIfAborted()
	}
	return { subjectKey, scopeKey, signal }
}
