import { Alert, Autocomplete, Button, Group, Stack, Table, Text, TextInput } from '@mantine/core'
import { useState, type FormEvent } from 'react'
import type { PermissionScope, PermissionScopeResource } from '../contracts.ts'
import type { OpenEditor } from './edit-policy.tsx'
import { byScopeQuery, managerScope, rolesQuery } from './manager.scope.ts'
import { validateScopeInput } from './scope-input.tsx'
import {
	EditStatus,
	errorMessage,
	expiryText,
	GrantAddress,
	ownerText,
	PageNavigation,
	PageStatus,
	usePageCursor,
	usePolicyEdit,
} from './support.tsx'

export function ScopePanel({
	scopes,
	refresh,
	writable,
	onRefresh,
	open,
}: {
	scopes: readonly PermissionScope[]
	refresh: number
	writable: boolean
	onRefresh(): void
	open: OpenEditor
}) {
	const [key, setKey] = useState('')
	const [value, setValue] = useState('')
	const [resource, setResource] = useState<PermissionScopeResource>()
	const [error, setError] = useState<string>()

	function submit(event: FormEvent) {
		event.preventDefault()
		setError(undefined)
		try {
			if (scopes.some((scope) => scope.key === key))
				validateScopeInput([{ key, values: [value] }], scopes)
			setResource({ key, value })
		} catch (caught) {
			setError(errorMessage(caught))
		}
	}
	return (
		<Stack gap="md">
			<form onSubmit={submit}>
				<Group align="end" gap="xs">
					<Autocomplete
						label="作用域键"
						data={scopes.map((scope) => scope.key)}
						value={key}
						onChange={setKey}
						required
					/>
					<TextInput
						label="资源值"
						value={value}
						onChange={({ currentTarget }) => setValue(currentTarget.value)}
						required
					/>
					<Button type="submit">查看范围</Button>
				</Group>
			</form>
			{error && (
				<Alert color="red" role="alert">
					{error}
				</Alert>
			)}
			{resource && (
				<ResourceEntries
					resource={resource}
					refresh={refresh}
					writable={writable}
					onRefresh={onRefresh}
					open={open}
				/>
			)}
			{writable && <PruneExpired refresh={refresh} onRefresh={onRefresh} />}
		</Stack>
	)
}

function ResourceEntries({
	resource,
	refresh,
	writable,
	onRefresh,
	open,
}: {
	resource: PermissionScopeResource
	refresh: number
	writable: boolean
	onRefresh(): void
	open: OpenEditor
}) {
	const { api, host } = managerScope.useWorkbench()
	const edit = usePolicyEdit(onRefresh)
	const page = usePageCursor(`${JSON.stringify(resource)}:${refresh}`)
	const entries = byScopeQuery.useQuery({
		...resource,
		refresh,
		...(page.cursor ? { cursor: page.cursor } : {}),
	})
	const data = entries.data
	const [error, setError] = useState<string>()

	async function clear(expectedRevision: number) {
		if (
			await host.confirm({
				title: `清理 ${resource.key} = ${resource.value}？`,
				message: '删除这个精确范围下的所有授权和成员绑定。复合范围和多候选范围需逐条管理。',
				confirmLabel: '清理此范围',
				tone: 'danger',
			})
		)
			await edit.run(() => api.clearScopePolicyDto({ ...resource, expectedRevision }))
	}

	return (
		<Stack gap="xs">
			<Group justify="space-between">
				<Text fw={600}>
					{resource.key} = {resource.value}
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
					{data.items.length === 0 && (
						<Text c="dimmed" size="sm">
							此精确范围暂无记录。
						</Text>
					)}
					<Table.ScrollContainer minWidth={470}>
						<Table>
							<Table.Thead>
								<Table.Tr>
									<Table.Th>记录</Table.Th>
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
												<Button
													size="compact-xs"
													variant="subtle"
													onClick={() =>
														open({
															kind: 'grant',
															owner: entry.grant.owner,
															current: entry.grant,
															revision: data.policyRevision,
														})
													}
												>
													授权 #{entry.grant.grantId}
												</Button>
											</Table.Td>
											<Table.Td>{ownerText(entry.grant.owner)}</Table.Td>
											<Table.Td>
												<GrantAddress rule={entry.grant} />
											</Table.Td>
											<Table.Td>{expiryText(entry.grant.expiresAt)}</Table.Td>
										</Table.Tr>
									) : (
										<Table.Tr key={`membership:${entry.membership.membershipId}`}>
											<Table.Td>
												<Button
													size="compact-xs"
													variant="subtle"
													onClick={() =>
														open({
															kind: 'membership',
															current: entry.membership,
															revision: data.policyRevision,
														})
													}
												>
													绑定 #{entry.membership.membershipId}
												</Button>
											</Table.Td>
											<Table.Td>{entry.membership.subjectKey}</Table.Td>
											<Table.Td>角色 #{entry.membership.roleId}</Table.Td>
											<Table.Td>{expiryText(entry.membership.expiresAt)}</Table.Td>
										</Table.Tr>
									),
								)}
							</Table.Tbody>
						</Table>
					</Table.ScrollContainer>
					<PageNavigation page={page} next={data.nextCursor} busy={entries.isFetching} />
				</>
			)}
		</Stack>
	)
}

function PruneExpired({ refresh, onRefresh }: { refresh: number; onRefresh(): void }) {
	const { api, host } = managerScope.useWorkbench()
	const policy = rolesQuery.useQuery({ refresh })
	const edit = usePolicyEdit(onRefresh)
	const [error, setError] = useState<string>()

	async function prune(expectedRevision: number) {
		if (
			await host.confirm({
				title: '清理整个策略域的过期记录？',
				message: '已过期的授权和成员绑定将从历史列表删除。',
				confirmLabel: '清理过期记录',
				tone: 'danger',
			})
		)
			await edit.run(() => api.pruneExpiredDto({ expectedRevision }))
	}

	return (
		<Stack gap="xs">
			<Button
				w="fit-content"
				variant="subtle"
				color="red"
				disabled={!policy.data}
				loading={edit.pending}
				onClick={() =>
					policy.data &&
					void prune(policy.data.policyRevision).catch((caught: unknown) =>
						setError(errorMessage(caught)),
					)
				}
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
