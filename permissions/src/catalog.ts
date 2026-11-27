import {
	formatPluginDefinitionReference,
	type Context,
	type PluginDefinitionAddress,
} from '@pluxel/core'
import type { PermissionAction, PermissionEffect, PermissionHandle } from './contracts.ts'
import { actionPatterns, type ActionSlot } from './engine.ts'

export interface RegisteredAction extends ActionSlot {
	readonly patternIds: readonly number[]
	readonly defaultEffect: PermissionEffect
	registrations: number
}

export class PermissionDefinition {
	readonly actions = new Map<string, RegisteredAction>()
	readonly patternIds = new Map<string, number>()
	revision = 0
	capacity = 0
	activeCount = 0

	constructor(
		readonly key: string,
		readonly address: PluginDefinitionAddress,
		readonly instanceId: number,
	) {}

	*activeActions(): IterableIterator<RegisteredAction> {
		for (const action of this.actions.values()) if (action.registrations) yield action
	}
}

export interface Registration {
	readonly owner: Context
	readonly definition: PermissionDefinition
	readonly action: RegisteredAction
	active: boolean
}

export class PermissionCatalog {
	readonly definitions = new Map<string, PermissionDefinition>()
	private readonly handles = new WeakMap<PermissionHandle, Registration>()
	private readonly owners = new WeakMap<Context, Map<string, PermissionHandle>>()
	revision = 0

	constructor(private readonly invalidate: (definition: PermissionDefinition) => void) {}

	declare(owner: Context, name: string, effect: PermissionEffect): PermissionHandle {
		const info = owner.pluginInfo
		if (!info) throw new TypeError('Permission declarations require a plugin caller')
		const key = formatPluginDefinitionReference(info.definitionAddress)
		const definition =
			this.definitions.get(key) ??
			new PermissionDefinition(key, info.definitionAddress, this.revision + 1)
		let action = definition.actions.get(name)
		if (action?.registrations && action.defaultEffect !== effect)
			throw new Error(`Conflicting default effects for ${name} in ${key}`)

		let owned = this.owners.get(owner)
		const existing = owned?.get(name)
		if (existing) return existing
		if (!owned) {
			const registrations = new Map<string, PermissionHandle>()
			owner.effects.defer(
				() => {
					for (const handle of registrations.values()) this.release(handle)
				},
				{ tag: 'permissions-declarations', phase: 'shutdown' },
			)
			this.owners.set(owner, registrations)
			owned = registrations
		}

		if (!action?.registrations) {
			const patterns = actionPatterns(name)
			const patternIds = patterns.map((pattern) => {
				let id = definition.patternIds.get(pattern)
				if (id === undefined) {
					id = definition.patternIds.size
					definition.patternIds.set(pattern, id)
				}
				return id
			})
			action = {
				id: action?.id ?? definition.capacity++,
				action: name,
				patterns,
				patternIds,
				defaultEffect: effect,
				registrations: 0,
			}
			definition.actions.set(name, action)
			this.definitions.set(key, definition)
			definition.activeCount++
			definition.revision++
			this.revision++
			this.invalidate(definition)
		}

		action.registrations++
		const handle = Object.freeze({}) as PermissionHandle
		this.handles.set(handle, { owner, definition, action, active: true })
		owned.set(name, handle)
		return handle
	}

	registration(handle: PermissionHandle, owner: Context | undefined): Registration {
		const registration = this.handles.get(handle)
		if (!registration || registration.owner !== owner)
			throw new TypeError('Permission handle must belong to this caller and Permissions generation')
		return registration
	}

	allowsPattern(definitionKey: string, pattern: string): boolean {
		const definition = this.definitions.get(definitionKey)
		if (!definition) return false
		if (!pattern.endsWith('*')) return !!definition.actions.get(pattern)?.registrations
		for (const action of definition.actions.values()) {
			if (action.registrations && action.patterns.includes(pattern)) return true
		}
		return false
	}

	*entries(definitionKey?: string): IterableIterator<PermissionAction> {
		const definitions = definitionKey
			? [this.definitions.get(definitionKey)]
			: this.definitions.values()
		for (const definition of definitions) {
			if (!definition) continue
			for (const action of definition.actions.values()) {
				if (action.registrations)
					yield {
						definition: definition.address,
						action: action.action,
						defaultEffect: action.defaultEffect,
					}
			}
		}
	}

	private release(handle: PermissionHandle) {
		const registration = this.handles.get(handle)
		if (!registration?.active) return
		registration.active = false
		const { definition, action } = registration
		action.registrations--
		if (action.registrations) return
		definition.activeCount--
		definition.revision++
		this.revision++
		if (!definition.activeCount) this.definitions.delete(definition.key)
		this.invalidate(definition)
	}
}
