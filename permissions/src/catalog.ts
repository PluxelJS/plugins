import { formatPluginDefinitionReference } from '@pluxel/core'
import type { PermissionEngine } from '@pluxel/services/permissions'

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

export interface ActionSlot extends PermissionEngine.Action {
	readonly definitionKey: string
	readonly ordinal: number
	readonly word: number
	readonly bit: number
	readonly patterns: readonly string[]
	readonly defaultAllow: boolean
}

/** Compiled bit positions derived from the Host's committed action descriptors. */
export class PermissionCatalog {
	readonly #ordinals = new Map<string, Map<string, number>>()
	#definitions = new Map<string, Map<string, ActionSlot>>()
	#slots = new Map<PermissionEngine.Action, ActionSlot>()
	#ordinal = 0
	#current: PermissionEngine.Catalog | undefined
	#scopeCount = 0
	#defaults = new Uint32Array(0)

	constructor(
		private readonly source: Pick<PermissionEngine, 'catalog'>,
		private readonly changed: (actionAdded: boolean, scopeAdded: boolean) => void = () => {},
	) {}

	get isCurrent(): boolean {
		return this.#current === this.source.catalog
	}

	get revision(): number {
		return this.#current?.catalogRevision ?? this.refresh().catalogRevision
	}

	get defaultAllowWords(): Uint32Array {
		return this.#defaults
	}

	get slots(): ReadonlyMap<PermissionEngine.Action, ActionSlot> {
		return this.#slots
	}

	get scopes(): PermissionEngine.Scopes {
		return this.refresh().scopes
	}

	refresh(): PermissionEngine.Catalog {
		const current = this.source.catalog
		if (current === this.#current) return current

		const definitions = new Map<string, Map<string, ActionSlot>>()
		const slots = new Map<PermissionEngine.Action, ActionSlot>()
		let actionAdded = false
		for (const descriptor of current.actions()) {
			const { definition, action, defaultEffect, description } = descriptor
			let slot = this.#slots.get(descriptor)
			const definitionKey = slot?.definitionKey ?? formatPluginDefinitionReference(definition)
			const previous = this.#definitions.get(definitionKey)?.get(action)
			if (!slot) {
				const ordinal = previous?.ordinal ?? this.ordinal(definitionKey, action)
				slot = {
					definition,
					definitionKey,
					action,
					description,
					defaultEffect,
					defaultAllow: defaultEffect === 'allow',
					ordinal,
					word: ordinal >>> 5,
					bit: 1 << (ordinal & 31),
					patterns: previous?.patterns ?? patternsOf(action),
				}
			}
			actionAdded ||= previous === undefined
			let actions = definitions.get(definitionKey)
			if (!actions) definitions.set(definitionKey, (actions = new Map()))
			actions.set(action, slot)
			slots.set(descriptor, slot)
		}
		const defaults = new Uint32Array(Math.ceil(this.#ordinal / 32))
		for (const actions of definitions.values()) {
			for (const { defaultAllow, word, bit } of actions.values()) {
				if (defaultAllow) defaults[word] = (defaults[word]! | bit) >>> 0
			}
		}

		const scopeCount = current.scopes.list().length
		const scopeAdded = scopeCount > this.#scopeCount
		this.#scopeCount = scopeCount
		this.#definitions = definitions
		this.#slots = slots
		this.#defaults = defaults
		this.#current = current
		this.changed(actionAdded, scopeAdded)
		return current
	}

	slot(action: PermissionEngine.Action): ActionSlot | undefined {
		return this.#slots.get(action)
	}

	action(definition: string, action: string): ActionSlot | undefined {
		return this.#definitions.get(definition)?.get(action)
	}

	*expand(definition: string, pattern: string): IterableIterator<ActionSlot> {
		if (!pattern.endsWith('*')) {
			const exact = this.action(definition, pattern)
			if (exact) yield exact
			return
		}
		for (const action of this.entries(definition)) {
			if (action.patterns.includes(pattern)) yield action
		}
	}

	*entries(definition?: string): IterableIterator<ActionSlot> {
		if (definition !== undefined) {
			yield* this.#definitions.get(definition)?.values() ?? []
			return
		}
		for (const actions of this.#definitions.values()) yield* actions.values()
	}

	private ordinal(definition: string, action: string): number {
		let known = this.#ordinals.get(definition)
		if (!known) this.#ordinals.set(definition, (known = new Map()))
		const existing = known.get(action)
		if (existing !== undefined) return existing
		const ordinal = this.#ordinal++
		if (ordinal > 0xffff_ffff) throw new Error('Permission catalog exhausted its ordinal space')
		known.set(action, ordinal)
		return ordinal
	}
}
