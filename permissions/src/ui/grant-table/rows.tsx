import type { Perm } from '@pluxel/services/permissions'
import { m } from '#i18n/messages'
import {
	ActionIcon,
	Badge,
	Button,
	Checkbox,
	Code,
	Group,
	Stack,
	Table,
	Text,
	UnstyledButton,
} from '@mantine/core'
import type { ReactNode } from 'react'
import type {
	PermissionCatalogAction,
	PermissionInheritedGrant,
	PermissionScope,
	PermissionScopeSelectorDto,
} from '../../contracts.ts'
import { ExpiryBadgePicker } from '../expiry-picker.tsx'
import { usePermissionLocale } from '../manager.scope.ts'
import { ContextChipsEditor, type RecentContextPreset } from '../scope-input.tsx'
import type { EntitySelection, ProjectedGrantRow } from '../staging.ts'
import {
	IconChevronDown,
	IconChevronRight,
	IconCopy,
	IconTrash,
	IconUndo,
	shortDefinitionLabel,
} from '../support.tsx'

export function DirectGrantRow({
	row,
	meta,
	isOffline,
	overridesInherited = false,
	writable,
	selected,
	groupByPlugin,
	scopes,
	recentContexts,
	onUseContext,
	onToggleSelect,
	onUpdate,
	onUndoEdit,
	onDuplicate,
	onRevokeOrUndo,
}: {
	readonly row: ProjectedGrantRow
	readonly meta: PermissionCatalogAction | undefined
	readonly isOffline: boolean
	readonly overridesInherited?: boolean
	readonly writable: boolean
	readonly selected: boolean
	readonly groupByPlugin: boolean
	readonly scopes: readonly PermissionScope[]
	readonly recentContexts?: readonly RecentContextPreset[]
	onUseContext?(selector: PermissionScopeSelectorDto, label: string): void
	onToggleSelect(): void
	onUpdate(patch: {
		readonly selector?: PermissionScopeSelectorDto
		readonly effect?: Perm.ActionEffect
		readonly expiresAt?: number | null
	}): void
	onUndoEdit(): void
	onDuplicate(): void
	onRevokeOrUndo(): void
}) {
	const locale = usePermissionLocale()
	const isRemoved = row.status === 'removed'
	const rowBg =
		row.status === 'added'
			? 'var(--mantine-color-green-light)'
			: row.status === 'modified'
				? 'var(--mantine-color-orange-light)'
				: row.status === 'removed'
					? 'var(--mantine-color-red-light)'
					: undefined

	return (
		<Table.Tr style={{ background: rowBg, opacity: isRemoved ? 0.6 : 1 }}>
			{writable && (
				<Table.Td>
					<Checkbox
						size="xs"
						aria-label={m.select_pattern({ pattern: row.pattern }, { locale })}
						disabled={isRemoved}
						checked={!isRemoved && selected}
						onChange={onToggleSelect}
					/>
				</Table.Td>
			)}
			<Table.Td>
				<Stack gap={2}>
					<Group gap={5} wrap="wrap" align="center">
						<Code
							fz="xs"
							td={isRemoved ? 'line-through' : undefined}
							style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}
						>
							{row.pattern}
						</Code>
						{!groupByPlugin && (
							<Badge size="xs" variant="light" color="gray" style={{ textTransform: 'none' }}>
								{shortDefinitionLabel(row.definition)}
							</Badge>
						)}
						{isOffline && (
							<Badge size="xs" variant="outline" color="yellow">
								{m.offline({}, { locale })}
							</Badge>
						)}
						{row.status === 'added' && (
							<Badge size="xs" color="green" variant="filled">
								{m.added({}, { locale })}
							</Badge>
						)}
						{row.status === 'modified' && (
							<Badge size="xs" color="orange" variant="filled">
								{m.modified({}, { locale })}
							</Badge>
						)}
						{row.status === 'removed' && (
							<Badge size="xs" color="red" variant="filled">
								{m.pending_revocation({}, { locale })}
							</Badge>
						)}
						{overridesInherited && !isRemoved && (
							<Badge size="xs" color="violet" variant="light">
								{m.overrides_inherited({}, { locale })}
							</Badge>
						)}
					</Group>
					{meta?.label && (
						<Text size="xs" fw={600}>
							{meta.label}
						</Text>
					)}
					{meta?.description && (
						<Text size="xs" c="dimmed" lineClamp={1}>
							{meta.description}
						</Text>
					)}
				</Stack>
			</Table.Td>
			<Table.Td>
				<Badge
					size="sm"
					variant="light"
					color={row.effect === 'allow' ? 'green' : 'red'}
					title={writable && !isRemoved ? m.toggle_allow_or_deny({}, { locale }) : undefined}
					style={{
						cursor: writable && !isRemoved ? 'pointer' : undefined,
					}}
					onClick={() => {
						if (!writable || isRemoved) return
						onUpdate({ effect: row.effect === 'allow' ? 'deny' : 'allow' })
					}}
				>
					{row.effect === 'allow' ? m.allow({}, { locale }) : m.deny({}, { locale })}
				</Badge>
			</Table.Td>
			<Table.Td>
				<ContextChipsEditor
					value={row.selector}
					scopes={scopes}
					writable={writable && !isRemoved}
					maxVisibleChips={2}
					recommendedScopes={meta?.scopes}
					recentContexts={recentContexts}
					onUseContext={onUseContext}
					action={meta ? { definition: meta.definition, action: meta.action } : undefined}
					onChange={(selector) => onUpdate({ selector })}
				/>
			</Table.Td>
			<Table.Td>
				<ExpiryBadgePicker
					expiresAt={row.expiresAt}
					writable={writable && !isRemoved}
					onChange={(expiresAt) => onUpdate({ expiresAt })}
				/>
			</Table.Td>
			<Table.Td ta="right">
				{writable && (
					<Group gap={4} justify="flex-end" wrap="nowrap">
						{row.status === 'modified' && row.grantId !== null && (
							<ActionIcon
								size="xs"
								variant="subtle"
								color="orange"
								title={m.revert_rule_edit({}, { locale })}
								aria-label={m.revert_edit({}, { locale })}
								onClick={onUndoEdit}
							>
								<IconUndo size={12} />
							</ActionIcon>
						)}
						{!isRemoved && (
							<ActionIcon
								size="xs"
								variant="subtle"
								color="gray"
								title={m.copy_one_rule({}, { locale })}
								aria-label={m.copy_rule({}, { locale })}
								onClick={onDuplicate}
							>
								<IconCopy size={12} />
							</ActionIcon>
						)}
						<ActionIcon
							size="xs"
							variant="subtle"
							color={isRemoved ? 'blue' : 'red'}
							title={
								isRemoved
									? m.restore_single_rule({}, { locale })
									: row.localId
										? m.remove_staged_rule({}, { locale })
										: m.mark_for_revocation({}, { locale })
							}
							aria-label={
								isRemoved ? m.restore_rule({}, { locale }) : m.revoke_rule({}, { locale })
							}
							onClick={onRevokeOrUndo}
						>
							{isRemoved ? <IconUndo size={12} /> : <IconTrash size={12} />}
						</ActionIcon>
					</Group>
				)}
			</Table.Td>
		</Table.Tr>
	)
}

export function InheritedGrantRow({
	entry,
	meta,
	fromName,
	scopes,
	writable,
	groupByPlugin = false,
	overriddenBy,
	onJumpToRole,
	onOverride,
}: {
	readonly entry: PermissionInheritedGrant
	readonly meta: PermissionCatalogAction | undefined
	readonly fromName: string
	readonly scopes: readonly PermissionScope[]
	readonly writable: boolean
	readonly groupByPlugin?: boolean
	readonly overriddenBy?: ProjectedGrantRow
	onJumpToRole(selection: EntitySelection): void
	onOverride(effect: Perm.ActionEffect): void
}) {
	const locale = usePermissionLocale()
	const g = entry.grant
	const isOverridden = overriddenBy !== undefined
	const accentStyle = isOverridden
		? { boxShadow: 'inset 3px 0 0 var(--mantine-color-red-6)' }
		: undefined
	return (
		<Table.Tr
			data-overridden={isOverridden ? 'true' : undefined}
			style={{
				background: isOverridden ? 'var(--mantine-color-red-light)' : undefined,
				opacity: isOverridden ? 0.72 : 0.8,
			}}
		>
			{writable && <Table.Td style={accentStyle} />}
			<Table.Td style={!writable ? accentStyle : undefined}>
				<Stack gap={2}>
					<Group gap={5} wrap="wrap" align="center">
						<Code
							fz="xs"
							td={isOverridden ? 'line-through' : undefined}
							c={isOverridden ? 'red' : undefined}
							style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}
						>
							{g.pattern}
						</Code>
						{!groupByPlugin && (
							<Badge size="xs" variant="light" color="gray" style={{ textTransform: 'none' }}>
								{shortDefinitionLabel(g.definition)}
							</Badge>
						)}
						<Badge
							size="xs"
							variant="outline"
							color={isOverridden ? 'red' : 'indigo'}
							style={{ textTransform: 'none', cursor: 'pointer' }}
							onClick={() => onJumpToRole({ kind: 'role', roleId: entry.fromRoleId })}
						>
							{m.from_role({}, { locale }) + ' '}
							{fromName}
						</Badge>
						{isOverridden && (
							<Badge size="xs" variant="filled" color="red">
								{m.overridden({}, { locale })}
							</Badge>
						)}
					</Group>
					{meta?.label && (
						<Text size="xs" fw={600} td={isOverridden ? 'line-through' : undefined}>
							{meta.label}
						</Text>
					)}
					{meta?.description && (
						<Text size="xs" c="dimmed" lineClamp={1}>
							{meta.description}
						</Text>
					)}
				</Stack>
			</Table.Td>
			<Table.Td>
				<Badge
					size="sm"
					variant="outline"
					color={isOverridden ? 'red' : g.effect === 'allow' ? 'green' : 'red'}
					style={isOverridden ? { textDecoration: 'line-through', opacity: 0.75 } : undefined}
				>
					{g.effect === 'allow' ? m.allow({}, { locale }) : m.deny({}, { locale })}
				</Badge>
			</Table.Td>
			<Table.Td>
				<ContextChipsEditor
					value={g.selector}
					scopes={scopes}
					writable={false}
					maxVisibleChips={2}
				/>
			</Table.Td>
			<Table.Td>
				<ExpiryBadgePicker expiresAt={g.expiresAt} writable={false} />
			</Table.Td>
			<Table.Td ta="right">
				{isOverridden ? (
					<Text size="xs" c="red" style={{ opacity: 0.85, whiteSpace: 'nowrap' }}>
						{m.overridden_by_direct({}, { locale })}
					</Text>
				) : (
					writable && (
						<Group gap={4} justify="flex-end" wrap="nowrap">
							<Button
								size="compact-xs"
								variant="subtle"
								color="green"
								onClick={() => onOverride('allow')}
							>
								{m.override_allow({}, { locale })}
							</Button>
							<Button
								size="compact-xs"
								variant="subtle"
								color="red"
								onClick={() => onOverride('deny')}
							>
								{m.override_deny({}, { locale })}
							</Button>
						</Group>
					)
				)}
			</Table.Td>
		</Table.Tr>
	)
}

export function GrantPluginGroupRows({
	label,
	count,
	collapsed,
	colSpan,
	onToggle,
	children,
}: {
	readonly label: string
	readonly count: number
	readonly collapsed: boolean
	readonly colSpan: number
	onToggle(): void
	readonly children: ReactNode
}) {
	return (
		<>
			<Table.Tr bg="var(--mantine-color-default-hover)">
				<Table.Td colSpan={colSpan} py={4}>
					<UnstyledButton
						type="button"
						onClick={onToggle}
						style={{ display: 'inline-flex', alignItems: 'center', gap: 6, width: '100%' }}
					>
						{collapsed ? <IconChevronRight size={13} /> : <IconChevronDown size={13} />}
						<Text size="xs" fw={700}>
							{label} ({count})
						</Text>
					</UnstyledButton>
				</Table.Td>
			</Table.Tr>
			{children}
		</>
	)
}
