import { Alert, Button, Code, Group, Loader, Text } from '@mantine/core'
import { formatPluginDefinitionReference, type PluginDefinitionAddress } from '@pluxel/core'
import type { WorkbenchQueryResult } from '@pluxel/workbench/react'
import { useRef, useState } from 'react'
import type {
	PermissionEditReceipt,
	PermissionGrant,
	PermissionOwner,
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

export function scopeText(selector: SerializedScopeSelector): string {
	return selector.length > 0
		? selector.map(({ key, values }) => `${key} = ${values.join(' / ')}`).join(' · ')
		: '全局'
}

export function ownerText(owner: PermissionOwner): string {
	return owner.kind === 'role' ? `角色 #${owner.roleId}` : owner.subjectKey
}

export function expiryText(expiry: number | null): string {
	if (expiry === null) return '永久'
	const date = new Date(expiry)
	return Number.isNaN(date.getTime()) ? `${expiry} ms` : date.toLocaleString()
}

export function definitionLabel(address: PluginDefinitionAddress): string {
	return formatPluginDefinitionReference(address)
}

export function GrantAddress({ rule }: { rule: Pick<PermissionGrant, 'pattern' | 'definition'> }) {
	return (
		<>
			<Code style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{rule.pattern}</Code>
			<Text size="xs" c="dimmed" mt={2} style={{ overflowWrap: 'anywhere' }}>
				{definitionLabel(rule.definition)}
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
				setNotice(`已保存，策略版本 ${result.value.policyRevision}。`)
				return result.value
			}
			const failure = result.error
			switch (failure.code) {
				case 'REVISION_CONFLICT':
					onRevision(failure.currentRevision)
					setError(`策略已更新到版本 ${failure.currentRevision}。请从列表核对新版本后再提交。`)
					break
				case 'COMMIT_UNKNOWN':
					onRevision()
					onUncertain?.()
					setError('提交结果未知。请先刷新，核对目标规则或成员绑定是否已经生效。')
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
