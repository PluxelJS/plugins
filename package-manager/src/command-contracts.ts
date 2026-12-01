import { obj, Type } from '@pluxel/commands/typebox'

const text = Type.String()
const names = Type.Array(text)
const entrySchema = Type.Union([
	obj({ kind: Type.Literal('package-root'), packageName: text }),
	obj({ kind: Type.Literal('package-subpath'), packageName: text, subpath: text }),
	obj({ kind: Type.Literal('source-entry'), sourceSpace: text, path: text }),
])
const definitionSchema = obj({ entry: Type.Ref('Entry'), exportName: text })
const definition = Type.Ref('Definition')
const nodeSchema = Type.Union([
	obj({ definition, variant: Type.Literal('default') }),
	obj({ definition, variant: Type.Literal('fork'), forkId: text }),
])
const node = Type.Ref('Node')
const definitions = Type.Array(definition)
const dependencyFacts = obj({
	requires: definitions,
	optional: definitions,
	attachments: Type.Optional(definitions),
	provides: Type.Optional(definition),
	forkable: Type.Optional(Type.Boolean()),
})
const kindWithProvider = { requirement: definition, provider: node, message: text }
const issue = Type.Union([
	obj({ kind: Type.Literal('consumer_unavailable'), consumer: node, message: text }),
	obj({
		kind: Type.Literal('requirement_removed'),
		binding: Type.Literal('dependency-override'),
		consumer: node,
		...kindWithProvider,
	}),
	obj({
		kind: Type.Union([
			Type.Literal('provider_unavailable'),
			Type.Literal('provider_incompatible'),
			Type.Literal('explicit_binding_invalid'),
		]),
		binding: Type.Union([Type.Literal('provider-default'), Type.Literal('dependency-override')]),
		consumer: Type.Optional(node),
		...kindWithProvider,
	}),
	obj({ kind: Type.Literal('fork_not_allowed'), node, message: text }),
	obj({
		kind: Type.Union([
			Type.Literal('fork_default_forbidden'),
			Type.Literal('provider_default_requires_abstract'),
		]),
		...kindWithProvider,
	}),
	obj({
		kind: Type.Literal('missing_required_provider'),
		consumer: node,
		requirement: definition,
		message: text,
	}),
])
const issues = Type.Array(Type.Ref('Issue'))
const review = Type.Union([
	Type.Null(),
	obj({
		status: Type.Literal('incomplete'),
		missing: Type.Array(
			obj({
				packageName: text,
				definition: Type.Optional(definition),
				reason: Type.Union([
					Type.Literal('exports'),
					Type.Literal('dependencies'),
					Type.Literal('forkability'),
					Type.Literal('source-ownership'),
				]),
			}),
		),
	}),
	obj({
		status: Type.Literal('invalid'),
		code: Type.Union([
			Type.Literal('plugin_definition_collision'),
			Type.Literal('plugin_definition_role_conflict'),
			Type.Literal('plugin_optional_abstract_forbidden'),
		]),
		message: text,
	}),
	obj({
		status: Type.Literal('projected'),
		unprovided: Type.Array(
			obj({
				definition,
				requirement: definition,
				kind: Type.Union([
					Type.Literal('required'),
					Type.Literal('optional'),
					Type.Literal('attachment'),
				]),
			}),
		),
		liveRejections: issues,
		introduced: issues,
		resolved: issues,
		bindings: Type.Array(
			obj({
				consumer: node,
				requirement: definition,
				previous: Type.Union([node, Type.Null()]),
				selected: Type.Union([node, Type.Null()]),
			}),
		),
	}),
])

/** The complete review is returned before a caller decides whether to confirm. */
const plan = obj({
	id: text,
	hostImpact: Type.Union([
		Type.Null(),
		Type.Array(
			obj({
				name: text,
				definitionsKnown: Type.Boolean(),
				definitions: Type.Array(
					obj({
						address: definition,
						dependencies: Type.Optional(dependencyFacts),
						change: Type.Union([
							Type.Literal('add'),
							Type.Literal('replace'),
							Type.Literal('remove'),
							Type.Literal('unverified'),
						]),
						nodes: Type.Array(
							obj({
								address: node,
								running: Type.Boolean(),
								requiredConsumers: Type.Array(node),
								optionalConsumers: Type.Array(node),
							}),
						),
					}),
				),
			}),
		),
	]),
	dependencyReview: review,
	pendingRemovals: names,
	baseRevision: Type.Integer(),
	expiresAt: Type.Integer(),
	requested: names,
	packages: Type.Array(
		obj({
			name: text,
			requested: text,
			version: text,
			integrity: text,
			previousVersion: Type.Union([text, Type.Null()]),
			previousMarketRegistry: Type.Optional(text),
			requiredBy: Type.Optional(Type.Array(obj({ name: text, range: text }))),
			changed: Type.Boolean(),
			market: Type.Optional(obj({ marketId: text, registry: text })),
		}),
	),
	sourceUpdates: Type.Union([
		Type.Union([Type.Literal('live'), Type.Literal('next-start')]),
		Type.Null(),
	]),
	dependenciesWithBuildScripts: names,
})

export const installPlan = Type.Module({
	Entry: entrySchema,
	Definition: definitionSchema,
	Node: nodeSchema,
	Issue: issue,
	Plan: plan,
}).Import('Plan')

const mutationFailure = obj({
	input: text,
	code: Type.Union([
		Type.Literal('INVALID_SPEC'),
		Type.Literal('INSTALL_FAILED'),
		Type.Literal('REMOVE_FAILED'),
		Type.Literal('INVALID_PLAN'),
		Type.Literal('MARKET_FAILED'),
		Type.Literal('SOURCE_CONFLICT'),
		Type.Literal('HOST_GRAPH_BUSY'),
	]),
	message: text,
})
const succeeded = {
	ok: Type.Literal(true),
	succeeded: names,
	failed: Type.Array(mutationFailure, { maxItems: 0 }),
}
const failed = {
	ok: Type.Literal(false),
	succeeded: names,
	failed: Type.Array(mutationFailure, { minItems: 1 }),
}
export const mutationReceipt = Type.Union([obj(succeeded), obj(failed)])
const published = { published: names, withdrawn: names }
export const confirmationReceipt = Type.Union([
	obj({ ...succeeded, ...published }),
	obj({ ...failed, ...published }),
])
