import { Alert, Badge, Button, Group, Stack, Table, Text, TextInput } from '@mantine/core'
import { useState, type FormEvent } from 'react'
import type { PermissionScope, SerializedScopeSelector } from '../contracts.ts'
import { GrantList, MembershipList, type OpenEditor } from './edit-policy.tsx'
import { managerScope, subjectAccessQuery, subjectRolesQuery } from './manager.scope.ts'
import { ScopeInput, validateScopeInput } from './scope-input.tsx'
import {
	EditStatus,
	errorMessage,
	expiryText,
	PageNavigation,
	PageStatus,
	usePageCursor,
	usePolicyEdit,
} from './support.tsx'

export function SubjectsPanel({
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
	const [subjectKey, setSubject] = useState('')
	const [context, setContext] = useState<SerializedScopeSelector>([])
	const [request, setRequest] = useState<{ subjectKey: string; context: SerializedScopeSelector }>()
	const [error, setError] = useState<string>()

	function submit(event: FormEvent) {
		event.preventDefault()
		setError(undefined)
		try {
			validateScopeInput(context, scopes)
			setRequest({ subjectKey, context })
		} catch (caught) {
			setError(errorMessage(caught))
		}
	}

	return (
		<Stack gap="md">
			<form onSubmit={submit}>
				<Stack gap="xs">
					<TextInput
						label="主体键"
						value={subjectKey}
						onChange={({ currentTarget }) => setSubject(currentTarget.value)}
						required
					/>
					<ScopeInput scopes={scopes} value={context} onChange={setContext} />
					<Button w="fit-content" type="submit">
						查看主体
					</Button>
				</Stack>
			</form>
			{error && (
				<Alert role="alert" color="red">
					{error}
				</Alert>
			)}
			{request && (
				<SubjectDetails
					request={request}
					writable={writable}
					refresh={refresh}
					onRefresh={onRefresh}
					open={open}
				/>
			)}
		</Stack>
	)
}

function SubjectDetails({
	request,
	refresh,
	writable,
	onRefresh,
	open,
}: {
	request: { readonly subjectKey: string; readonly context: SerializedScopeSelector }
	refresh: number
	writable: boolean
	onRefresh(): void
	open: OpenEditor
}) {
	const { api, host } = managerScope.useWorkbench()
	const { subjectKey } = request
	const access = subjectAccessQuery.useQuery({ ...request, refresh })
	const page = usePageCursor(`${subjectKey}:${refresh}`)
	const members = subjectRolesQuery.useQuery({
		subjectKey,
		refresh,
		...(page.cursor ? { cursor: page.cursor } : {}),
	})
	const edit = usePolicyEdit(onRefresh)
	const [error, setError] = useState<string>()

	async function clear() {
		const data = members.data
		if (!data) return
		if (
			await host.confirm({
				title: `清理主体 ${subjectKey}？`,
				message: '删除此主体所有范围内的直接授权和显式角色绑定。',
				confirmLabel: '清理主体',
				tone: 'danger',
			})
		)
			await edit.run(() =>
				api.clearSubjectPolicyDto({ subjectKey, expectedRevision: data.policyRevision }),
			)
	}

	return (
		<Stack gap="md">
			<PageStatus query={access} />
			{access.data && (
				<>
					<Group justify="space-between">
						<Text fw={600}>{subjectKey} 的有效角色</Text>
						<Badge variant="light">最高等级 {access.data.maxRank ?? '无'}</Badge>
					</Group>
					<Table>
						<Table.Thead>
							<Table.Tr>
								<Table.Th>角色</Table.Th>
								<Table.Th>等级</Table.Th>
								<Table.Th>到期</Table.Th>
							</Table.Tr>
						</Table.Thead>
						<Table.Tbody>
							{access.data.roles.map((role) => (
								<Table.Tr key={role.roleId}>
									<Table.Td>
										#{role.roleId}
										{role.isBase ? ' · 常驻基础组' : ''}
									</Table.Td>
									<Table.Td>{role.rank ?? '无'}</Table.Td>
									<Table.Td>{expiryText(role.expiresAt)}</Table.Td>
								</Table.Tr>
							))}
						</Table.Tbody>
					</Table>
				</>
			)}
			<Group justify="space-between">
				<Text fw={600}>显式角色绑定</Text>
				{writable && members.data && (
					<Button
						size="xs"
						onClick={() =>
							open({ kind: 'membership', subjectKey, revision: members.data!.policyRevision })
						}
					>
						绑定角色
					</Button>
				)}
			</Group>
			<PageStatus query={members} page={page} />
			{members.data && (
				<>
					<MembershipList
						members={members.data.items}
						open={(current) =>
							open({ kind: 'membership', current, revision: members.data!.policyRevision })
						}
					/>
					<PageNavigation page={page} next={members.data.nextCursor} busy={members.isFetching} />
				</>
			)}
			<GrantList
				owner={{ kind: 'subject', subjectKey }}
				refresh={refresh}
				writable={writable}
				open={open}
				canMute
			/>
			{writable && members.data && (
				<Button
					variant="subtle"
					color="red"
					w="fit-content"
					loading={edit.pending}
					onClick={() => void clear().catch((caught: unknown) => setError(errorMessage(caught)))}
				>
					清理主体策略
				</Button>
			)}
			{error && (
				<Alert color="red" role="alert">
					{error}
				</Alert>
			)}
			<EditStatus edit={edit} />
		</Stack>
	)
}
