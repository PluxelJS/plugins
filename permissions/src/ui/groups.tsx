import {
	Button,
	Group,
	NumberInput,
	Paper,
	Stack,
	Table,
	Text,
	TextInput,
	Title,
} from '@mantine/core'
import { useState, type FormEvent } from 'react'
import type { PermissionGroup, PermissionRuleOwner } from '../contracts.ts'
import {
	addGroupMemberMutation,
	createGroupMutation,
	deleteGroupMutation,
	groupMembersQuery,
	groupsQuery,
	managerScope,
	removeGroupMemberMutation,
	updateGroupMutation,
} from './manager.scope.ts'
import {
	EditStatus,
	errorMessage,
	PageNavigation,
	PageStatus,
	scopeText,
	usePageCursor,
	usePolicyEdit,
} from './support.tsx'

export interface PolicyPanelProps {
	readonly writable: boolean
	readonly refresh: number
	onRevision(revision?: number): void
	openRules(owner: PermissionRuleOwner, scopeKey?: string | null): void
}

function GroupMembers({
	group,
	refresh,
	writable,
	onRevision,
	openSubject,
}: Pick<PolicyPanelProps, 'refresh' | 'writable' | 'onRevision'> & {
	group: PermissionGroup
	openSubject(subjectKey: string, scopeKey?: string): void
}) {
	const page = usePageCursor(refresh)
	const members = groupMembersQuery.useQuery({
		groupId: group.groupId,
		cursor: page.cursor,
		refresh,
	})
	const data = members.status === 'success' ? members.data : undefined
	const add = addGroupMemberMutation.useMutation()
	const remove = removeGroupMemberMutation.useMutation()
	const edit = usePolicyEdit(onRevision)
	const [subjectKey, setSubjectKey] = useState('')
	const [scopeKey, setScopeKey] = useState('')
	const mayEdit = writable && !group.isDefault && !!data && !members.isFetching && !edit.pending

	async function addMember(event: FormEvent) {
		event.preventDefault()
		if (!mayEdit || !data || !subjectKey) return
		const saved = await edit.run(() =>
			add.mutateAsync({
				groupId: group.groupId,
				subjectKey,
				...(scopeKey && { scopeKey }),
				expectedRevision: data.policyRevision,
			}),
		)
		if (saved) setSubjectKey('')
	}

	return (
		<Stack gap="xs">
			<Title order={5}>成员绑定</Title>
			{group.isDefault && (
				<Text size="sm" c="dimmed">
					没有适用组时，主体自动使用默认组。
				</Text>
			)}
			{writable && !group.isDefault && (
				<form onSubmit={(event) => void addMember(event)}>
					<Group gap="xs" align="end">
						<TextInput
							size="xs"
							label="主体键"
							value={subjectKey}
							onChange={(event) => setSubjectKey(event.currentTarget.value)}
							required
						/>
						<TextInput
							size="xs"
							label="绑定范围键"
							placeholder="留空绑定全局"
							value={scopeKey}
							onChange={(event) => setScopeKey(event.currentTarget.value)}
						/>
						<Button type="submit" size="xs" disabled={!mayEdit}>
							添加成员
						</Button>
					</Group>
				</form>
			)}
			<PageStatus query={members} page={page} />
			{data && (
				<>
					{data.items.length === 0 ? (
						<Text size="sm" c="dimmed">
							没有显式成员绑定。
						</Text>
					) : (
						<Table.ScrollContainer minWidth={350}>
							<Table verticalSpacing="xs">
								<Table.Thead>
									<Table.Tr>
										<Table.Th>主体</Table.Th>
										<Table.Th>绑定范围</Table.Th>
										{writable && <Table.Th>编辑</Table.Th>}
									</Table.Tr>
								</Table.Thead>
								<Table.Tbody>
									{data.items.map((binding) => (
										<Table.Tr key={JSON.stringify([binding.subjectKey, binding.scopeKey ?? null])}>
											<Table.Td>
												<Button
													variant="subtle"
													size="compact-xs"
													onClick={() => openSubject(binding.subjectKey, binding.scopeKey)}
												>
													{binding.subjectKey}
												</Button>
											</Table.Td>
											<Table.Td>{scopeText(binding.scopeKey)}</Table.Td>
											{writable && (
												<Table.Td>
													<Button
														size="compact-xs"
														variant="subtle"
														color="red"
														disabled={!mayEdit}
														onClick={() =>
															void edit.run(() =>
																remove.mutateAsync({
																	...binding,
																	expectedRevision: data.policyRevision,
																}),
															)
														}
													>
														移除绑定
													</Button>
												</Table.Td>
											)}
										</Table.Tr>
									))}
								</Table.Tbody>
							</Table>
						</Table.ScrollContainer>
					)}
					<PageNavigation
						page={page}
						next={data.nextCursor}
						busy={members.isFetching || edit.pending}
					/>
				</>
			)}
			<EditStatus edit={edit} />
		</Stack>
	)
}

function GroupSettings({
	group,
	revision,
	writable,
	onRevision,
	onUpdate,
	onDelete,
}: Pick<PolicyPanelProps, 'writable' | 'onRevision'> & {
	group: PermissionGroup
	revision: number | undefined
	onUpdate(group: PermissionGroup, revision: number): void
	onDelete(): void
}) {
	const { host } = managerScope.useWorkbench()
	const update = updateGroupMutation.useMutation()
	const remove = deleteGroupMutation.useMutation()
	const [draft, setDraft] = useState<{
		name?: string
		rank?: number | string
		parentId?: number | string
		revision?: number
		needsReadback?: boolean
	}>({})
	const [confirmError, setConfirmError] = useState<string>()
	const edit = usePolicyEdit(onRevision, () =>
		setDraft((value) => ({ ...value, needsReadback: true })),
	)
	const name = draft.name ?? group.name
	const rank = draft.rank ?? group.rank
	const parentId = draft.parentId ?? group.parentGroupId ?? ''
	function change(patch: typeof draft) {
		setDraft((value) => ({ ...value, ...patch, revision: value.revision ?? revision }))
	}
	const current = writable && revision !== undefined && !edit.pending
	const unchanged =
		name === group.name &&
		rank === group.rank &&
		(parentId === '' ? null : parentId) === group.parentGroupId
	const stale = (draft.revision !== undefined && draft.revision !== revision) || draft.needsReadback
	const canSave =
		current &&
		!unchanged &&
		!stale &&
		Number.isSafeInteger(rank) &&
		(parentId === '' ||
			(typeof parentId === 'number' && Number.isSafeInteger(parentId) && parentId > 0))

	async function submit(event: FormEvent) {
		event.preventDefault()
		if (
			!canSave ||
			revision === undefined ||
			typeof rank !== 'number' ||
			(typeof parentId === 'string' && parentId !== '') ||
			!name
		)
			return
		const values = {
			name,
			rank,
			parentGroupId: parentId === '' ? null : parentId,
		}
		const saved = await edit.run(() =>
			update.mutateAsync({
				groupId: group.groupId,
				...(values.name !== group.name && { name: values.name }),
				...(values.rank !== group.rank && { rank: values.rank }),
				...(values.parentGroupId !== group.parentGroupId && {
					parentGroupId: values.parentGroupId,
				}),
				expectedRevision: revision,
			}),
		)
		if (saved) {
			setDraft({})
			onUpdate({ ...group, ...values }, saved.policyRevision)
		}
	}

	async function deleteGroup() {
		if (!current || group.isDefault || revision === undefined) return
		const destination = group.parentGroupId === null ? '根层级' : `父组 #${group.parentGroupId}`
		const confirmed = await host.confirm({
			title: `删除权限组 ${group.name}？`,
			message: `此组的全部规则和成员绑定将移除，直接子组接到${destination}。`,
			confirmLabel: '删除权限组',
			tone: 'danger',
		})
		if (!confirmed) return
		const saved = await edit.run(() =>
			remove.mutateAsync({ groupId: group.groupId, expectedRevision: revision }),
		)
		if (saved) onDelete()
	}

	if (!writable) return null

	return (
		<form onSubmit={(event) => void submit(event)}>
			<Stack gap="xs">
				<Group align="end" gap="xs">
					<TextInput
						size="xs"
						label="组名称"
						value={name}
						onChange={(event) => change({ name: event.currentTarget.value })}
						disabled={edit.pending}
						required
					/>
					<NumberInput
						size="xs"
						label="Rank"
						value={rank}
						onChange={(value) => change({ rank: value })}
						allowDecimal={false}
						disabled={edit.pending}
					/>
					<NumberInput
						size="xs"
						label="父组 ID"
						description="留空解除继承"
						value={parentId}
						onChange={(value) => change({ parentId: value })}
						min={1}
						allowDecimal={false}
						disabled={group.isDefault || edit.pending}
					/>
				</Group>
				<Group gap="xs">
					<Button size="xs" type="submit" disabled={!canSave} loading={edit.pending}>
						保存组设置
					</Button>
					{stale && !unchanged && (
						<Button
							size="xs"
							variant="light"
							disabled={!current}
							onClick={() => setDraft((value) => ({ ...value, revision, needsReadback: false }))}
						>
							采用当前策略版本
						</Button>
					)}
					{!group.isDefault && (
						<Button
							size="xs"
							color="red"
							variant="subtle"
							disabled={!current}
							onClick={() =>
								void deleteGroup().catch((caught: unknown) => setConfirmError(errorMessage(caught)))
							}
						>
							删除组
						</Button>
					)}
				</Group>
				<EditStatus edit={edit} />
				{confirmError && (
					<Text c="red" size="sm" role="alert">
						{confirmError}
					</Text>
				)}
			</Stack>
		</form>
	)
}

export function GroupsPanel({
	writable,
	refresh,
	onRevision,
	openRules,
	openSubject,
}: PolicyPanelProps & { openSubject(subjectKey: string, scopeKey?: string): void }) {
	const page = usePageCursor(refresh)
	const groups = groupsQuery.useQuery({ cursor: page.cursor, refresh })
	const data = groups.status === 'success' ? groups.data : undefined
	const create = createGroupMutation.useMutation()
	const edit = usePolicyEdit(onRevision)
	const [name, setName] = useState('')
	const [selected, setSelected] = useState<{ group: PermissionGroup; revision: number }>()
	const groupOnPage = data?.items.find((candidate) => candidate.groupId === selected?.group.groupId)
	const group = groupOnPage ?? selected?.group
	const groupRevision =
		!groups.isFetching && data && (groupOnPage || selected?.revision === data.policyRevision)
			? data.policyRevision
			: undefined

	async function createGroup(event: FormEvent) {
		event.preventDefault()
		if (!writable || !data || groups.isFetching || !name) return
		const saved = await edit.run(() =>
			create.mutateAsync({ name, expectedRevision: data.policyRevision }),
		)
		if (saved) {
			setSelected({
				group: { groupId: saved.groupId, name, rank: 0, parentGroupId: null, isDefault: false },
				revision: saved.policyRevision,
			})
			setName('')
		}
	}

	return (
		<Stack gap="md">
			<Group justify="flex-end">
				<Button
					size="xs"
					variant="default"
					disabled={groups.isFetching}
					onClick={() => onRevision()}
				>
					刷新组列表
				</Button>
			</Group>
			{writable && (
				<form onSubmit={(event) => void createGroup(event)}>
					<Group gap="xs" align="end">
						<TextInput
							size="xs"
							label="新组名称"
							value={name}
							onChange={(event) => setName(event.currentTarget.value)}
							required
						/>
						<Button
							type="submit"
							size="xs"
							disabled={!data || groups.isFetching}
							loading={edit.pending}
						>
							创建组
						</Button>
					</Group>
				</form>
			)}
			<EditStatus edit={edit} />
			<PageStatus query={groups} page={page} />
			{data && (
				<>
					<Table.ScrollContainer minWidth={415}>
						<Table verticalSpacing="xs">
							<Table.Thead>
								<Table.Tr>
									<Table.Th>组名称</Table.Th>
									<Table.Th>ID</Table.Th>
									<Table.Th>Rank</Table.Th>
									<Table.Th>父组</Table.Th>
								</Table.Tr>
							</Table.Thead>
							<Table.Tbody>
								{data.items.map((item) => (
									<Table.Tr
										key={item.groupId}
										bg={
											group?.groupId === item.groupId
												? 'var(--mantine-primary-color-light)'
												: undefined
										}
									>
										<Table.Td>
											<Button
												variant="subtle"
												size="compact-xs"
												onClick={() => setSelected({ group: item, revision: data.policyRevision })}
											>
												{item.name}
												{item.isDefault ? '（默认组）' : ''}
											</Button>
										</Table.Td>
										<Table.Td>{item.groupId}</Table.Td>
										<Table.Td>{item.rank}</Table.Td>
										<Table.Td>{item.parentGroupId ?? '—'}</Table.Td>
									</Table.Tr>
								))}
							</Table.Tbody>
						</Table>
					</Table.ScrollContainer>
					<PageNavigation
						page={page}
						next={data.nextCursor}
						busy={groups.isFetching || edit.pending}
					/>
				</>
			)}
			{group && (
				<Paper withBorder p="sm" key={group.groupId}>
					<Stack gap="md">
						<Group justify="space-between">
							<Title order={4}>
								{group.name} #{group.groupId}
							</Title>
							<Button
								size="xs"
								variant="light"
								onClick={() => openRules({ kind: 'group', groupId: group.groupId })}
							>
								查看组规则
							</Button>
						</Group>
						{data && groupRevision === undefined && !groups.isFetching && (
							<Text size="sm" c="dimmed">
								在组列表中重新选择此组，即可读取最新设置。
							</Text>
						)}
						<GroupSettings
							group={group}
							revision={groupRevision}
							writable={writable}
							onRevision={onRevision}
							onUpdate={(next, revision) =>
								setSelected((value) =>
									value?.group.groupId === next.groupId ? { group: next, revision } : value,
								)
							}
							onDelete={() =>
								setSelected((value) => (value?.group.groupId === group.groupId ? undefined : value))
							}
						/>
						<GroupMembers
							group={group}
							refresh={refresh}
							writable={writable}
							onRevision={onRevision}
							openSubject={openSubject}
						/>
					</Stack>
				</Paper>
			)}
		</Stack>
	)
}
