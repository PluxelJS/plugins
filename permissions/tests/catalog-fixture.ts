import {
	formatPluginDefinitionReference,
	resolvePluginDefinitionAddress,
	type PluginDefinitionAddress,
} from '@pluxel/core'
import { __definePluginRef, PLUGIN_LOWERING_ABI_VERSION } from '@pluxel/core/toolchain'
import type { PermissionEngine } from '@pluxel/services/permissions'
import {
	CommittedScopeCatalog,
	type CommittedScope,
} from '../../../packages/services/src/permissions/scope.ts'
import { scopeIdentity } from '../../../packages/services/src/permissions/definition.ts'
import {
	definePluginPermissions,
	defineRootPermissionScope,
} from '../../../packages/services/src/permissions/define.mts'
import type { Perm } from '../../../packages/services/src/permissions/token.ts'

export { defineRootPermissionScope as fixtureScope }
export { createPermContext } from '../../../packages/services/src/permissions/context.ts'

export function fixturePluginPermissions<
	const Scopes extends Perm.ScopeTypes = Record<never, never>,
	const Actions extends string | number = never,
>(
	definition: PluginDefinitionAddress,
	spec: {
		readonly scopes?: Perm.ScopeTableInput<Scopes>
		readonly actions?: Perm.PluginActionTableInput<
			Actions,
			NoInfer<Perm.PermissionName<keyof Scopes>>
		>
	},
): Perm.PluginDeclaration<Scopes, Actions> {
	return definePluginPermissions(
		__definePluginRef({ abiVersion: PLUGIN_LOWERING_ABI_VERSION, definition }),
		spec,
	)
}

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
			action: (definition, action) => {
				const target = formatPluginDefinitionReference(resolvePluginDefinitionAddress(definition))
				return all.find((item) => item.action === action && keyOf(item) === target)
			},
			actions: (definition) => {
				if (definition === undefined) return all
				const target = formatPluginDefinitionReference(resolvePluginDefinitionAddress(definition))
				return all.filter((item) => keyOf(item) === target)
			},
		})
	}
}
