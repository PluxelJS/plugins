import { usePermissionLocale } from './manager.scope.ts'
import { baseLocale, type Locale } from '#i18n'
import { m } from '#i18n/messages'
import { Alert, Button, Code, Group, Loader, Text } from '@mantine/core'
import {
	IconArrowBackUp,
	IconArrowDown as TablerIconArrowDown,
	IconArrowUp as TablerIconArrowUp,
	IconChevronDown as TablerIconChevronDown,
	IconChevronRight as TablerIconChevronRight,
	IconClock as TablerIconClock,
	IconCopy as TablerIconCopy,
	IconFlask as TablerIconFlask,
	IconGripVertical,
	IconListTree as TablerIconListTree,
	IconPin as TablerIconPin,
	IconPinned,
	IconPlus as TablerIconPlus,
	IconRefresh as TablerIconRefresh,
	IconSearch as TablerIconSearch,
	IconTools as TablerIconTools,
	IconTrash as TablerIconTrash,
	IconX as TablerIconX,
} from '@tabler/icons-react'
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

interface IconProps {
	readonly size?: number
}

const ICON_STYLE = { display: 'block', flexShrink: 0 } as const

export function IconPlus({ size = 14 }: IconProps) {
	return <TablerIconPlus size={size} stroke={1.7} aria-hidden style={ICON_STYLE} />
}

export function IconX({ size = 14 }: IconProps) {
	return <TablerIconX size={size} stroke={1.7} aria-hidden style={ICON_STYLE} />
}

export function IconTrash({ size = 14 }: IconProps) {
	return <TablerIconTrash size={size} stroke={1.7} aria-hidden style={ICON_STYLE} />
}

export function IconUndo({ size = 14 }: IconProps) {
	return <IconArrowBackUp size={size} stroke={1.7} aria-hidden style={ICON_STYLE} />
}

export function IconCopy({ size = 14 }: IconProps) {
	return <TablerIconCopy size={size} stroke={1.7} aria-hidden style={ICON_STYLE} />
}

export function IconPin({ size = 14, filled }: IconProps & { readonly filled?: boolean }) {
	return filled ? (
		<IconPinned size={size} stroke={1.7} aria-hidden style={ICON_STYLE} />
	) : (
		<TablerIconPin size={size} stroke={1.7} aria-hidden style={ICON_STYLE} />
	)
}

export function IconArrowUp({ size = 14 }: IconProps) {
	return <TablerIconArrowUp size={size} stroke={1.7} aria-hidden style={ICON_STYLE} />
}

export function IconArrowDown({ size = 14 }: IconProps) {
	return <TablerIconArrowDown size={size} stroke={1.7} aria-hidden style={ICON_STYLE} />
}

export function IconGrip({ size = 14 }: IconProps) {
	return <IconGripVertical size={size} stroke={1.7} aria-hidden style={ICON_STYLE} />
}

export function IconSearch({ size = 14 }: IconProps) {
	return <TablerIconSearch size={size} stroke={1.7} aria-hidden style={ICON_STYLE} />
}

export function IconRefresh({ size = 14 }: IconProps) {
	return <TablerIconRefresh size={size} stroke={1.7} aria-hidden style={ICON_STYLE} />
}

export function IconClock({ size = 14 }: IconProps) {
	return <TablerIconClock size={size} stroke={1.7} aria-hidden style={ICON_STYLE} />
}

export function IconFlask({ size = 14 }: IconProps) {
	return <TablerIconFlask size={size} stroke={1.7} aria-hidden style={ICON_STYLE} />
}

export function IconTools({ size = 14 }: IconProps) {
	return <TablerIconTools size={size} stroke={1.7} aria-hidden style={ICON_STYLE} />
}

export function IconChevronRight({ size = 14 }: IconProps) {
	return <TablerIconChevronRight size={size} stroke={1.7} aria-hidden style={ICON_STYLE} />
}

export function IconChevronDown({ size = 14 }: IconProps) {
	return <TablerIconChevronDown size={size} stroke={1.7} aria-hidden style={ICON_STYLE} />
}

export function IconListTree({ size = 14 }: IconProps) {
	return <TablerIconListTree size={size} stroke={1.7} aria-hidden style={ICON_STYLE} />
}
