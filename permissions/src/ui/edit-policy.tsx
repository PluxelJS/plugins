import {
	Alert,
	Button,
	Checkbox,
	Group,
	NumberInput,
	Select,
	Stack,
	Table,
	Text,
	TextInput,
} from '@mantine/core'
import { parsePluginDefinitionReference, type PluginDefinitionAddress } from '@pluxel/core'
import { useEffect, useState, type FormEvent } from 'react'
import type {
	PermissionEffect,
	PermissionGrant,
	PermissionMembership,
	PermissionOwner,
	PermissionScope,
	SerializedScopeSelector,
} from '../contracts.ts'
import type { PolicyChangeDto } from '../workbench.ts'
import { grantsQuery, managerScope } from './manager.scope.ts'
import { ScopeInput } from './scope-input.tsx'
import {
	definitionLabel,
	EditStatus,
	errorMessage,
	expiryText,
	GrantAddress,
	ownerText,
	PageNavigation,
	PageStatus,
	scopeText,
	usePageCursor,
	usePolicyEdit,
} from './support.tsx'

export interface GrantDraft {
	readonly kind: 'grant'
	readonly owner: PermissionOwner
	readonly revision: number
	readonly current?: PermissionGrant
	readonly initial?: {
		readonly definition?: PluginDefinitionAddress
		readonly pattern?: string
		readonly mute?: boolean
	}
}

export interface MembershipDraft {
	readonly kind: 'membership'
	readonly revision: number
	readonly subjectKey?: string
	readonly roleId?: number
	readonly current?: PermissionMembership
}

export type PolicyDraft = GrantDraft | MembershipDraft
export type OpenEditor = (draft: PolicyDraft) => void

export function GrantList({
	owner,
	refresh,
	writable,
	open,
	canMute = false,
}: {
	owner: PermissionOwner
	refresh: number
	writable: boolean
	open: OpenEditor
	canMute?: boolean
}) {
	const page = usePageCursor(`${JSON.stringify(owner)}:${refresh}`)
	const grants = grantsQuery.useQuery({
		owner,
		refresh,
		...(page.cursor ? { cursor: page.cursor } : {}),
	})
	const snapshot = grants.data
	return (
		<Stack gap="xs">
			<Group justify="space-between">
				<Text fw={600}>授权</Text>
				{writable && snapshot && (
					<Group gap="xs">
						<Button
							size="xs"
							onClick={() => open({ kind: 'grant', owner, revision: snapshot.policyRevision })}
						>
							新增授权
						</Button>
						{canMute && (
							<Button
								size="xs"
								variant="light"
								onClick={() =>
									open({
										kind: 'grant',
										owner,
										revision: snapshot.policyRevision,
										initial: { mute: true },
									})
								}
							>
								临时禁言
							</Button>
						)}
					</Group>
				)}
			</Group>
			<PageStatus query={grants} page={page} />
			{snapshot && (
				<>
					{snapshot.items.length === 0 ? (
						<Text c="dimmed" size="sm">
							此归属暂无授权。
						</Text>
					) : (
						<Table.ScrollContainer minWidth={500}>
							<Table>
								<Table.Thead>
									<Table.Tr>
										<Table.Th>动作模式</Table.Th>
										<Table.Th>效果</Table.Th>
										<Table.Th>范围</Table.Th>
										<Table.Th>到期</Table.Th>
										<Table.Th />
									</Table.Tr>
								</Table.Thead>
								<Table.Tbody>
									{snapshot.items.map((grant) => (
										<Table.Tr key={grant.grantId}>
											<Table.Td>
												<GrantAddress rule={grant} />
											</Table.Td>
											<Table.Td>{grant.effect === 'allow' ? '允许' : '拒绝'}</Table.Td>
											<Table.Td>{scopeText(grant.selector)}</Table.Td>
											<Table.Td>{expiryText(grant.expiresAt)}</Table.Td>
											<Table.Td>
												<Button
													size="compact-xs"
													variant="subtle"
													onClick={() =>
														open({
															kind: 'grant',
															owner,
															current: grant,
															revision: snapshot.policyRevision,
														})
													}
												>
													授权 #{grant.grantId}
												</Button>
											</Table.Td>
										</Table.Tr>
									))}
								</Table.Tbody>
							</Table>
						</Table.ScrollContainer>
					)}
					<PageNavigation page={page} next={snapshot.nextCursor} busy={grants.isFetching} />
				</>
			)}
		</Stack>
	)
}

export function MembershipList({
	members,
	open,
}: {
	members: readonly PermissionMembership[]
	open(member: PermissionMembership): void
}) {
	const [now, setNow] = useState(Date.now)
	const hasTemporary = members.some(({ expiresAt }) => expiresAt !== null)
	useEffect(() => {
		if (!hasTemporary) return
		const interval = setInterval(() => setNow(Date.now()), 1000)
		return () => clearInterval(interval)
	}, [hasTemporary])
	if (members.length === 0)
		return (
			<Text c="dimmed" size="sm">
				暂无显式绑定。
			</Text>
		)
	return (
		<Table.ScrollContainer minWidth={480}>
			<Table>
				<Table.Thead>
					<Table.Tr>
						<Table.Th>主体</Table.Th>
						<Table.Th>角色</Table.Th>
						<Table.Th>范围</Table.Th>
						<Table.Th>有效期</Table.Th>
						<Table.Th />
					</Table.Tr>
				</Table.Thead>
				<Table.Tbody>
					{members.map((member) => (
						<Table.Tr key={member.membershipId}>
							<Table.Td>{member.subjectKey}</Table.Td>
							<Table.Td>#{member.roleId}</Table.Td>
							<Table.Td>{scopeText(member.selector)}</Table.Td>
							<Table.Td title={expiryText(member.expiresAt)}>
								{remaining(member.expiresAt, now)}
							</Table.Td>
							<Table.Td>
								<Button size="compact-xs" variant="subtle" onClick={() => open(member)}>
									绑定 #{member.membershipId}
								</Button>
							</Table.Td>
						</Table.Tr>
					))}
				</Table.Tbody>
			</Table>
		</Table.ScrollContainer>
	)
}

function remaining(expiresAt: number | null, now: number) {
	if (expiresAt === null) return '永久'
	const seconds = Math.max(0, Math.ceil((expiresAt - now) / 1000))
	if (!seconds) return '已到期'
	if (seconds >= 3600)
		return `${Math.floor(seconds / 3600)} 小时 ${Math.floor((seconds % 3600) / 60)} 分`
	return `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`
}

function expiration(
	permanent: boolean,
	minutes: number | string,
	current?: number | null,
): number | null {
	if (permanent) return null
	const now = Date.now()
	if (minutes === '' && current !== undefined && current !== null && current > now) return current
	if (typeof minutes !== 'number' || !Number.isSafeInteger(minutes) || minutes <= 0)
		throw new TypeError('请输入大于零的整数分钟数。')
	const timestamp = now + minutes * 60_000
	if (!Number.isSafeInteger(timestamp)) throw new TypeError('有效期超出可保存范围。')
	return timestamp
}

export function PolicyEditor({
	draft,
	scopes,
	writable,
	onRefresh,
	close,
}: {
	draft: PolicyDraft
	scopes: readonly PermissionScope[]
	writable: boolean
	onRefresh(): void
	close(): void
}) {
	const { api, host } = managerScope.useWorkbench()
	const existing = draft.current
	const grant = draft.kind === 'grant' ? draft.current : undefined
	const membership = draft.kind === 'membership' ? draft.current : undefined
	const initial = draft.kind === 'grant' ? draft.initial : undefined
	const [selector, setSelector] = useState<SerializedScopeSelector>(existing?.selector ?? [])
	const [definition, setDefinition] = useState(
		grant
			? definitionLabel(grant.definition)
			: initial?.definition
				? definitionLabel(initial.definition)
				: '',
	)
	const [pattern, setPattern] = useState(grant?.pattern ?? initial?.pattern ?? '')
	const [allowInactive, setAllowInactive] = useState(false)
	const [effect, setEffect] = useState<PermissionEffect>(
		grant?.effect ?? (initial?.mute ? 'deny' : 'allow'),
	)
	const [subjectKey, setSubject] = useState(
		draft.kind === 'membership' ? (membership?.subjectKey ?? draft.subjectKey ?? '') : '',
	)
	const [roleId, setRole] = useState<number | string>(
		draft.kind === 'membership' ? (membership?.roleId ?? draft.roleId ?? '') : '',
	)
	const [permanent, setPermanent] = useState(
		(existing?.expiresAt ?? null) === null && !initial?.mute,
	)
	const [minutes, setMinutes] = useState<number | string>(initial?.mute ? 15 : '')
	const [error, setError] = useState<string>()
	const edit = usePolicyEdit(onRefresh)

	async function write(change: PolicyChangeDto) {
		const result = await edit.run(() =>
			api.applyChangesDto({ expectedRevision: draft.revision, changes: [change] }),
		)
		if (result) close()
	}

	async function submit(event: FormEvent) {
		event.preventDefault()
		setError(undefined)
		try {
			const expiresAt = expiration(permanent, minutes, existing?.expiresAt)
			if (draft.kind === 'grant') {
				await write({
					kind: 'set-grant',
					owner: draft.owner,
					definition: parsePluginDefinitionReference(definition),
					pattern,
					...(allowInactive && { allowInactive: true }),
					effect,
					selector,
					expiresAt,
				})
			} else {
				if (typeof roleId !== 'number' || !Number.isSafeInteger(roleId) || roleId <= 1)
					throw new TypeError('请输入一个可显式绑定的角色 ID。')
				await write({ kind: 'assign-role', subjectKey, roleId, selector, expiresAt })
			}
		} catch (caught) {
			setError(errorMessage(caught))
		}
	}

	async function revoke() {
		const change: PolicyChangeDto | undefined = grant
			? { kind: 'revoke-grant', grantId: grant.grantId }
			: membership
				? { kind: 'revoke-membership', membershipId: membership.membershipId }
				: undefined
		if (!change) return
		if (
			await host.confirm({
				title: grant ? `撤销授权 #${grant.grantId}？` : `撤销绑定 #${membership?.membershipId}？`,
				message: '保存后立即按剩余策略裁决。',
				confirmLabel: '撤销',
				tone: 'danger',
			})
		)
			await write(change)
	}

	return (
		<form onSubmit={(event) => void submit(event)}>
			<Stack gap="sm">
				{draft.kind === 'grant' ? (
					<>
						<Text size="sm">归属 {ownerText(draft.owner)}</Text>
						<TextInput
							label="声明插件"
							value={definition}
							readOnly={!!grant || !writable}
							onChange={({ currentTarget }) => setDefinition(currentTarget.value)}
							required
						/>
						<TextInput
							label="动作模式"
							value={pattern}
							readOnly={!!grant || !writable}
							onChange={({ currentTarget }) => setPattern(currentTarget.value)}
							required
						/>
						{writable && (
							<Checkbox
								label="允许预置尚未上线的动作"
								checked={allowInactive}
								onChange={({ currentTarget }) => setAllowInactive(currentTarget.checked)}
							/>
						)}
						<Select
							label="效果"
							data={[
								{ label: '允许', value: 'allow' },
								{ label: '拒绝', value: 'deny' },
							]}
							value={effect}
							readOnly={!writable}
							allowDeselect={false}
							onChange={(value) => setEffect(value === 'deny' ? 'deny' : 'allow')}
						/>
					</>
				) : (
					<>
						<TextInput
							label="主体键"
							value={subjectKey}
							readOnly={!!(membership || draft.subjectKey) || !writable}
							onChange={({ currentTarget }) => setSubject(currentTarget.value)}
							required
						/>
						<NumberInput
							label="角色 ID"
							min={2}
							allowDecimal={false}
							value={roleId}
							readOnly={!!(membership || draft.roleId) || !writable}
							onChange={setRole}
							required
						/>
					</>
				)}
				{existing ? (
					<Text size="sm">范围 {scopeText(existing.selector)}</Text>
				) : (
					<ScopeInput value={selector} onChange={setSelector} scopes={scopes} multiple />
				)}
				{existing && <Text size="sm">当前有效期 {expiryText(existing.expiresAt)}</Text>}
				{writable && (
					<>
						<Checkbox
							label="永久"
							checked={permanent}
							onChange={({ currentTarget }) => setPermanent(currentTarget.checked)}
						/>
						{!permanent && (
							<NumberInput
								label="从现在起的有效分钟数"
								placeholder={existing?.expiresAt ? '留空沿用尚未到期的时间' : undefined}
								min={1}
								allowDecimal={false}
								value={minutes}
								onChange={setMinutes}
							/>
						)}
					</>
				)}
				{error && (
					<Alert role="alert" color="red">
						{error}
					</Alert>
				)}
				<EditStatus edit={edit} />
				<Group justify="space-between">
					{writable && existing && (
						<Button
							color="red"
							variant="subtle"
							disabled={edit.pending}
							onClick={() =>
								void revoke().catch((caught: unknown) => setError(errorMessage(caught)))
							}
						>
							撤销
						</Button>
					)}
					<Group ml="auto">
						<Button variant="default" disabled={edit.pending} onClick={close}>
							关闭
						</Button>
						{writable && (
							<Button type="submit" loading={edit.pending}>
								保存
							</Button>
						)}
					</Group>
				</Group>
			</Stack>
		</form>
	)
}
