/** SQLite reserves the empty key for a global rule or membership. */
export function encodeScopeKey(value: unknown): string {
	if (value === undefined) return ''
	if (
		typeof value !== 'string' ||
		value.length === 0 ||
		value.includes('\0') ||
		!value.isWellFormed()
	)
		throw new TypeError('scopeKey must be omitted or a non-empty, well-formed string without NUL')
	return value
}

function appliesToScope(storedKey: string, requestKey: string): boolean {
	return storedKey === '' || storedKey === requestKey
}

/** Bindings of one subject. The caller orders the resulting groups by rank. */
export function applicableGroupIds(
	bindings: readonly { readonly groupId: number; readonly scopeKey: string }[],
	scopeKey?: string,
): Set<number> {
	const requestKey = encodeScopeKey(scopeKey)
	const ids = new Set<number>()
	for (const binding of bindings) {
		if (appliesToScope(binding.scopeKey, requestKey)) ids.add(binding.groupId)
	}
	return ids
}

export interface StoredRule {
	readonly pattern: string
	readonly effect: 'allow' | 'deny'
	readonly scopeKey: string
}

/** Reference lookup for one policy layer and definition, with a declared exact action. */
export function matchPermissionRule(
	rules: readonly StoredRule[],
	request: { readonly action: string; readonly scopeKey?: string },
): StoredRule | undefined {
	const requestKey = encodeScopeKey(request.scopeKey)
	let best: StoredRule | undefined
	let bestSpecificity = -1
	for (const rule of rules) {
		if (!appliesToScope(rule.scopeKey, requestKey)) continue
		const specificity = actionSpecificity(rule.pattern, request.action)
		if (specificity < 0) continue
		// The stored key is unique within this layer, so no later rule can outrank this one.
		if (specificity === Infinity && rule.scopeKey === requestKey) return rule
		if (
			specificity > bestSpecificity ||
			(specificity === bestSpecificity && rule.scopeKey !== '')
		) {
			best = rule
			bestSpecificity = specificity
		}
	}
	return best
}

function actionSpecificity(pattern: string, action: string): number {
	if (pattern === action) return Infinity
	if (pattern === '*') return 0
	if (pattern.endsWith('.*') && action.startsWith(pattern.slice(0, -1))) return pattern.length
	return -1
}
