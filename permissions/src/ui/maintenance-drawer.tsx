import {
	Alert,
	Badge,
	Button,
	Divider,
	Drawer,
	Group,
	Select,
	Stack,
	Table,
	Text,
} from '@mantine/core'
import { useMemo, useState, type FormEvent } from 'react'
import type { PermissionOwner, PermissionScope } from '../contracts.ts'
import { CandidateInput } from './candidate-input.tsx'
import { byScopeQuery, managerScope } from './manager.scope.ts'
import { groupAvailableScopes } from './scope-input.tsx'
import {
	EditStatus,
	errorMessage,
	expiryText,
	GrantAddress,
	ownerText,
	PageNavigation,
	PageStatus,
	scopeDisplayLabel,
	scopeLabelMap,
	usePageCursor,
	usePolicyEdit,
} from './support.tsx'

const EMPTY_RECOMMENDED = new Set<string>()

interface SelectedScopeResource {
	readonly scopeId: string
	readonly value: string
}

export function MaintenanceDrawer({
	opened,
	onClose,
	scopes,
	roleNameMap,
	policyRevision,
	refresh,
	writable,
	onRefresh,
	onJumpToOwner,
	withinPortal = true,
}: {
	readonly opened: boolean
	onClose(): void
	readonly scopes: readonly PermissionScope[]
	readonly roleNameMap: ReadonlyMap<string, string>
	readonly policyRevision: number
	readonly refresh: number
	readonly writable: boolean
	onRefresh(): void
	onJumpToOwner(owner: PermissionOwner): void
	readonly withinPortal?: boolean
}) {
	const [scopeId, setScopeId] = useState('')
	const [value, setValue] = useState('')
	const [resource, setResource] = useState<SelectedScopeResource>()

	const groupedScopes = useMemo(() => groupAvailableScopes(scopes, EMPTY_RECOMMENDED), [scopes])

	function submit(event: FormEvent) {
		event.preventDefault()
		if (!scopeId.trim() || !value.trim()) return
		setResource({ scopeId: scopeId.trim(), value: value.trim() })
	}

	return (
		<Drawer
			opened={opened}
			onClose={onClose}
			position="right"
			size="lg"
			title="范围与维护"
			withinPortal={withinPortal}
		>
			<Stack gap="md">
				<Stack gap="xs">
					<Text size="sm" fw={600}>
						按精确范围查看与清理
					</Text>
					<form onSubmit={submit}>
						<Group align="end" gap="xs" wrap="wrap">
							<Select
								size="xs"
								label="作用域维度"
								placeholder="选择作用域维度"
								searchable
								data={groupedScopes}
								value={scopeId || null}
								onChange={(next) => {
									setScopeId(next ?? '')
									setValue('')
								}}
								required
								style={{ minWidth: 220 }}
							/>
							<CandidateInput
								size="xs"
								label="资源值"
								value={value}
								onChange={setValue}
								filter={
									scopes.some((item) => item.scopeId === scopeId)
										? { kind: 'scope', scopeId }
										: undefined
								}
							/>
							<Button type="submit" size="xs">
								查看范围
							</Button>
						</Group>
					</form>

					{resource && (
						<ScopeResourceEntries
							resource={resource}
							scopes={scopes}
							roleNameMap={roleNameMap}
							refresh={refresh}
							writable={writable}
							onRefresh={onRefresh}
							onJumpToOwner={(owner) => {
								onJumpToOwner(owner)
								onClose()
							}}
						/>
					)}
				</Stack>

				{writable && (
					<>
						<Divider />
						<PruneExpiredSection policyRevision={policyRevision} onRefresh={onRefresh} />
					</>
				)}
			</Stack>
		</Drawer>
	)
}

function ScopeResourceEntries({
	resource,
	scopes,
	roleNameMap,
	refresh,
	writable,
	onRefresh,
	onJumpToOwner,
}: {
	readonly resource: SelectedScopeResource
	readonly scopes: readonly PermissionScope[]
	readonly roleNameMap: ReadonlyMap<string, string>
	readonly refresh: number
	readonly writable: boolean
	onRefresh(): void
	onJumpToOwner(owner: PermissionOwner): void
}) {
	const { api, host } = managerScope.useWorkbench()
	const edit = usePolicyEdit(onRefresh)
	const page = usePageCursor(`${resource.scopeId}\u0000${resource.value}:${refresh}`)
	const entries = byScopeQuery.useQuery({
		scopeId: resource.scopeId,
		value: resource.value,
		refresh,
		...(page.cursor ? { cursor: page.cursor } : {}),
	})
	const data = entries.data
	const [error, setError] = useState<string>()
	const scopeMap = useMemo(() => scopeLabelMap(scopes), [scopes])
	const meta = scopeMap.get(resource.scopeId)
	const displayScope = scopeDisplayLabel(resource.scopeId, scopeMap)

	async function clear(expectedRevision: number) {
		setError(undefined)
		if (
			await host.confirm({
				title: `清理 ${displayScope} = ${resource.value}？`,
				message: '删除这个精确范围下的所有授权和成员绑定。复合范围和多候选范围需逐条管理。',
				confirmLabel: '清理此范围',
				tone: 'danger',
			})
		) {
			await edit.run(() =>
				api.clearScopePolicyDto({
					scopeId: resource.scopeId,
					value: resource.value,
					expectedRevision,
				}),
			)
		}
	}

	return (
		<Stack gap="xs">
			<Group justify="space-between" align="center">
				<Text size="sm" fw={600}>
					{displayScope}
					{meta ? ` (${meta.key})` : ''} = {resource.value}
				</Text>
				{writable && data && (
					<Button
						color="red"
						variant="light"
						size="xs"
						loading={edit.pending}
						disabled={data.items.length === 0}
						onClick={() =>
							void clear(data.policyRevision).catch((caught: unknown) =>
								setError(errorMessage(caught)),
							)
						}
					>
						清理此范围
					</Button>
				)}
			</Group>
			{error && (
				<Alert role="alert" color="red">
					{error}
				</Alert>
			)}
			<EditStatus edit={edit} />
			<PageStatus query={entries} page={page} />
			{data && (
				<>
					{data.items.length === 0 ? (
						<Text c="dimmed" size="sm">
							此精确范围暂无记录。
						</Text>
					) : (
						<Table.ScrollContainer minWidth={470}>
							<Table verticalSpacing={6} horizontalSpacing="xs">
								<Table.Thead>
									<Table.Tr>
										<Table.Th>类型</Table.Th>
										<Table.Th>归属</Table.Th>
										<Table.Th>详情</Table.Th>
										<Table.Th>到期</Table.Th>
									</Table.Tr>
								</Table.Thead>
								<Table.Tbody>
									{data.items.map((entry) =>
										entry.kind === 'grant' ? (
											<Table.Tr key={`grant:${entry.grant.grantId}`}>
												<Table.Td>
													<Badge
														size="xs"
														variant="light"
														color={entry.grant.effect === 'allow' ? 'green' : 'red'}
													>
														{entry.grant.effect === 'allow' ? '允许规则' : '拒绝规则'}
													</Badge>
												</Table.Td>
												<Table.Td>
													<Button
														size="compact-xs"
														variant="subtle"
														px={4}
														onClick={() => onJumpToOwner(entry.grant.owner)}
													>
														{ownerText(entry.grant.owner, roleNameMap)}
													</Button>
												</Table.Td>
												<Table.Td>
													<GrantAddress rule={entry.grant} />
												</Table.Td>
												<Table.Td>{expiryText(entry.grant.expiresAt)}</Table.Td>
											</Table.Tr>
										) : (
											<Table.Tr key={`membership:${entry.membership.membershipId}`}>
												<Table.Td>
													<Badge size="xs" variant="light" color="indigo">
														成员绑定
													</Badge>
												</Table.Td>
												<Table.Td>
													<Button
														size="compact-xs"
														variant="subtle"
														px={4}
														onClick={() =>
															onJumpToOwner({
																kind: 'subject',
																subjectKey: entry.membership.subjectKey,
															})
														}
													>
														{entry.membership.subjectKey}
													</Button>
												</Table.Td>
												<Table.Td>
													<Button
														size="compact-xs"
														variant="subtle"
														px={4}
														onClick={() =>
															onJumpToOwner({ kind: 'role', roleId: entry.membership.roleId })
														}
													>
														{roleNameMap.get(`role:${entry.membership.roleId}`) ??
															`角色 #${entry.membership.roleId}`}
													</Button>
												</Table.Td>
												<Table.Td>{expiryText(entry.membership.expiresAt)}</Table.Td>
											</Table.Tr>
										),
									)}
								</Table.Tbody>
							</Table>
						</Table.ScrollContainer>
					)}
					<PageNavigation page={page} next={data.nextCursor} busy={entries.isFetching} />
				</>
			)}
		</Stack>
	)
}

function PruneExpiredSection({
	policyRevision,
	onRefresh,
}: {
	readonly policyRevision: number
	onRefresh(): void
}) {
	const { api, host } = managerScope.useWorkbench()
	const edit = usePolicyEdit(onRefresh)
	const [error, setError] = useState<string>()

	async function prune() {
		setError(undefined)
		if (
			await host.confirm({
				title: '清理整个策略域的过期记录？',
				message: '已过期的授权和成员绑定将从历史列表删除。',
				confirmLabel: '清理过期记录',
				tone: 'danger',
			})
		) {
			await edit.run(() => api.pruneExpiredDto({ expectedRevision: policyRevision }))
		}
	}

	return (
		<Stack gap="xs">
			<Text size="sm" fw={600}>
				全域维护
			</Text>
			<Text size="xs" c="dimmed">
				已过期的授权和成员绑定不会参与裁决，但仍保留在历史列表中。可按需批量清理。
			</Text>
			<Button
				w="fit-content"
				size="xs"
				variant="light"
				color="red"
				loading={edit.pending}
				onClick={() => void prune().catch((caught: unknown) => setError(errorMessage(caught)))}
			>
				清理全域过期记录
			</Button>
			{error && (
				<Alert role="alert" color="red">
					{error}
				</Alert>
			)}
			<EditStatus edit={edit} />
		</Stack>
	)
}
