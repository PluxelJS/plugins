import { formatPluginDefinitionReference, type PluginDefinitionAddress } from '@pluxel/core'
import type { PermissionEngine } from '@pluxel/services/permissions'
import type { ScopeValue } from '../../../packages/services/src/permissions/codec.ts'
import {
	ScopeRegistry,
	type ScopeRegistration,
} from '../../../packages/services/src/permissions/scope.ts'
import type { Perm } from '../../../packages/services/src/permissions/token.ts'
import type { ScopeDef } from '../../../packages/services/src/permissions/definition.ts'

export {
	rootScope as fixtureScope,
	plugin as fixturePluginPermissions,
} from '../../../packages/services/src/permissions/define.mts'
export { createContext } from '../../../packages/services/src/permissions/context.ts'

/** Supplies committed snapshots to the isolated policy engine and benchmark. */
export class CatalogFixture {
	readonly #registry = new ScopeRegistry()
	readonly #scopes = new Map<string, ScopeRegistration>()
	readonly #ordinals = new Map<string, Map<string, number>>()
	#nextOrdinal = 0
	#actions: PermissionEngine.Action[] = []
	catalog: PermissionEngine.Catalog

	constructor() {
		this.catalog = this.publish(0)
	}

	addScope<Value extends ScopeValue>(definition: ScopeDef<Value>): Perm.ScopeKey<Value> {
		const registration = this.#registry.reserve(definition)
		this.#registry.commit(registration)
		this.#scopes.set(registration.scopeId, registration)
		return registration.key
	}

	addAction(
		definition: PluginDefinitionAddress,
		action: string,
		defaultEffect: 'allow' | 'deny',
		description: PermissionEngine.Action['description'] = action,
	): PermissionEngine.Action {
		const definitionKey = formatPluginDefinitionReference(definition)
		let known = this.#ordinals.get(definitionKey)
		if (!known) this.#ordinals.set(definitionKey, (known = new Map()))
		let ordinal = known.get(action)
		if (ordinal === undefined) {
			ordinal = this.#nextOrdinal++
			known.set(action, ordinal)
		}
		const descriptor = Object.freeze({ definition, ordinal, action, defaultEffect, description })
		this.#actions.push(descriptor)
		return descriptor
	}

	removeDefinition(definition: PluginDefinitionAddress): void {
		this.#actions = this.#actions.filter((item) => item.definition !== definition)
		this.publish()
	}

	publish(catalogRevision = this.catalog.catalogRevision + 1): PermissionEngine.Catalog {
		const all = this.#actions.slice()
		const keyOf = (item: PermissionEngine.Action) =>
			formatPluginDefinitionReference(item.definition)
		return (this.catalog = {
			catalogRevision,
			// The fixture runs source modules directly. Both declarations describe the same facade.
			scopes: this.#registry.snapshot(this.#scopes) as unknown as PermissionEngine.Scopes,
			action: (definition, action) =>
				all.find((item) => item.action === action && keyOf(item) === definition),
			actions: (definition) =>
				definition === undefined ? all : all.filter((item) => keyOf(item) === definition),
		})
	}
}
