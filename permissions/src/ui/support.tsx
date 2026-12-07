import { Alert, Button, Code, Group, Loader, Text } from '@mantine/core'
import { formatPluginDefinitionReference, type PluginDefinitionAddress } from '@pluxel/core'
import { formatScopeId } from '@pluxel/services/permissions'
import type { WorkbenchQueryResult } from '@pluxel/workbench/react'
import { useRef, useState } from 'react'
import { patternsOf } from '../catalog.ts'
import type {
	PermissionAction,
	PermissionEditReceipt,
	PermissionGrant,
	PermissionOwner,
	PermissionScope,
	SerializedScopeSelector,
} from '../contracts.ts'
import type { PermissionWriteDto } from '../workbench.ts'

const EMPTY_CURSORS: readonly string[] = []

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
	if (!page.previous && next === null) return null
	return (
		<Group gap="xs">
			<Button size="xs" variant="default" onClick={page.back} disabled={busy || !page.previous}>
				上一页
			</Button>
			<Button
				size="xs"
				variant="default"
				onClick={() => next !== null && page.next(next)}
				disabled={busy || next === null}
			>
				下一页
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
	if (query.isPending) return <Loader size="sm" aria-label="正在加载" />
	if (query.status !== 'error') return null
	return (
		<Alert color="red" role="alert" title="读取失败">
			<Text size="sm">{errorMessage(query.error)}</Text>
			<Button
				mt="xs"
				size="xs"
				variant="light"
				onClick={() => {
					if (page?.previous) page.first()
					else void query.refetch().catch(() => undefined)
				}}
			>
				{page?.previous ? '从首页重读' : '重试'}
			</Button>
		</Alert>
	)
}

export function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : '无法完成这次请求。'
}

export function termScopeId(term: {
	readonly definition?: PluginDefinitionAddress
	readonly key: string
}): string {
	return formatScopeId(term.definition, term.key)
}

export function scopeOwnerLabel(scope: { readonly definition?: PluginDefinitionAddress }): string {
	return scope.definition ? shortDefinitionLabel(scope.definition) : '全局根作用域'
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
): string {
	const meta = scopesMap?.get(scopeId)
	if (!meta) return scopeId
	const base = meta.label ?? meta.key
	if (scopesMap) {
		for (const other of scopesMap.values()) {
			if (other.scopeId !== scopeId && (other.label ?? other.key) === base) {
				return `${base} (${scopeOwnerLabel(meta)})`
			}
		}
	}
	return base
}

export function scopeText(
	selector: SerializedScopeSelector,
	scopesMap?: ReadonlyMap<string, PermissionScope>,
): string {
	return selector.length > 0
		? selector
				.map(
					(term) =>
						`${scopeDisplayLabel(termScopeId(term), scopesMap)} = ${term.values.join(' / ')}`,
				)
				.join(' · ')
		: '全局'
}

export function ownerText(
	owner: PermissionOwner,
	roleNameMap?: ReadonlyMap<string, string>,
): string {
	if (owner.kind === 'subject') return owner.subjectKey
	return roleNameMap?.get(`role:${owner.roleId}`) ?? `角色 #${owner.roleId}`
}

export function expiryText(expiry: number | null): string {
	if (expiry === null) return '永久'
	const date = new Date(expiry)
	return Number.isNaN(date.getTime()) ? `${expiry} ms` : date.toLocaleString()
}

export function formatRemaining(expiresAt: number | null, now = Date.now()): string {
	if (expiresAt === null) return '永久'
	const seconds = Math.max(0, Math.ceil((expiresAt - now) / 1000))
	if (!seconds) return '已到期'
	if (seconds >= 86_400) {
		const days = Math.floor(seconds / 86_400)
		const hours = Math.floor((seconds % 86_400) / 3600)
		return hours > 0 ? `${days} 天 ${hours} 小时` : `${days} 天`
	}
	if (seconds >= 3600) {
		const hours = Math.floor(seconds / 3600)
		const mins = Math.floor((seconds % 3600) / 60)
		return mins > 0 ? `${hours} 小时 ${mins} 分` : `${hours} 小时`
	}
	if (seconds >= 60) {
		return `${Math.floor(seconds / 60)} 分`
	}
	return `${seconds} 秒`
}

export const EXPIRY_PRESETS = [
	{ value: 'permanent', label: '永久', minutes: null },
	{ value: '15m', label: '15 分钟', minutes: 15 },
	{ value: '1h', label: '1 小时', minutes: 60 },
	{ value: '1d', label: '1 天', minutes: 1440 },
	{ value: '7d', label: '7 天', minutes: 10_080 },
	{ value: 'custom', label: '自定义分钟', minutes: null },
] as const

export function computeExpiryFromMinutes(minutes: number): number {
	if (!Number.isSafeInteger(minutes) || minutes <= 0) {
		throw new TypeError('请输入大于零的整数分钟数。')
	}
	const timestamp = Date.now() + minutes * 60_000
	if (!Number.isSafeInteger(timestamp)) throw new TypeError('有效期超出可保存范围。')
	return timestamp
}

export function definitionLabel(address: PluginDefinitionAddress): string {
	return formatPluginDefinitionReference(address)
}

export function shortDefinitionLabel(address: PluginDefinitionAddress): string {
	const full = formatPluginDefinitionReference(address)
	const sep = full.indexOf('::')
	if (sep > 0) return full.slice(sep + 2)
	const slash = full.lastIndexOf('/')
	return slash >= 0 ? full.slice(slash + 1) : full
}

export function actionLookupKey(definition: PluginDefinitionAddress, action: string): string {
	return `${formatPluginDefinitionReference(definition)}|${action}`
}

export function buildActionLookup(
	actions: readonly PermissionAction[],
): ReadonlyMap<string, PermissionAction> {
	const map = new Map<string, PermissionAction>()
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
	definition: PluginDefinitionAddress,
	pattern: string,
	actions: readonly PermissionAction[],
): boolean {
	const defKey = formatPluginDefinitionReference(definition)
	for (const item of actions) {
		if (formatPluginDefinitionReference(item.definition) !== defKey) continue
		if (patternMatchesAction(pattern, item.action)) return true
	}
	return false
}

export function GrantAddress({ rule }: { rule: Pick<PermissionGrant, 'pattern' | 'definition'> }) {
	return (
		<>
			<Code style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{rule.pattern}</Code>
			<Text size="xs" c="dimmed" mt={2} style={{ overflowWrap: 'anywhere' }}>
				{shortDefinitionLabel(rule.definition)}
			</Text>
		</>
	)
}

export function usePolicyEdit(onRevision: (revision?: number) => void, onUncertain?: () => void) {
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
				setNotice(`已保存，策略版本 v${result.value.policyRevision}。`)
				return result.value
			}
			const failure = result.error
			switch (failure.code) {
				case 'REVISION_CONFLICT':
					onRevision(failure.currentRevision)
					setError(`策略已更新到版本 v${failure.currentRevision}。请刷新核对后再保存。`)
					break
				case 'COMMIT_UNKNOWN':
					onRevision()
					onUncertain?.()
					setError('提交结果未知。请先刷新，核对目标变更是否已经生效。')
					break
				case 'INVALID_POLICY':
					setError(`${failure.field}：${failure.message}`)
					break
				case 'FORBIDDEN':
					setError(failure.message)
					break
			}
		} catch (caught) {
			onRevision()
			onUncertain?.()
			setError(errorMessage(caught))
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
