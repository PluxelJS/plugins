export const PAGE_SIZE = 50
export const MAX_ACTION_PAGE_SIZE = 500

export class PermissionCursorStaleError extends Error {
	override readonly name = 'PermissionCursorStaleError'
	readonly code = 'cursor_stale' as const
}

export function cursor<K>(token: string | undefined, query: string, parse: (value: unknown) => K) {
	if (token === undefined) return undefined
	if (typeof token !== 'string') throw new TypeError('cursor must be a string')
	let parts: unknown
	try {
		parts = JSON.parse(token)
	} catch (error) {
		throw new TypeError('Invalid Permissions cursor', { cause: error })
	}
	if (
		!Array.isArray(parts) ||
		parts.length !== 3 ||
		parts[0] !== query ||
		typeof parts[1] !== 'number' ||
		!Number.isSafeInteger(parts[1]) ||
		parts[1] < 0
	)
		throw new PermissionCursorStaleError(
			'Permissions cursor no longer matches this query. Read the first page again.',
		)
	return { revision: parts[1], after: parse(parts[2]) }
}

export function page<T, Out>(
	query: string,
	expected: number | undefined,
	revision: number,
	items: readonly T[],
	key: (item: T, index: number) => unknown,
	project: (item: T) => Out,
	pageSize: number = PAGE_SIZE,
) {
	if (expected !== undefined && expected !== revision)
		throw new PermissionCursorStaleError(
			'Permissions changed between pages. Read the first page again.',
		)
	const visible = items.slice(0, pageSize)
	return {
		items: visible.map(project),
		nextCursor:
			items.length > pageSize
				? JSON.stringify([query, revision, key(visible[visible.length - 1], visible.length - 1)])
				: null,
	}
}

export const fetchPageSize = PAGE_SIZE + 1

export function tuple(raw: unknown, length: number): unknown[] {
	if (!Array.isArray(raw) || raw.length !== length)
		throw new TypeError('Invalid Permissions cursor key')
	return raw
}
