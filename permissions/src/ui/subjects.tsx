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
import type { PolicyPanelProps } from './groups.tsx'
import {
	addGroupMemberMutation,
	clearSubjectPolicyMutation,
	managerScope,
	removeGroupMemberMutation,
	replaceSubjectGroupsMutation,
	subjectGroupsQuery,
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

export type SubjectSelection = Readonly<{ subjectKey: string; scopeKey?: string }>

function GroupBindings({
	selection,
	refresh,
	writable,
	onRevision,
	globalFallback = false,
}: Pick<PolicyPanelProps, 'refresh' | 'writable' | 'onRevision'> & {
	selection: SubjectSelection
	globalFallback?: boolean
}) {
	const { host } = managerScope.useWorkbench()
	const page = usePageCursor(refresh)
	const groups = subjectGroupsQuery.useQuery({ ...selection, cursor: page.cursor, refresh })
	const data = groups.status === 'success' ? groups.data : undefined
	const add = addGroupMemberMutation.useMutation()
	const remove = removeGroupMemberMutation.useMutation()
	const replace = replaceSubjectGroupsMutation.useMutation()
	const clear = clearSubjectPolicyMutation.useMutation()
	const edit = usePolicyEdit(onRevision)
	const [groupId, setGroupId] = useState<number | string>('')
	const [replaceOpen, setReplaceOpen] = useState(false)
	const [nextGroups, setNextGroups] = useState('')
	const [replaceError, setReplaceError] = useState<string>()
	const mayEdit = writable && !!data && !groups.isFetching && !edit.pending

	async function addGroup(event: FormEvent) {
		event.preventDefault()
		if (
			!mayEdit ||
			!data ||
			typeof groupId !== 'number' ||
			!Number.isSafeInteger(groupId) ||
			groupId < 1
		)
			return
		const saved = await edit.run(() =>
			add.mutateAsync({ ...selection, groupId, expectedRevision: data.policyRevision }),
		)
		if (saved) setGroupId('')
	}

	async function replaceGroups(event: FormEvent) {
		event.preventDefault()
		if (!mayEdit || !data) return
		const values = nextGroups.trim() ? nextGroups.trim().split(/[\s,，]+/) : []
		const groupIds = values.map(Number)
		if (
			values.some(
				(value, index) =>
					!/^\d+$/.test(value) || !Number.isSafeInteger(groupIds[index]) || groupIds[index] < 1,
			)
		) {
			setReplaceError('请输入用逗号或空格分隔的权限组 ID。')
			return
		}
		setReplaceError(undefined)
		const change =
			groupIds.length > 0
				? `将此范围的全部显式绑定替换为 ${groupIds.join('、')}。`
				: '将清空此范围内的全部显式绑定。'
		const confirmed = await host.confirm({
			title: `替换 ${scopeText(selection.scopeKey)} 的组绑定？`,
			message: change,
			confirmLabel: '替换组绑定',
			tone: groupIds.length === 0 ? 'danger' : 'default',
		})
		if (!confirmed) return
		const saved = await edit.run(() =>
			replace.mutateAsync({ ...selection, groupIds, expectedRevision: data.policyRevision }),
		)
		if (saved) {
			setReplaceOpen(false)
			setNextGroups('')
		}
	}

	async function clearSubject() {
		if (!mayEdit || !data) return
		const confirmed = await host.confirm({
			title: `清除 ${selection.subjectKey} 的全部策略？`,
			message:
				'此主体在各范围的直接规则与组绑定都会删除，之后按默认规则判断。应用中的身份仍然保留。',
			confirmLabel: '清除主体策略',
			tone: 'danger',
		})
		if (!confirmed) return
		await edit.run(() =>
			clear.mutateAsync({
				subjectKey: selection.subjectKey,
				expectedRevision: data.policyRevision,
			}),
		)
	}

	return (
		<Stack gap="xs">
			<Title order={5}>
				{globalFallback ? '同时适用的全局组' : `显式组绑定 · ${scopeText(selection.scopeKey)}`}
			</Title>
			{writable && (
				<form onSubmit={(event) => void addGroup(event)}>
					<Group gap="xs" align="end">
						<NumberInput
							size="xs"
							label="权限组 ID"
							value={groupId}
							onChange={setGroupId}
							allowDecimal={false}
							min={1}
							required
						/>
						<Button type="submit" size="xs" disabled={!mayEdit || typeof groupId !== 'number'}>
							加入组
						</Button>
						<Button
							size="xs"
							variant="light"
							onClick={() => setReplaceOpen((open) => !open)}
							disabled={!mayEdit}
						>
							替换此范围的组
						</Button>
						<Button
							size="xs"
							variant="subtle"
							color="red"
							onClick={() =>
								void clearSubject().catch((error: unknown) => setReplaceError(errorMessage(error)))
							}
							disabled={!mayEdit}
						>
							清除全部策略
						</Button>
					</Group>
				</form>
			)}
			{writable && replaceOpen && (
				<Paper withBorder p="xs">
					<form
						onSubmit={(event) =>
							void replaceGroups(event).catch((error: unknown) =>
								setReplaceError(errorMessage(error)),
							)
						}
					>
						<Group gap="xs" align="end">
							<TextInput
								size="xs"
								flex={1}
								label="替换后的全部组 ID"
								description="用逗号或空格分隔。此操作覆盖全部页面中的绑定。"
								value={nextGroups}
								onChange={(event) => setNextGroups(event.currentTarget.value)}
							/>
							<Button type="submit" size="xs" disabled={!mayEdit}>
								确认替换
							</Button>
						</Group>
					</form>
				</Paper>
			)}
			{replaceError && (
				<Text c="red" size="sm" role="alert">
					{replaceError}
				</Text>
			)}
			<PageStatus query={groups} page={page} />
			{data && (
				<>
					{data.items.length > 0 ? (
						<Table.ScrollContainer minWidth={300}>
							<Table verticalSpacing="xs">
								<Table.Thead>
									<Table.Tr>
										<Table.Th>组 ID</Table.Th>
										<Table.Th>绑定范围</Table.Th>
										{writable && <Table.Th>编辑</Table.Th>}
									</Table.Tr>
								</Table.Thead>
								<Table.Tbody>
									{data.items.map((binding) => (
										<Table.Tr key={binding.groupId}>
											<Table.Td>#{binding.groupId}</Table.Td>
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
					) : (
						<Text size="sm" c="dimmed">
							此范围没有显式组绑定。
						</Text>
					)}
					<PageNavigation
						page={page}
						next={data.nextCursor}
						busy={groups.isFetching || edit.pending}
					/>
				</>
			)}
			<EditStatus edit={edit} />
		</Stack>
	)
}

export function SubjectsPanel({
	writable,
	refresh,
	onRevision,
	openRules,
	selection,
	select,
}: PolicyPanelProps & {
	selection: SubjectSelection | undefined
	select(selection: SubjectSelection): void
}) {
	const [subject, setSubject] = useState(selection?.subjectKey ?? '')
	const [scope, setScope] = useState(selection?.scopeKey ?? '')
	const normalized = JSON.stringify([selection?.subjectKey, selection?.scopeKey])

	function submit(event: FormEvent) {
		event.preventDefault()
		if (!subject) return
		if (selection?.subjectKey === subject && (selection.scopeKey ?? '') === scope) onRevision()
		else select({ subjectKey: subject, ...(scope && { scopeKey: scope }) })
	}

	return (
		<Stack gap="md">
			<form onSubmit={submit}>
				<Group gap="xs" align="end">
					<TextInput
						flex={1}
						miw={160}
						label="外部主体键"
						value={subject}
						onChange={(event) => setSubject(event.currentTarget.value)}
						required
					/>
					<TextInput
						flex={1}
						miw={140}
						label="项目或其他范围键"
						placeholder="留空查看全局"
						value={scope}
						onChange={(event) => setScope(event.currentTarget.value)}
					/>
					<Button type="submit">查看主体</Button>
				</Group>
			</form>
			{selection && (
				<>
					<Group justify="space-between">
						<Title order={4}>{selection.subjectKey}</Title>
						<Button
							variant="light"
							size="xs"
							onClick={() =>
								openRules(
									{ kind: 'subject', subjectKey: selection.subjectKey },
									selection.scopeKey ?? null,
								)
							}
						>
							查看主体规则
						</Button>
					</Group>
					<GroupBindings
						key={normalized}
						selection={selection}
						refresh={refresh}
						writable={writable}
						onRevision={onRevision}
					/>
					{selection.scopeKey !== undefined && (
						<GroupBindings
							key={selection.subjectKey}
							selection={{ subjectKey: selection.subjectKey }}
							refresh={refresh}
							writable={false}
							onRevision={onRevision}
							globalFallback
						/>
					)}
				</>
			)}
		</Stack>
	)
}
