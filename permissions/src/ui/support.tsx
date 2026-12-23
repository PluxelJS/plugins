import { usePermissionLocale } from './manager.scope.ts'
import { baseLocale, type Locale } from '#i18n'
import { m } from '#i18n/messages'
import { Alert, Button, Code, Group, Loader, Text } from '@mantine/core'
import { formatPluginDefinitionReference, type PluginDefinitionAddress } from '@pluxel/core'
import { formatPermissionScopeId } from '@pluxel/services/permissions'
import type { WorkbenchQueryResult } from '@pluxel/workbench/react'
import { useRef, useState } from 'react'
import { patternsOf } from '../catalog.ts'
import {
	ALL_PERMISSIONS_DEFINITION,
	type PermissionCatalogAction,
	type PermissionEditReceipt,
	type PermissionGrant,
	type PermissionGrantDefinition,
	type PermissionOwner,
	type PermissionScope,
	type PermissionScopeSelectorDto,
} from '../contracts.ts'
import type { PermissionWriteDto } from '../workbench.ts'

const EMPTY_CURSORS: readonly string[] = []
const NATURAL_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

export function compareNatural(a: string, b: string): number {
	return NATURAL_COLLATOR.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0)
}

/**
 * Segment-wise natural comparison for permission patterns so `*` comes first,
 * `prefix.*` sits immediately before `prefix.action`, and numeric segments sort naturally.
 */
export function comparePermissionPattern(a: string, b: string): number {
	if (a === b) return 0
	if (a === '*') return -1
	if (b === '*') return 1
	const aParts = a.split('.')
	const bParts = b.split('.')
	const minLen = Math.min(aParts.length, bParts.length)
	for (let i = 0; i < minLen; i++) {
		const ap = aParts[i]!
		const bp = bParts[i]!
		if (ap === bp) continue
		if (ap === '*') return -1
		if (bp === '*') return 1
		const diff = compareNatural(ap, bp)
		if (diff !== 0) return diff
	}
	return aParts.length - bParts.length || compareNatural(a, b)
}

export function usePageCursor(key: unknown) {
	const [state, setState] = useState<{ key: unknown; cursors: readonly string[] }>()
	const cursors = state && state.key === key ? state.cursors : EMPTY_CURSORS
	return {
		cursor: cursors.at(-1),
		previous: cursors.length > 0,
		first: () => setState({ key, cursors: EMPTY_CURSORS }),
		back: () => setState({ key, cursors: cursors.slice(0, -1) }),
		next: (cursor: string) => setState({ key, cursors: [...cursors, cursor] }),
	}
}

export function PageNavigation({
	page,
	next,
	busy,
}: {
	page: ReturnType<typeof usePageCursor>
	next: string | null
	busy: boolean
}) {
	const locale = usePermissionLocale()
	if (!page.previous && next === null) return null
	return (
		<Group gap="xs">
			<Button size="xs" variant="default" onClick={page.back} disabled={busy || !page.previous}>
				{m.previous_page({}, { locale })}
			</Button>
			<Button
				size="xs"
				variant="default"
				onClick={() => next !== null && page.next(next)}
				disabled={busy || next === null}
			>
				{m.next_page({}, { locale })}
			</Button>
		</Group>
	)
}

export function PageStatus({
	query,
	page,
}: {
	query: WorkbenchQueryResult<unknown>
	page?: ReturnType<typeof usePageCursor>
}) {
	const locale = usePermissionLocale()
	if (query.isPending) return <Loader size="sm" aria-label={m.loading({}, { locale })} />
	if (query.status !== 'error') return null
	return (
		<Alert color="red" role="alert" title={m.request_failed({}, { locale })}>
			<Text size="sm">{errorMessage(query.error, locale)}</Text>
			<Button
				mt="xs"
				size="xs"
				variant="light"
				onClick={() => {
					if (page?.previous) page.first()
					else void query.refetch().catch(() => undefined)
				}}
			>
				{page?.previous ? m.reload_first_page({}, { locale }) : m.retry({}, { locale })}
			</Button>
		</Alert>
	)
}

export function errorMessage(error: unknown, locale: Locale = baseLocale): string {
	return error instanceof Error ? error.message : m.request_error_fallback({}, { locale })
}

export function termScopeId(term: {
	readonly definition?: PluginDefinitionAddress
	readonly key: string
}): string {
	return formatPermissionScopeId({ definition: term.definition, key: term.key })
}

export function scopeOwnerLabel(
	scope: { readonly definition?: PluginDefinitionAddress },
	locale: Locale = baseLocale,
): string {
	return scope.definition
		? shortDefinitionLabel(scope.definition)
		: m.host_root_scope({}, { locale })
}

export function scopeLabelMap(
	scopes: readonly PermissionScope[],
): ReadonlyMap<string, PermissionScope> {
	const map = new Map<string, PermissionScope>()
	for (const scope of scopes) map.set(scope.scopeId, scope)
	return map
}

export function scopeDisplayLabel(
	scopeId: string,
	scopesMap?: ReadonlyMap<string, PermissionScope>,
	locale: Locale = baseLocale,
): string {
	const meta = scopesMap?.get(scopeId)
	if (!meta) return scopeId
	const base = meta.label ?? meta.key
	if (scopesMap) {
		for (const other of scopesMap.values()) {
			if (other.scopeId !== scopeId && (other.label ?? other.key) === base) {
				return `${base} (${scopeOwnerLabel(meta, locale)})`
			}
		}
	}
	return base
}

export function scopeText(
	selector: PermissionScopeSelectorDto,
	scopesMap?: ReadonlyMap<string, PermissionScope>,
	locale: Locale = baseLocale,
): string {
	return selector.length > 0
		? selector
				.map(
					(term) =>
						`${scopeDisplayLabel(termScopeId(term), scopesMap, locale)} = ${term.values.join(' / ')}`,
				)
				.join(' · ')
		: m.global({}, { locale })
}

export function ownerText(
	owner: PermissionOwner,
	roleNameMap?: ReadonlyMap<string, string>,
	locale: Locale = baseLocale,
): string {
	if (owner.kind === 'subject') return owner.subjectKey
	return (
		roleNameMap?.get(`role:${owner.roleId}`) ?? m.role_number({ roleId: owner.roleId }, { locale })
	)
}

export function expiryText(expiry: number | null, locale: Locale = baseLocale): string {
	if (expiry === null) return m.permanent({}, { locale })
	const date = new Date(expiry)
	return Number.isNaN(date.getTime()) ? `${expiry} ms` : date.toLocaleString(locale)
}

export function formatRemaining(
	expiresAt: number | null,
	now = Date.now(),
	locale: Locale = baseLocale,
): string {
	if (expiresAt === null) return m.permanent({}, { locale })
	const seconds = Math.max(0, Math.ceil((expiresAt - now) / 1000))
	if (!seconds) return m.expired({}, { locale })
	if (seconds >= 86_400) {
		const days = Math.floor(seconds / 86_400)
		const hours = Math.floor((seconds % 86_400) / 3600)
		return hours > 0
			? m.remaining_days_hours({ days, hours }, { locale })
			: m.remaining_days({ days }, { locale })
	}
	if (seconds >= 3600) {
		const hours = Math.floor(seconds / 3600)
		const mins = Math.floor((seconds % 3600) / 60)
		return mins > 0
			? m.remaining_hours_minutes({ hours, mins }, { locale })
			: m.remaining_hours({ hours }, { locale })
	}
	if (seconds >= 60) {
		return m.remaining_minutes({ value1: Math.floor(seconds / 60) }, { locale })
	}
	return m.remaining_seconds({ seconds }, { locale })
}

export function expiryPresets(locale: Locale) {
	return [
		{ value: 'permanent', label: m.permanent({}, { locale }), minutes: null },
		{ value: '15m', label: m.fifteen_minutes({}, { locale }), minutes: 15 },
		{ value: '1h', label: m.one_hour({}, { locale }), minutes: 60 },
		{ value: '1d', label: m.one_day({}, { locale }), minutes: 1440 },
		{ value: '7d', label: m.seven_days({}, { locale }), minutes: 10_080 },
		{ value: 'custom', label: m.custom_minutes({}, { locale }), minutes: null },
	] as const
}

export function computeExpiryFromMinutes(minutes: number, locale: Locale = baseLocale): number {
	if (!Number.isSafeInteger(minutes) || minutes <= 0) {
		throw new TypeError(m.positive_minutes({}, { locale }))
	}
	const timestamp = Date.now() + minutes * 60_000
	if (!Number.isSafeInteger(timestamp)) throw new TypeError(m.expiry_out_of_range({}, { locale }))
	return timestamp
}

export function formatGrantDefinitionKey(address: PermissionGrantDefinition): string {
	return address === ALL_PERMISSIONS_DEFINITION
		? ALL_PERMISSIONS_DEFINITION
		: formatPluginDefinitionReference(address)
}

export function shortDefinitionLabel(
	address: PermissionGrantDefinition,
	locale: Locale = baseLocale,
): string {
	if (address === ALL_PERMISSIONS_DEFINITION) return m.all_plugins({}, { locale })
	const full = formatPluginDefinitionReference(address)
	const sep = full.indexOf('::')
	if (sep > 0) return full.slice(sep + 2)
	const slash = full.lastIndexOf('/')
	return slash >= 0 ? full.slice(slash + 1) : full
}

export function actionLookupKey(definition: PermissionGrantDefinition, action: string): string {
	return `${formatGrantDefinitionKey(definition)}|${action}`
}

export function buildActionLookup(
	actions: readonly PermissionCatalogAction[],
): ReadonlyMap<string, PermissionCatalogAction> {
	const map = new Map<string, PermissionCatalogAction>()
	for (const action of actions) {
		map.set(actionLookupKey(action.definition, action.action), action)
	}
	return map
}

export function patternMatchesAction(pattern: string, actionName: string): boolean {
	if (pattern === actionName) return true
	if (pattern === '*') return true
	if (pattern.endsWith('.*')) {
		return patternsOf(actionName).includes(pattern)
	}
	return false
}

export function patternMatchesCatalog(
	definition: PermissionGrantDefinition,
	pattern: string,
	actions: readonly PermissionCatalogAction[],
): boolean {
	if (definition === ALL_PERMISSIONS_DEFINITION) return pattern === '*'
	const defKey = formatPluginDefinitionReference(definition)
	for (const item of actions) {
		if (formatPluginDefinitionReference(item.definition) !== defKey) continue
		if (patternMatchesAction(pattern, item.action)) return true
	}
	return false
}

export function GrantAddress({ rule }: { rule: Pick<PermissionGrant, 'pattern' | 'definition'> }) {
	const locale = usePermissionLocale()
	return (
		<>
			<Code style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{rule.pattern}</Code>
			<Text size="xs" c="dimmed" mt={2} style={{ overflowWrap: 'anywhere' }}>
				{shortDefinitionLabel(rule.definition, locale)}
			</Text>
		</>
	)
}

export function usePolicyEdit(onRevision: (revision?: number) => void, onUncertain?: () => void) {
	const locale = usePermissionLocale()
	const active = useRef(false)
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string>()
	const [notice, setNotice] = useState<string>()

	async function run<T extends PermissionEditReceipt>(
		operation: () => Promise<PermissionWriteDto<T>>,
	): Promise<T | undefined> {
		if (active.current) return undefined
		active.current = true
		setPending(true)
		setError(undefined)
		setNotice(undefined)
		try {
			const result = await operation()
			if (result.ok) {
				onRevision(result.value.policyRevision)
				setNotice(m.policy_saved({ policyRevision: result.value.policyRevision }, { locale }))
				return result.value
			}
			const failure = result.error
			switch (failure.code) {
				case 'revision_conflict':
					onRevision(failure.currentRevision)
					setError(
						m.edit_revision_conflict({ currentRevision: failure.currentRevision }, { locale }),
					)
					break
				case 'commit_unknown':
					onRevision()
					onUncertain?.()
					setError(m.edit_result_unknown({}, { locale }))
					break
				case 'invalid_policy':
					setError(
						locale.startsWith('zh')
							? `${failure.field}：${failure.message}`
							: `${failure.field}: ${failure.message}`,
					)
					break
				case 'forbidden':
					setError(m.session_read_only({}, { locale }))
					break
			}
		} catch (caught) {
			onRevision()
			onUncertain?.()
			setError(errorMessage(caught, locale))
		} finally {
			active.current = false
			setPending(false)
		}
		return undefined
	}

	return {
		run,
		pending,
		error,
		notice,
		clearStatus: () => {
			setError(undefined)
			setNotice(undefined)
		},
	}
}

export function EditStatus({
	edit,
}: {
	edit: Pick<ReturnType<typeof usePolicyEdit>, 'error' | 'notice'>
}) {
	if (edit.error)
		return (
			<Alert color="red" role="alert">
				{edit.error}
			</Alert>
		)
	if (edit.notice)
		return (
			<Text size="sm" role="status">
				{edit.notice}
			</Text>
		)
	return null
}

// Crisp inline SVG icons (zero external icon dependency)
interface IconProps {
	readonly size?: number
}

function Svg({
	size = 14,
	children,
}: {
	readonly size?: number
	readonly children: React.ReactNode
}) {
	return (
		<svg
			width={size}
			height={size}
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth={2}
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			style={{ display: 'block', flexShrink: 0 }}
		>
			{children}
		</svg>
	)
}

export function IconPlus({ size }: IconProps) {
	return (
		<Svg size={size}>
			<path d="M12 5v14M5 12h14" />
		</Svg>
	)
}

export function IconX({ size }: IconProps) {
	return (
		<Svg size={size}>
			<path d="M18 6 6 18M6 6l12 12" />
		</Svg>
	)
}

export function IconTrash({ size }: IconProps) {
	return (
		<Svg size={size}>
			<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" />
		</Svg>
	)
}

export function IconUndo({ size }: IconProps) {
	return (
		<Svg size={size}>
			<path d="M9 14 4 9l5-5" />
			<path d="M20 20v-7a4 4 0 0 0-4-4H4" />
		</Svg>
	)
}

export function IconCopy({ size }: IconProps) {
	return (
		<Svg size={size}>
			<rect x="9" y="9" width="13" height="13" rx="2" />
			<path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
		</Svg>
	)
}

export function IconPin({ size, filled }: IconProps & { readonly filled?: boolean }) {
	return (
		<Svg size={size}>
			<path d="M12 17v5M9 4h6l-1 5 3 3v2H7v-2l3-3-1-5z" fill={filled ? 'currentColor' : 'none'} />
		</Svg>
	)
}

export function IconArrowUp({ size }: IconProps) {
	return (
		<Svg size={size}>
			<path d="m18 15-6-6-6 6" />
		</Svg>
	)
}

export function IconArrowDown({ size }: IconProps) {
	return (
		<Svg size={size}>
			<path d="m6 9 6 6 6-6" />
		</Svg>
	)
}

export function IconGrip({ size }: IconProps) {
	return (
		<Svg size={size}>
			<circle cx="9" cy="6" r="1" fill="currentColor" />
			<circle cx="15" cy="6" r="1" fill="currentColor" />
			<circle cx="9" cy="12" r="1" fill="currentColor" />
			<circle cx="15" cy="12" r="1" fill="currentColor" />
			<circle cx="9" cy="18" r="1" fill="currentColor" />
			<circle cx="15" cy="18" r="1" fill="currentColor" />
		</Svg>
	)
}

export function IconSearch({ size }: IconProps) {
	return (
		<Svg size={size}>
			<circle cx="11" cy="11" r="7" />
			<path d="m21 21-4.35-4.35" />
		</Svg>
	)
}

export function IconRefresh({ size }: IconProps) {
	return (
		<Svg size={size}>
			<path d="M21 12a9 9 0 1 1-2.64-6.36L21 8" />
			<path d="M21 3v5h-5" />
		</Svg>
	)
}

export function IconClock({ size }: IconProps) {
	return (
		<Svg size={size}>
			<circle cx="12" cy="12" r="9" />
			<path d="M12 7v5l3 3" />
		</Svg>
	)
}

export function IconFlask({ size }: IconProps) {
	return (
		<Svg size={size}>
			<path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.7 3h10.6a2 2 0 0 0 1.7-3l-5-9V3" />
		</Svg>
	)
}

export function IconTools({ size }: IconProps) {
	return (
		<Svg size={size}>
			<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18v3h3l6.3-6.3a4 4 0 0 0 5.4-5.4l-2.3 2.3-2.8-2.8 2.1-2.5z" />
		</Svg>
	)
}

export function IconChevronRight({ size }: IconProps) {
	return (
		<Svg size={size}>
			<path d="m9 18 6-6-6-6" />
		</Svg>
	)
}

export function IconChevronDown({ size }: IconProps) {
	return (
		<Svg size={size}>
			<path d="m6 9 6 6 6-6" />
		</Svg>
	)
}

export function IconListTree({ size }: IconProps) {
	return (
		<Svg size={size}>
			<path d="M21 12h-8M21 6H8M21 18h-8M3 6v4c0 1.1.9 2 2 2h3M3 10v6c0 1.1.9 2 2 2h3" />
		</Svg>
	)
}
