import { parsePluginDefinitionAddress, type Context } from '@pluxel/core'
import { formatScopeId, parseScopeId, type PermissionEngine } from '@pluxel/services/permissions'
import { parseAction } from './catalog.ts'
import type {
	PermissionCandidate,
	PermissionCandidateQuery,
	PermissionCandidates,
	PermissionCandidateSearchInput,
	PermissionCandidateSource,
} from './contracts.ts'
import { fields, integer, textKey } from './input.ts'

const maxCandidates = 40
const maxQueryLength = 256
type SearchContext = Parameters<PermissionCandidateSource>[1]

interface Registration {
	readonly source: PermissionCandidateSource
	readonly signal: AbortSignal
	dispose(): void
}

function candidateQuery(
	input: PermissionCandidateSearchInput,
	scopes: PermissionEngine.Scopes,
): PermissionCandidateQuery {
	if (input?.kind !== 'subject' && input?.kind !== 'scope')
		throw new TypeError('Invalid permission candidate kind')
	fields(
		input,
		input.kind === 'scope'
			? ' kind scopeId definition key query limit action scopes '
			: ' kind query limit action scopes ',
		'permission candidate search',
	)
	const { query } = input
	if (typeof query !== 'string' || query.length > maxQueryLength)
		throw new TypeError('Invalid permission candidate query')
	const limit = integer(input.limit, 'limit', 1)
	if (limit > maxCandidates)
		throw new RangeError(`Permission candidate limit exceeds ${maxCandidates}`)
	const action = input.action
	if (action !== undefined) fields(action, ' definition action ', 'permission candidate action')
	if (input.scopes !== undefined) scopes.contextFromDto('workbench', input.scopes)
	const options = {
		query: query.trim(),
		limit,
		action: action && {
			definition: parsePluginDefinitionAddress(action.definition),
			action: parseAction(action.action),
		},
		scopes: input.scopes,
	}
	if (input.kind === 'subject') return { kind: 'subject', ...options }
	const hasScopeId = 'scopeId' in input && input.scopeId !== undefined
	let targetScopeId: string
	if (hasScopeId) {
		if ('definition' in input || 'key' in input) {
			throw new TypeError('scopeId cannot be combined with definition or key')
		}
		const parsed = parseScopeId(input.scopeId)
		targetScopeId = formatScopeId(parsed.definition, parsed.key)
	} else {
		if ('scopeId' in input) {
			throw new TypeError('scopeId must be defined when provided')
		}
		const key = textKey(input.key, 'scope key')
		targetScopeId = formatScopeId(input.definition, key)
	}
	const entry = scopes.scope(targetScopeId)
	if (!entry) throw new TypeError(`Unknown permission scope: ${targetScopeId}`)
	return {
		kind: 'scope',
		scopeId: entry.scopeId,
		...(entry.definition !== undefined ? { definition: entry.definition } : {}),
		key: entry.key,
		...options,
	}
}

async function readSource(
	registration: Registration,
	query: PermissionCandidateQuery,
	context: SearchContext,
): Promise<PermissionCandidates | undefined> {
	const signal = AbortSignal.any([context.signal, registration.signal])
	if (signal.aborted) return undefined
	try {
		const result = await registration.source(query, {
			principal: context.principal,
			signal,
		})
		return signal.aborted ? undefined : result
	} catch (error) {
		if (!signal.aborted) throw error
		return undefined
	}
}

function candidateIdentity(
	item: PermissionCandidate,
	query: PermissionCandidateQuery,
	scopes: PermissionEngine.Scopes,
): string {
	if (query.kind === 'subject' && item.kind === 'subject')
		return textKey(item.subjectKey, 'candidate subject key')
	if (query.kind === 'scope' && item.kind === 'scope') {
		const itemScopeId = formatScopeId(item.definition, item.key)
		if (itemScopeId === query.scopeId) {
			return scopes.resource(
				item.definition !== undefined
					? { definition: item.definition, key: item.key, value: item.value }
					: { key: item.key, value: item.value },
			).value
		}
	}
	throw new TypeError('Permission candidate does not match the requested dimension')
}

/** Registrations belong to one Permissions generation and their registering callers. */
export class CandidateDirectory {
	private readonly sources = new Set<Registration>()

	get available(): boolean {
		return this.sources.size > 0
	}

	register(source: PermissionCandidateSource, owner: Context): () => void {
		if (typeof source !== 'function')
			throw new TypeError('Permission candidate source must be a function')
		const controller = new AbortController()
		let cleanup: { cancel(): void } | undefined
		const dispose = () => {
			this.sources.delete(registration)
			controller.abort()
			cleanup?.cancel()
		}
		const registration = { source, signal: controller.signal, dispose }
		cleanup = owner.effects.defer(dispose, { tag: 'permission-candidates' })
		if (!controller.signal.aborted) this.sources.add(registration)
		return dispose
	}

	stop(): void {
		for (const registration of this.sources) registration.dispose()
	}

	async search(
		input: PermissionCandidateSearchInput,
		context: SearchContext,
		scopes: PermissionEngine.Scopes,
	): Promise<PermissionCandidates> {
		const query = candidateQuery(input, scopes)
		const sources = [...this.sources]
		const found = await Promise.all(
			sources.map((registration) => readSource(registration, query, context)),
		)
		context.signal.throwIfAborted()
		const items: PermissionCandidate[] = []
		const identities = new Set<string>()
		let hint: string | undefined
		for (let index = 0; index < found.length; index++) {
			const result = found[index]
			if (!result || sources[index]!.signal.aborted) continue
			if (hint === undefined && result.hint !== undefined)
				hint = textKey(result.hint, 'candidate hint')
			for (const item of result.items.slice(0, query.limit)) {
				if (items.length >= query.limit) break
				const identity = candidateIdentity(item, query, scopes)
				if (identities.has(identity)) continue
				identities.add(identity)
				const display = {
					label: textKey(item.label, 'candidate label'),
					...(item.description !== undefined && {
						description: textKey(item.description, 'candidate description'),
					}),
				}
				items.push(
					item.kind === 'subject' || query.kind === 'subject'
						? { kind: 'subject', subjectKey: identity, ...display }
						: {
								kind: 'scope',
								...(query.definition !== undefined ? { definition: query.definition } : {}),
								key: query.key,
								value: identity,
								...display,
							},
				)
			}
		}
		return { items, ...(hint !== undefined && { hint }) }
	}
}
