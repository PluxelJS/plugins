import { parsePluginDefinitionAddress, type Context } from '@pluxel/core'
import type { PermissionEngine, ScopeCatalogEntry } from '@pluxel/services/permissions'
import { parseAction } from './catalog.ts'
import type {
	PermissionCandidate,
	PermissionCandidateQuery,
	PermissionCandidates,
	PermissionCandidateSource,
	PermissionCandidateSourceResult,
	PermissionScopeCandidate,
	PermissionSubjectCandidate,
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
	input: PermissionCandidateQuery,
	scopes: PermissionEngine.Scopes,
): PermissionCandidateQuery {
	if (input?.kind !== 'subject' && input?.kind !== 'scope')
		throw new TypeError('Invalid permission candidate kind')
	fields(
		input,
		input.kind === 'scope'
			? ' kind scopeId query limit action scopes locale '
			: ' kind query limit action scopes locale ',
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
	const locale = input.locale === undefined ? undefined : textKey(input.locale, 'locale')
	const options = {
		query: query.trim(),
		limit,
		...(locale !== undefined ? { locale } : {}),
		action: action && {
			definition: parsePluginDefinitionAddress(action.definition),
			action: parseAction(action.action),
		},
		scopes: input.scopes,
	}
	return input.kind === 'subject'
		? { kind: 'subject', ...options }
		: { kind: 'scope', scopeId: textKey(input.scopeId, 'scopeId'), ...options }
}

async function readSource(
	registration: Registration,
	query: PermissionCandidateQuery,
	context: SearchContext,
): Promise<PermissionCandidateSourceResult | undefined> {
	const signal = AbortSignal.any([context.signal, registration.signal])
	if (signal.aborted) return undefined
	try {
		const result = await registration.source(query, {
			principal: context.principal,
			signal,
		})
		if (signal.aborted) return undefined
		fields(result, ' items hint ', 'permission candidate result')
		if (!Array.isArray(result.items)) throw new TypeError('Candidate items must be an array')
		return result
	} catch (error) {
		if (!signal.aborted) throw error
		return undefined
	}
}

function readCandidate(
	item: PermissionSubjectCandidate | PermissionScopeCandidate,
	scope: ScopeCatalogEntry | undefined,
): PermissionCandidate {
	fields(
		item,
		scope ? ' value label description ' : ' subjectKey label description ',
		'permission candidate',
	)
	const label = textKey(item.label, 'candidate label')
	const display =
		item.description === undefined
			? { label }
			: { label, description: textKey(item.description, 'candidate description') }
	if (scope) {
		const value = textKey(item.value, 'candidate scope value')
		scope.codec.decodeText(value)
		return { kind: 'scope', scopeId: scope.scopeId, value, ...display }
	}
	return {
		kind: 'subject',
		subjectKey: textKey(item.subjectKey, 'candidate subject key'),
		...display,
	}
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
		input: PermissionCandidateQuery,
		context: SearchContext,
		scopes: PermissionEngine.Scopes,
	): Promise<PermissionCandidates> {
		const query = candidateQuery(input, scopes)
		const scope = query.kind === 'scope' ? scopes.scope(query.scopeId) : undefined
		if (query.kind === 'scope' && !scope) {
			throw new TypeError(`Unknown permission scope: ${query.scopeId}`)
		}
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
				const candidate = readCandidate(item, scope)
				const identity = candidate.kind === 'subject' ? candidate.subjectKey : candidate.value
				if (identities.has(identity)) continue
				identities.add(identity)
				items.push(candidate)
			}
		}
		return { items, ...(hint !== undefined && { hint }) }
	}
}
