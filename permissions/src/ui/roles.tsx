import {
	Alert,
	Badge,
	Button,
	Checkbox,
	Group,
	NumberInput,
	Stack,
	Table,
	Text,
	TextInput,
} from '@mantine/core'
import { useState, type FormEvent } from 'react'
import type { PermissionRole } from '../contracts.ts'
import { GrantList, MembershipList, type OpenEditor } from './edit-policy.tsx'
import { managerScope, roleMembersQuery, rolesQuery } from './manager.scope.ts'
import {
	EditStatus,
	errorMessage,
	PageNavigation,
	PageStatus,
	usePageCursor,
	usePolicyEdit,
} from './support.tsx'

export function RolesPanel({
	refresh,
	writable,
	onRefresh,
	open,
}: {
	refresh: number
	writable: boolean
	onRefresh(): void
	open: OpenEditor
}) {
	const page = usePageCursor(refresh)
	const roles = rolesQuery.useQuery({ refresh, ...(page.cursor ? { cursor: page.cursor } : {}) })
	const [selection, setSelection] = useState<number>()
	const [creating, setCreating] = useState(false)
	const current = roles.data?.items.find(({ roleId }) => roleId === selection)

	return (
		<Stack gap="md">
			<PageStatus query={roles} page={page} />
			{roles.data && (
				<>
					{writable && (
						<Button
							size="xs"
							w="fit-content"
							onClick={() => {
								setCreating(!creating)
								setSelection(undefined)
							}}
						>
							{creating ? '取消创建' : '创建角色'}
						</Button>
					)}
					{creating && writable && (
						<RoleForm
							expectedRevision={roles.data.policyRevision}
							onRefresh={onRefresh}
							onSaved={() => setCreating(false)}
						/>
					)}
					<Table>
						<Table.Thead>
							<Table.Tr>
								<Table.Th>角色</Table.Th>
								<Table.Th>等级</Table.Th>
								<Table.Th />
							</Table.Tr>
						</Table.Thead>
						<Table.Tbody>
							{roles.data.items.map((role) => (
								<Table.Tr key={role.roleId}>
									<Table.Td>
										<Group gap="xs">
											<Text size="sm">
												{role.name} #{role.roleId}
											</Text>
											{role.isBase && <Badge variant="light">常驻基础组</Badge>}
										</Group>
									</Table.Td>
									<Table.Td>{role.rank ?? '非等级角色'}</Table.Td>
									<Table.Td>
										<Button
											size="compact-xs"
											variant="subtle"
											onClick={() => {
												setSelection(role.roleId)
												setCreating(false)
											}}
										>
											查看
										</Button>
									</Table.Td>
								</Table.Tr>
							))}
						</Table.Tbody>
					</Table>
					<PageNavigation page={page} next={roles.data.nextCursor} busy={roles.isFetching} />
					{current && (
						<Stack key={current.roleId} gap="lg">
							{writable && (
								<RoleForm
									key={`${current.name}:${current.rank}`}
									role={current}
									expectedRevision={roles.data.policyRevision}
									onRefresh={onRefresh}
									onSaved={() => {}}
								/>
							)}
							<GrantList
								owner={{ kind: 'role', roleId: current.roleId }}
								refresh={refresh}
								writable={writable}
								open={open}
							/>
							{!current.isBase && (
								<RoleMembers
									roleId={current.roleId}
									refresh={refresh}
									writable={writable}
									open={open}
								/>
							)}
						</Stack>
					)}
				</>
			)}
		</Stack>
	)
}

function RoleForm({
	role,
	expectedRevision,
	onRefresh,
	onSaved,
}: {
	role?: PermissionRole
	expectedRevision: number
	onRefresh(): void
	onSaved(): void
}) {
	const { api, host } = managerScope.useWorkbench()
	const [name, setName] = useState(role?.name ?? '')
	const [unranked, setUnranked] = useState((role?.rank ?? null) === null)
	const [rank, setRank] = useState<number | string>(role?.rank ?? 0)
	const [localError, setError] = useState<string>()
	const edit = usePolicyEdit(onRefresh)

	async function submit(event: FormEvent) {
		event.preventDefault()
		setError(undefined)
		if (!unranked && (typeof rank !== 'number' || !Number.isSafeInteger(rank) || rank < 0)) {
			setError('请输入非负安全整数等级。')
			return
		}
		const input = { name, expectedRevision, rank: unranked ? null : Number(rank) }
		const receipt = role
			? await edit.run(() => api.updateRoleDto({ ...input, roleId: role.roleId }))
			: await edit.run(() => api.createRoleDto(input))
		if (receipt) onSaved()
	}

	async function remove() {
		if (!role || role.isBase) return
		if (
			await host.confirm({
				title: `删除角色 ${role.name}？`,
				message: '此角色的所有授权和成员绑定都会删除。',
				confirmLabel: '删除角色',
				tone: 'danger',
			})
		)
			await edit.run(() => api.deleteRoleDto({ roleId: role.roleId, expectedRevision }))
	}

	return (
		<form onSubmit={(event) => void submit(event)}>
			<Stack gap="xs">
				<TextInput
					label="角色名称"
					value={name}
					onChange={({ currentTarget }) => setName(currentTarget.value)}
					required
				/>
				{!role?.isBase && (
					<>
						<Checkbox
							label="非等级角色"
							checked={unranked}
							onChange={({ currentTarget }) => setUnranked(currentTarget.checked)}
						/>
						{!unranked && (
							<NumberInput
								label="等级"
								value={rank}
								onChange={setRank}
								min={0}
								max={Number.MAX_SAFE_INTEGER}
								allowDecimal={false}
								required
							/>
						)}
					</>
				)}
				{localError && (
					<Alert color="red" role="alert">
						{localError}
					</Alert>
				)}
				<EditStatus edit={edit} />
				<Group>
					<Button type="submit" loading={edit.pending}>
						{role ? '保存角色' : '创建'}
					</Button>
					{role && !role.isBase && (
						<Button
							color="red"
							variant="subtle"
							disabled={edit.pending}
							onClick={() => void remove().catch((error: unknown) => setError(errorMessage(error)))}
						>
							删除角色
						</Button>
					)}
				</Group>
			</Stack>
		</form>
	)
}

function RoleMembers({
	roleId,
	refresh,
	writable,
	open,
}: {
	roleId: number
	refresh: number
	writable: boolean
	open: OpenEditor
}) {
	const page = usePageCursor(`${roleId}:${refresh}`)
	const members = roleMembersQuery.useQuery({
		roleId,
		refresh,
		...(page.cursor ? { cursor: page.cursor } : {}),
	})
	const data = members.data
	return (
		<Stack gap="xs">
			<Group justify="space-between">
				<Text fw={600}>成员绑定</Text>
				{writable && data && (
					<Button
						size="xs"
						onClick={() => open({ kind: 'membership', roleId, revision: data.policyRevision })}
					>
						新增成员
					</Button>
				)}
			</Group>
			<PageStatus query={members} page={page} />
			{data && (
				<>
					<MembershipList
						members={data.items}
						open={(current) => open({ kind: 'membership', current, revision: data.policyRevision })}
					/>
					<PageNavigation page={page} next={data.nextCursor} busy={members.isFetching} />
				</>
			)}
		</Stack>
	)
}
