import { parsePluginDefinitionAddress, type Context } from '@pluxel/core'
import type {
	Perm,
	PermissionEngine,
	ScopeCatalogEntry,
	ScopeValue,
} from '@pluxel/services/permissions'
import { parseAction } from './catalog.ts'
import type {
	PermissionCandidate,
	PermissionCandidateHandle,
	PermissionCandidateQuery,
	PermissionCandidates,
	PermissionCandidateSearchContext,
	PermissionCandidateSource,
	PermissionScopeCandidateQuery,
	PermissionScopeCandidateRegistration,
	PermissionSubjectCandidate,
	PermissionSubjectCandidateQuery,
	PermissionSubjectCandidateResult,
	PermissionSubjectCandidateSource,
	PermissionTypedScopeCandidate,
	PermissionTypedScopeCandidateResult,
	PermissionTypedScopeCandidateSource,
} from './contracts.ts'
import { fields, integer, textKey } from './input.ts'

const maxCandidates = 40
const maxQueryLength = 256

interface SubjectEntry {
	readonly search: PermissionSubjectCandidateSource
	readonly signal: AbortSignal
}

interface ScopeEntry {
	readonly scopeId: string
	readonly search: PermissionTypedScopeCandidateSource<any>
	readonly signal: AbortSignal
}

interface Registration {
	readonly signal: AbortSignal
	dispose(): void
}

/** Bind a typed scope candidate handler to a static ScopeDef or registered ScopeKey. */
export function scopeCandidates<Value extends ScopeValue>(
	scope: Perm.ScopeRef<Value>,
	search: PermissionTypedScopeCandidateSource<Value>,
): PermissionScopeCandidateRegistration<Value> {
	if (!scope || typeof scope !== 'object' || !('scopeId' in scope)) {
		throw new TypeError('scopeCandidates requires a permission scope declaration or key')
	}
	if (typeof search !== 'function') {
		throw new TypeError('scopeCandidates requires a search function')
	}
	return Object.freeze({ scope, search })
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

async function readSubjectSource(
	entry: SubjectEntry,
	query: PermissionSubjectCandidateQuery,
	context: PermissionCandidateSearchContext,
): Promise<PermissionSubjectCandidateResult | undefined> {
	const signal = AbortSignal.any([context.signal, entry.signal])
	if (signal.aborted) return undefined
	try {
		const result = await entry.search(query, { principal: context.principal, signal })
		if (signal.aborted) return undefined
		fields(result, ' items hint ', 'permission candidate result')
		if (!Array.isArray(result.items)) throw new TypeError('Candidate items must be an array')
		return result
	} catch (error) {
		if (!signal.aborted) throw error
		return undefined
	}
}

async function readScopeSource(
	entry: ScopeEntry,
	query: PermissionScopeCandidateQuery,
	context: PermissionCandidateSearchContext,
): Promise<PermissionTypedScopeCandidateResult<ScopeValue> | undefined> {
	const signal = AbortSignal.any([context.signal, entry.signal])
	if (signal.aborted) return undefined
	try {
		const result = await entry.search(query, { principal: context.principal, signal })
		if (signal.aborted) return undefined
		fields(result, ' items hint ', 'permission candidate result')
		if (!Array.isArray(result.items)) throw new TypeError('Candidate items must be an array')
		return result
	} catch (error) {
		if (!signal.aborted) throw error
		return undefined
	}
}

function readSubjectCandidate(item: PermissionSubjectCandidate): PermissionCandidate {
	fields(item, ' subjectKey label description ', 'permission candidate')
	const label = textKey(item.label, 'candidate label')
	const display =
		item.description === undefined
			? { label }
			: { label, description: textKey(item.description, 'candidate description') }
	return {
		kind: 'subject',
		subjectKey: textKey(item.subjectKey, 'candidate subject key'),
		...display,
	}
}

function readScopeCandidate(
	item: PermissionTypedScopeCandidate<ScopeValue>,
	scope: ScopeCatalogEntry,
): PermissionCandidate {
	fields(item, ' value label description ', 'permission candidate')
	const label = textKey(item.label, 'candidate label')
	const display =
		item.description === undefined
			? { label }
			: { label, description: textKey(item.description, 'candidate description') }
	const value = scope.codec.encodeText(item.value)
	return { kind: 'scope', scopeId: scope.scopeId, value, ...display }
}

/** Registrations belong to one Permissions generation and their registering callers. */
export class CandidateDirectory {
	private readonly registrations = new Set<Registration>()
	private readonly subjectSources = new Set<SubjectEntry>()
	private readonly scopeSources = new Map<string, Set<ScopeEntry>>()

	get available(): boolean {
		return this.subjectSources.size > 0 || this.scopeSources.size > 0
	}

	register(source: PermissionCandidateSource, owner: Context): PermissionCandidateHandle {
		fields(source, ' subjects scopes ', 'permission candidate source')
		const { subjects, scopes } = source
		if (subjects !== undefined && typeof subjects !== 'function') {
			throw new TypeError('Permission subject candidate source must be a function')
		}
		if (scopes !== undefined && !Array.isArray(scopes)) {
			throw new TypeError('Permission scope candidate sources must be an array')
		}
		if (subjects === undefined && (!scopes || scopes.length === 0)) {
			throw new TypeError(
				'Permission candidate source requires subjects and/or at least one scope handler',
			)
		}

		const controller = new AbortController()
		const subjectEntry: SubjectEntry | undefined =
			subjects !== undefined ? { search: subjects, signal: controller.signal } : undefined
		const scopeEntries: ScopeEntry[] = []
		if (scopes !== undefined) {
			const seenScopeIds = new Set<string>()
			for (let index = 0; index < scopes.length; index++) {
				const entry = scopes[index]!
				fields(entry, ' scope search ', `scope candidate source[${index}]`)
				if (!entry.scope || typeof entry.scope !== 'object' || !('scopeId' in entry.scope)) {
					throw new TypeError('Scope candidate source requires a scope declaration or key')
				}
				if (typeof entry.search !== 'function') {
					throw new TypeError('Scope candidate source search must be a function')
				}
				const scopeId = textKey(entry.scope.scopeId, 'scopeId')
				if (seenScopeIds.has(scopeId)) {
					throw new TypeError(`Duplicate scope candidate source for ${scopeId}`)
				}
				seenScopeIds.add(scopeId)
				scopeEntries.push({ scopeId, search: entry.search, signal: controller.signal })
			}
		}

		let cleanup: { cancel(): void } | undefined
		const dispose = () => {
			if (!this.registrations.delete(registration)) return
			if (subjectEntry !== undefined) this.subjectSources.delete(subjectEntry)
			for (const entry of scopeEntries) {
				const bucket = this.scopeSources.get(entry.scopeId)
				if (bucket) {
					bucket.delete(entry)
					if (bucket.size === 0) this.scopeSources.delete(entry.scopeId)
				}
			}
			controller.abort()
			cleanup?.cancel()
		}
		const registration: Registration = { signal: controller.signal, dispose }
		cleanup = owner.effects.defer(dispose, { tag: 'permission-candidates' })
		if (!controller.signal.aborted) {
			this.registrations.add(registration)
			if (subjectEntry !== undefined) this.subjectSources.add(subjectEntry)
			for (const entry of scopeEntries) {
				let bucket = this.scopeSources.get(entry.scopeId)
				if (!bucket) this.scopeSources.set(entry.scopeId, (bucket = new Set()))
				bucket.add(entry)
			}
		}
		return Object.assign(() => dispose(), {
			[Symbol.dispose]: dispose,
		}) as PermissionCandidateHandle
	}

	stop(): void {
		for (const registration of Array.from(this.registrations)) registration.dispose()
	}

	async search(
		input: PermissionCandidateQuery,
		context: PermissionCandidateSearchContext,
		scopes: PermissionEngine.Scopes,
	): Promise<PermissionCandidates> {
		const query = candidateQuery(input, scopes)
		const items: PermissionCandidate[] = []
		const identities = new Set<string>()
		let hint: string | undefined

		if (query.kind === 'subject') {
			const { kind: _kind, ...subjectQuery } = query
			const entries = [...this.subjectSources]
			const found = await Promise.all(
				entries.map((entry) => readSubjectSource(entry, subjectQuery, context)),
			)
			context.signal.throwIfAborted()
			for (let index = 0; index < found.length; index++) {
				const result = found[index]
				if (!result || entries[index]!.signal.aborted) continue
				if (hint === undefined && result.hint !== undefined)
					hint = textKey(result.hint, 'candidate hint')
				for (const item of result.items.slice(0, query.limit)) {
					if (items.length >= query.limit) break
					const candidate = readSubjectCandidate(item)
					const identity = candidate.kind === 'subject' ? candidate.subjectKey : candidate.value
					if (identities.has(identity)) continue
					identities.add(identity)
					items.push(candidate)
				}
			}
			return { items, ...(hint !== undefined && { hint }) }
		}

		const scope = scopes.scope(query.scopeId)
		if (!scope) {
			throw new TypeError(`Unknown permission scope: ${query.scopeId}`)
		}
		const { kind: _kind, ...scopeQuery } = query
		const entries = [...(this.scopeSources.get(query.scopeId) ?? [])]
		const found = await Promise.all(
			entries.map((entry) => readScopeSource(entry, scopeQuery, context)),
		)
		context.signal.throwIfAborted()
		for (let index = 0; index < found.length; index++) {
			const result = found[index]
			if (!result || entries[index]!.signal.aborted) continue
			if (hint === undefined && result.hint !== undefined)
				hint = textKey(result.hint, 'candidate hint')
			for (const item of result.items.slice(0, query.limit)) {
				if (items.length >= query.limit) break
				const candidate = readScopeCandidate(item, scope)
				const identity = candidate.kind === 'scope' ? candidate.value : candidate.subjectKey
				if (identities.has(identity)) continue
				identities.add(identity)
				items.push(candidate)
			}
		}
		return { items, ...(hint !== undefined && { hint }) }
	}
}
