import { formatPluginDefinitionReference, type PluginDefinitionAddress } from '@pluxel/core'
import type { PermissionEngine } from '@pluxel/services/permissions'
import {
	CommittedScopeCatalog,
	type CommittedScope,
} from '../../../packages/services/src/permissions/scope.ts'
import { scopeIdentity } from '../../../packages/services/src/permissions/definition.ts'
import type { Perm } from '../../../packages/services/src/permissions/token.ts'

export {
	defineRootPermissionScope as fixtureScope,
	definePluginPermissions as fixturePluginPermissions,
} from '../../../packages/services/src/permissions/define.mts'
export { createPermContext } from '../../../packages/services/src/permissions/context.ts'

/** Supplies committed snapshots to the isolated policy engine and benchmark. */
export class CatalogFixture {
	readonly #scopes = new Map<string, CommittedScope>()
	readonly #ordinals = new Map<string, Map<string, number>>()
	#nextOrdinal = 0
	#actions: PermissionEngine.Action[] = []
	catalog: PermissionEngine.Catalog

	constructor() {
		this.catalog = this.publish(0)
	}

	addScope<Value extends Perm.ScopeValue>(scope: Perm.Scope<Value>): Perm.Scope<Value> {
		const scopeId = scope.scopeId
		const ordinal = this.#scopes.get(scopeId)?.ordinal ?? this.#scopes.size
		this.#scopes.set(scopeId, {
			scope: scopeIdentity(scope),
			ordinal,
			label: scope.label,
			description: scope.description,
		})
		return scope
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
			scopes: new CommittedScopeCatalog(this.#scopes) as unknown as PermissionEngine.ScopeCatalog,
			action: (definition, action) =>
				all.find((item) => item.action === action && keyOf(item) === definition),
			actions: (definition) =>
				definition === undefined ? all : all.filter((item) => keyOf(item) === definition),
		})
	}
}
