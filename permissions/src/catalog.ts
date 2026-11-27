import {
	formatPluginDefinitionReference,
	type Context,
	type PluginDefinitionAddress,
} from '@pluxel/core'
import type { PermissionAction, PermissionEffect, PermissionHandle } from './contracts.ts'
import { ScopeRegistry } from './scope.ts'

const ACTION = /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/

export function parseAction(value: unknown): string {
	if (typeof value !== 'string' || !ACTION.test(value))
		throw new TypeError('Invalid permission action')
	return value
}

export function parsePattern(value: unknown): string {
	if (value === '*') return value
	if (typeof value === 'string' && value.endsWith('.*')) {
		parseAction(value.slice(0, -2))
		return value
	}
	return parseAction(value)
}

export function patternsOf(action: string): readonly string[] {
	const patterns = [action]
	for (let index = action.lastIndexOf('.'); index >= 0; index = action.lastIndexOf('.', index - 1))
		patterns.push(`${action.slice(0, index)}.*`)
	patterns.push('*')
	return patterns
}

export interface ActionSlot extends PermissionAction {
	readonly definitionKey: string
	readonly ordinal: number
	readonly word: number
	readonly bit: number
	readonly patterns: readonly string[]
	readonly defaultAllow: boolean
	activeCount: number
}

export interface Registration {
	readonly owner: Context
	readonly action: ActionSlot
	active: boolean
}

type TokenRegistration = Registration & { readonly catalog: PermissionCatalog }
let tokenRegistration: (handle: PermissionHandle) => TokenRegistration | undefined

class HandleToken {
	readonly #registration: TokenRegistration

	constructor(registration: TokenRegistration) {
		this.#registration = registration
		Object.setPrototypeOf(this, null)
		Object.freeze(this)
	}

	static {
		tokenRegistration = (handle) => {
			if (typeof handle === 'object' && handle !== null && #registration in handle) {
				return handle.#registration
			}
			return undefined
		}
	}
}

type CatalogChange = 'action-added' | 'action-removed' | 'scope-added'

export class PermissionCatalog {
	readonly #definitions = new Map<string, Map<string, ActionSlot>>()
	readonly #owners = new WeakMap<Context, Map<string, PermissionHandle>>()
	#ordinal = 0
	revision = 0
	defaultAllowWords = new Uint32Array(0)
	readonly scopes: ScopeRegistry

	constructor(private readonly changed: (kind: CatalogChange) => void = () => {}) {
		this.scopes = new ScopeRegistry(() => this.publish('scope-added'))
	}

	declare(owner: Context, name: string, effect: PermissionEffect): PermissionHandle {
		const info = owner.pluginInfo
		if (!info) throw new TypeError('Permission declarations require a plugin caller')
		let registrations = this.#owners.get(owner)
		const existing = registrations?.get(name)
		if (existing) {
			if (tokenRegistration(existing)!.action.defaultEffect !== effect)
				throw new TypeError(`Conflicting default effects for ${name}`)
			return existing
		}
		if (!registrations) {
			const owned = new Map<string, PermissionHandle>()
			owner.effects.defer(
				() => {
					let removed = false
					for (const handle of owned.values()) {
						const registration = tokenRegistration(handle)!
						registration.active = false
						if (--registration.action.activeCount === 0) removed = true
					}
					owned.clear()
					if (removed) this.publish('action-removed')
				},
				{ tag: 'permissions-declarations', phase: 'shutdown' },
			)
			registrations = owned
			this.#owners.set(owner, owned)
		}
		const action = this.activate(info.definitionAddress, name, effect)
		const registration = { catalog: this, owner, action, active: true }
		const handle = new HandleToken(registration) as unknown as PermissionHandle
		registrations.set(name, handle)
		return handle
	}

	/** Internal activation used by the runtime and the pure engine tests. */
	activate(
		definition: PluginDefinitionAddress,
		name: string,
		effect: PermissionEffect,
	): ActionSlot {
		const key = formatPluginDefinitionReference(definition)
		let actions = this.#definitions.get(key)
		if (!actions) this.#definitions.set(key, (actions = new Map()))
		const previous = actions.get(name)
		if (previous?.activeCount) {
			if (previous.defaultEffect !== effect)
				throw new TypeError(`Conflicting default effects for ${name} in ${key}`)
			previous.activeCount++
			return previous
		}
		const ordinal = previous?.ordinal ?? this.#ordinal++
		if (ordinal > 0xffff_ffff) throw new Error('Permission catalog exhausted its ordinal space')
		const action: ActionSlot = {
			definition,
			definitionKey: key,
			action: name,
			ordinal,
			word: ordinal >>> 5,
			bit: 1 << (ordinal & 31),
			patterns: patternsOf(name),
			defaultEffect: effect,
			defaultAllow: effect === 'allow',
			activeCount: 1,
		}
		actions.set(name, action)
		this.publish('action-added')
		return action
	}

	registration(handle: PermissionHandle, owner: Context | undefined): Registration {
		const registration = tokenRegistration(handle)
		if (!registration || registration.catalog !== this || registration.owner !== owner)
			throw new TypeError('Permission handle must belong to this caller and Permissions generation')
		return registration
	}

	action(definition: string, action: string): ActionSlot | undefined {
		const slot = this.#definitions.get(definition)?.get(action)
		return slot?.activeCount ? slot : undefined
	}

	*expand(definition: string, pattern: string): IterableIterator<ActionSlot> {
		if (!pattern.endsWith('*')) {
			const exact = this.action(definition, pattern)
			if (exact) yield exact
			return
		}
		for (const action of this.#definitions.get(definition)?.values() ?? []) {
			if (action.activeCount && action.patterns.includes(pattern)) yield action
		}
	}

	*entries(definition?: string): IterableIterator<ActionSlot> {
		const lists =
			definition === undefined ? this.#definitions.values() : [this.#definitions.get(definition)]
		for (const actions of lists) {
			for (const action of actions?.values() ?? []) if (action.activeCount) yield action
		}
	}

	private publish(kind: CatalogChange) {
		if (kind !== 'scope-added') {
			const defaults = new Uint32Array(Math.ceil(this.#ordinal / 32))
			for (const action of this.entries()) {
				if (action.defaultAllow) defaults[action.word] = (defaults[action.word]! | action.bit) >>> 0
			}
			this.defaultAllowWords = defaults
		}
		this.revision++
		this.changed(kind)
	}
}
