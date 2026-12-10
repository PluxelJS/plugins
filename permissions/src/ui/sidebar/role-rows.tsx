import { m } from '#i18n/messages'
import {
	ActionIcon,
	Badge,
	Box,
	Button,
	Checkbox,
	Group,
	MultiSelect,
	NumberInput,
	Popover,
	Stack,
	Text,
	TextInput,
	UnstyledButton,
} from '@mantine/core'
import { useState, type DragEvent, type FormEvent } from 'react'
import type { PermissionRoleRef } from '../../contracts.ts'
import { usePermissionLocale } from '../manager.scope.ts'
import { roleRefKey, type ProjectedRole } from '../staging.ts'
import { compareNatural, IconArrowDown, IconArrowUp, IconGrip, IconPlus } from '../support.tsx'

export function BaseRolePinnedRow({
	role,
	selected,
	onSelect,
}: {
	readonly role: ProjectedRole
	readonly selected: boolean
	onSelect(): void
}) {
	const locale = usePermissionLocale()
	return (
		<UnstyledButton
			type="button"
			onClick={onSelect}
			style={{
				width: '100%',
				padding: '6px 8px',
				borderRadius: 'var(--mantine-radius-sm)',
				background: selected
					? 'var(--mantine-color-blue-light)'
					: 'var(--mantine-color-default-hover)',
				border: selected
					? '1px solid var(--mantine-color-blue-outline)'
					: '1px solid var(--mantine-color-default-border)',
				textAlign: 'left',
			}}
		>
			<Group justify="space-between" gap={6} wrap="nowrap">
				<Group gap={5} wrap="nowrap" style={{ minWidth: 0, flex: 1 }}>
					{role.dirty && (
						<Box
							w={6}
							h={6}
							style={{
								borderRadius: '50%',
								background: 'var(--mantine-color-orange-6)',
								flexShrink: 0,
							}}
							title={m.has_unsaved_changes({}, { locale })}
						/>
					)}
					<Text size="xs" fw={selected ? 700 : 600} truncate>
						{role.name}
					</Text>
					<Badge
						size="xs"
						variant="outline"
						color="gray"
						style={{ textTransform: 'none', flexShrink: 0 }}
					>
						{m.default_baseline({}, { locale })}
					</Badge>
				</Group>
				<Text size="11px" c="dimmed" style={{ flexShrink: 0 }}>
					{role.grantCount}
					{' ' + m.rule_count_suffix({}, { locale })}
				</Text>
			</Group>
		</UnstyledButton>
	)
}

export function RoleRow({
	role,
	selected,
	prefix,
	canReorder,
	canMoveUp,
	canMoveDown,
	isDropTarget,
	onSelect,
	onMoveUp,
	onMoveDown,
	onDragStart,
	onDragOver,
	onDragLeave,
	onDrop,
	onDragEnd,
}: {
	readonly role: ProjectedRole
	readonly selected: boolean
	readonly prefix?: string
	readonly canReorder?: boolean
	readonly canMoveUp?: boolean
	readonly canMoveDown?: boolean
	readonly isDropTarget?: boolean
	onSelect(): void
	onMoveUp?(): void
	onMoveDown?(): void
	onDragStart?(e: DragEvent): void
	onDragOver?(e: DragEvent): void
	onDragLeave?(): void
	onDrop?(e: DragEvent): void
	onDragEnd?(): void
}) {
	const locale = usePermissionLocale()
	const removed = role.status === 'removed'
	return (
		<Box
			draggable={canReorder}
			onDragStart={onDragStart}
			onDragOver={onDragOver}
			onDragLeave={onDragLeave}
			onDrop={onDrop}
			onDragEnd={onDragEnd}
			style={{
				borderRadius: 'var(--mantine-radius-sm)',
				background: selected ? 'var(--mantine-color-blue-light)' : 'transparent',
				border: isDropTarget
					? '1px dashed var(--mantine-color-blue-filled)'
					: selected
						? '1px solid var(--mantine-color-blue-outline)'
						: '1px solid transparent',
				opacity: removed ? 0.55 : 1,
				padding: '5px 6px',
			}}
		>
			<Group justify="space-between" gap={4} wrap="nowrap">
				<UnstyledButton
					type="button"
					onClick={onSelect}
					style={{ flex: 1, minWidth: 0, textAlign: 'left' }}
				>
					<Group gap={5} wrap="nowrap" style={{ minWidth: 0 }}>
						{canReorder && (
							<Box
								c="dimmed"
								style={{ cursor: 'grab' }}
								title={m.drag_to_reorder_rank({}, { locale })}
							>
								<IconGrip size={12} />
							</Box>
						)}
						{role.dirty && (
							<Box
								w={6}
								h={6}
								style={{
									borderRadius: '50%',
									background:
										role.status === 'added'
											? 'var(--mantine-color-green-6)'
											: role.status === 'removed'
												? 'var(--mantine-color-red-6)'
												: 'var(--mantine-color-orange-6)',
									flexShrink: 0,
								}}
								title={m.has_unsaved_changes({}, { locale })}
							/>
						)}
						<Stack gap={1} style={{ minWidth: 0, flex: 1 }}>
							<Group gap={4} wrap="nowrap">
								<Text
									size="xs"
									fw={selected ? 600 : 500}
									td={removed ? 'line-through' : undefined}
									truncate
								>
									{prefix}
									{role.name}
								</Text>
								{role.status === 'added' && (
									<Badge size="xs" color="green" variant="light">
										{m.new_role_badge({}, { locale })}
									</Badge>
								)}
								{removed && (
									<Badge size="xs" color="red" variant="light">
										{m.pending_delete({}, { locale })}
									</Badge>
								)}
							</Group>
							<Text size="11px" c="dimmed" truncate>
								{role.grantCount}
								{' ' + m.rule_count_suffix({}, { locale })}
								{!role.isBase
									? ' ' + m.role_member_count({ memberCount: role.memberCount }, { locale })
									: ' ' + m.role_everyone_membership({}, { locale })}
							</Text>
						</Stack>
					</Group>
				</UnstyledButton>

				<Group gap={2} wrap="nowrap" style={{ flexShrink: 0 }}>
					<Badge
						size="xs"
						variant={role.isBase ? 'outline' : 'light'}
						color={role.isBase ? 'gray' : role.rank !== null ? 'indigo' : 'teal'}
						style={{ textTransform: 'none' }}
					>
						{role.isBase
							? m.base({}, { locale })
							: role.rank !== null
								? `R${role.rank}`
								: m.functional({}, { locale })}
					</Badge>
					{canReorder && (
						<Group gap={0} wrap="nowrap">
							<ActionIcon
								size={18}
								variant="subtle"
								color="gray"
								disabled={!canMoveUp}
								title={m.move_role_up_title({}, { locale })}
								aria-label={m.move_role_up({ name: role.name }, { locale })}
								onClick={(event) => {
									event.stopPropagation()
									onMoveUp?.()
								}}
							>
								<IconArrowUp size={11} />
							</ActionIcon>
							<ActionIcon
								size={18}
								variant="subtle"
								color="gray"
								disabled={!canMoveDown}
								title={m.move_role_down_title({}, { locale })}
								aria-label={m.move_role_down({ name: role.name }, { locale })}
								onClick={(event) => {
									event.stopPropagation()
									onMoveDown?.()
								}}
							>
								<IconArrowDown size={11} />
							</ActionIcon>
						</Group>
					)}
				</Group>
			</Group>
		</Box>
	)
}

export function CreateRolePopover({
	opened,
	onChange,
	roles,
	onCreate,
}: {
	readonly opened: boolean
	onChange(opened: boolean): void
	readonly roles: readonly ProjectedRole[]
	onCreate(input: {
		readonly name: string
		readonly rank: number | null
		readonly description: string | null
		readonly parents: readonly PermissionRoleRef[]
	}): void
}) {
	const locale = usePermissionLocale()
	const [name, setName] = useState('')
	const [noRank, setNoRank] = useState(false)
	const [rank, setRank] = useState<number | string>(10)
	const [description, setDescription] = useState('')
	const [parentKeys, setParentKeys] = useState<string[]>([])

	const parentChoices = roles
		.filter((r) => !r.isBase && r.status !== 'removed')
		.map((r) => ({ value: r.key, label: r.rank !== null ? `${r.name} (R${r.rank})` : r.name }))

	function submit(event: FormEvent) {
		event.preventDefault()
		const trimmed = name.trim()
		if (!trimmed) return
		const parsedRank =
			noRank || typeof rank !== 'number' || !Number.isSafeInteger(rank) || rank < 0 ? null : rank
		const parents: PermissionRoleRef[] = parentKeys
			.map((k) => roles.find((r) => r.key === k)?.ref)
			.filter((ref): ref is PermissionRoleRef => ref !== undefined)
		onCreate({
			name: trimmed,
			rank: parsedRank,
			description: description.trim() || null,
			parents,
		})
		setName('')
		setNoRank(false)
		setRank(10)
		setDescription('')
		setParentKeys([])
	}

	return (
		<Popover
			opened={opened}
			onChange={onChange}
			position="bottom-end"
			withArrow
			shadow="md"
			width={300}
		>
			<Popover.Target>
				<ActionIcon
					size="sm"
					variant="light"
					color="blue"
					title={m.new_role({}, { locale })}
					aria-label={m.new_role({}, { locale })}
					onClick={() => onChange(!opened)}
				>
					<IconPlus size={14} />
				</ActionIcon>
			</Popover.Target>
			<Popover.Dropdown>
				<form onSubmit={submit}>
					<Stack gap="xs">
						<Text size="xs" fw={600}>
							{m.create_draft_role({}, { locale })}
						</Text>
						<TextInput
							size="xs"
							label={m.role_name({}, { locale })}
							placeholder={m.role_name_example({}, { locale })}
							value={name}
							onChange={({ currentTarget }) => setName(currentTarget.value)}
							required
						/>
						<Group align="end" gap="xs" wrap="nowrap">
							<NumberInput
								size="xs"
								label={m.role_rank({}, { locale })}
								min={0}
								allowDecimal={false}
								disabled={noRank}
								value={rank}
								onChange={setRank}
								style={{ flex: 1 }}
							/>
							<Checkbox
								size="xs"
								mb={6}
								label={m.unranked({}, { locale })}
								checked={noRank}
								onChange={({ currentTarget }) => setNoRank(currentTarget.checked)}
							/>
						</Group>
						<TextInput
							size="xs"
							label={m.optional_note({}, { locale })}
							value={description}
							onChange={({ currentTarget }) => setDescription(currentTarget.value)}
						/>
						{parentChoices.length > 0 && (
							<MultiSelect
								size="xs"
								label={m.optional_parent_roles({}, { locale })}
								placeholder={m.select_parent_roles({}, { locale })}
								data={parentChoices}
								value={parentKeys}
								onChange={setParentKeys}
								searchable
								limit={50}
								comboboxProps={{ withinPortal: false }}
							/>
						)}
						<Group justify="flex-end" gap="xs" mt={4}>
							<Button size="compact-xs" variant="default" onClick={() => onChange(false)}>
								{m.cancel({}, { locale })}
							</Button>
							<Button type="submit" size="compact-xs" disabled={!name.trim()}>
								{m.create({}, { locale })}
							</Button>
						</Group>
					</Stack>
				</form>
			</Popover.Dropdown>
		</Popover>
	)
}

export interface RoleTreeRow {
	readonly key: string
	readonly role: ProjectedRole
	readonly depth: number
}

export function buildRoleTreeRows(
	roles: readonly ProjectedRole[],
	needle: string,
): readonly RoleTreeRow[] {
	const byKey = new Map<string, ProjectedRole>()
	const childrenMap = new Map<string, ProjectedRole[]>()
	for (const role of roles) {
		byKey.set(role.key, role)
	}
	for (const role of roles) {
		for (const parent of role.parents) {
			const pk = roleRefKey(parent)
			if (!byKey.has(pk)) continue
			let list = childrenMap.get(pk)
			if (!list) {
				list = []
				childrenMap.set(pk, list)
			}
			list.push(role)
		}
	}
	const sortRoles = (list: ProjectedRole[]) =>
		list.sort((a, b) => (b.rank ?? -1) - (a.rank ?? -1) || compareNatural(a.name, b.name))

	const roots = sortRoles(roles.filter((r) => r.parents.every((p) => !byKey.has(roleRefKey(p)))))
	const rows: RoleTreeRow[] = []
	const visit = (role: ProjectedRole, depth: number, path: Set<string>, pathKey: string) => {
		const matches =
			!needle ||
			role.name.toLowerCase().includes(needle) ||
			(role.description?.toLowerCase().includes(needle) ?? false)
		const rowKey = `${pathKey}/${role.key}`
		if (matches) {
			rows.push({ key: rowKey, role, depth })
		}
		const children = sortRoles([...(childrenMap.get(role.key) ?? [])])
		for (const child of children) {
			if (path.has(child.key)) continue
			const nextPath = new Set([...path, child.key])
			visit(child, depth + 1, nextPath, rowKey)
		}
	}

	for (const root of roots) {
		visit(root, 0, new Set([root.key]), '')
	}
	return rows
}
