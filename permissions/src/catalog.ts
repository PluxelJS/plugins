import { formatPluginDefinitionReference } from '@pluxel/core'
import type { PermissionEngine } from '@pluxel/services/permissions'
import { ALL_PERMISSIONS_DEFINITION } from './contracts.ts'

function compareText(left: string, right: string): number {
	return left < right ? -1 : left > right ? 1 : 0
}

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

export interface ActionSlot {
	readonly descriptor: PermissionEngine.Action
	readonly definitionKey: string
	readonly action: string
	readonly ordinal: number
	readonly defaultAllow: boolean
	readonly word: number
	readonly bit: number
	readonly patterns: readonly string[]
}

function compareActions(left: ActionSlot, right: ActionSlot): number {
	return (
		compareText(left.definitionKey, right.definitionKey) || compareText(left.action, right.action)
	)
}

/** Compiled bit positions indexed by the Host's committed action ordinals. */
export class PermissionCatalog {
	#definitions = new Map<string, Map<string, ActionSlot>>()
	#orderedActions?: Map<string | undefined, readonly ActionSlot[]>
	#slots: (ActionSlot | undefined)[] = []
	#wordCount = 0
	#current: PermissionEngine.Catalog | undefined
	#scopeCount = 0
	#defaults = new Uint32Array(0)
	private readonly source: Pick<PermissionEngine, 'catalog'>
	private readonly changed: (actionAdded: boolean, scopeAdded: boolean) => void

	constructor(
		source: Pick<PermissionEngine, 'catalog'>,
		changed: (actionAdded: boolean, scopeAdded: boolean) => void = () => {},
	) {
		this.source = source
		this.changed = changed
	}

	get isCurrent(): boolean {
		return this.#current === this.source.catalog
	}

	get revision(): number {
		return this.#current?.catalogRevision ?? this.refresh().catalogRevision
	}

	get defaultAllowWords(): Uint32Array {
		return this.#defaults
	}

	get slots(): readonly (ActionSlot | undefined)[] {
		return this.#slots
	}

	get scopes(): PermissionEngine.ScopeCatalog {
		return this.refresh().scopes
	}

	refresh(): PermissionEngine.Catalog {
		const current = this.source.catalog
		if (current === this.#current) return current

		const definitions = new Map<string, Map<string, ActionSlot>>()
		const slots: (ActionSlot | undefined)[] = []
		let maxOrdinal = -1
		let actionAdded = false
		for (const descriptor of current.actions()) {
			const { definition, action, ordinal, defaultEffect } = descriptor
			if (ordinal > maxOrdinal) maxOrdinal = ordinal
			let slot = this.#slots[ordinal]
			if (slot?.descriptor !== descriptor) {
				const definitionKey = slot?.definitionKey ?? formatPluginDefinitionReference(definition)
				const previous = this.#definitions.get(definitionKey)?.get(action)
				slot = {
					descriptor,
					definitionKey,
					action,
					ordinal,
					defaultAllow: defaultEffect === 'allow',
					word: ordinal >>> 5,
					bit: 1 << (ordinal & 31),
					patterns: previous?.patterns ?? patternsOf(action),
				}
				actionAdded ||= previous === undefined
			}
			let actions = definitions.get(slot.definitionKey)
			if (!actions) definitions.set(slot.definitionKey, (actions = new Map()))
			actions.set(action, slot)
			slots[ordinal] = slot
		}
		if (maxOrdinal >= 0) {
			const words = (maxOrdinal >>> 5) + 1
			if (words > this.#wordCount) this.#wordCount = words
		}
		const defaults = new Uint32Array(this.#wordCount)
		for (const actions of definitions.values()) {
			for (const { defaultAllow, word, bit } of actions.values()) {
				if (defaultAllow) defaults[word] = (defaults[word]! | bit) >>> 0
			}
		}

		const scopeCount = current.scopes.list().length
		const scopeAdded = scopeCount > this.#scopeCount
		this.#scopeCount = scopeCount
		this.#definitions = definitions
		this.#orderedActions = undefined
		this.#slots = slots
		this.#defaults = defaults
		this.#current = current
		this.changed(actionAdded, scopeAdded)
		return current
	}

	slot(action: PermissionEngine.Action): ActionSlot | undefined {
		const slot = this.#slots[action.ordinal]
		return slot?.descriptor === action ? slot : undefined
	}

	action(definition: string, action: string): ActionSlot | undefined {
		return this.#definitions.get(definition)?.get(action)
	}

	listActions(definition: string | undefined, search: string): readonly ActionSlot[] {
		this.refresh()
		const ordered = this.#orderedActions?.get(definition)
		const matches = (row: ActionSlot) =>
			row.action.includes(search) || row.definitionKey.toLowerCase().includes(search)
		if (ordered) return search ? ordered.filter(matches) : ordered

		const rows = [...this.entries(definition)]
		if (search) return rows.filter(matches).sort(compareActions)
		if (rows.length > 0) {
			rows.sort(compareActions)
			this.#orderedActions ??= new Map()
			this.#orderedActions.set(definition, rows)
		}
		return rows
	}

	*expand(definition: string, pattern: string): IterableIterator<ActionSlot> {
		if (definition === ALL_PERMISSIONS_DEFINITION) {
			if (pattern === '*') yield* this.entries()
			return
		}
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
}
