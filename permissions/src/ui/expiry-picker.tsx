import { usePermissionLocale } from './manager.scope.ts'
import { baseLocale, type Locale } from '#i18n'
import { m } from '#i18n/messages'
import { Badge, Button, Group, NumberInput, Popover, Select, Stack, Text } from '@mantine/core'
import { useState } from 'react'
import {
	computeExpiryFromMinutes,
	expiryPresets,
	expiryText,
	formatRemaining,
	IconClock,
} from './support.tsx'

export function ExpiryBadgePicker({
	expiresAt,
	now,
	writable,
	defaultOpened = false,
	onChange,
}: {
	readonly expiresAt: number | null
	readonly now?: number
	readonly writable: boolean
	readonly defaultOpened?: boolean
	onChange?(expiresAt: number | null): void
}) {
	const locale = usePermissionLocale()
	const [opened, setOpened] = useState(defaultOpened)
	const [customMinutes, setCustomMinutes] = useState<number | string>(30)
	const [fallbackNow] = useState(() => Date.now())
	const currentNow = now ?? fallbackNow
	const label = formatRemaining(expiresAt, currentNow, locale)
	const isExpired = expiresAt !== null && expiresAt <= currentNow

	const badge = (
		<Badge
			size="sm"
			variant={expiresAt === null ? 'light' : 'outline'}
			color={isExpired ? 'red' : expiresAt === null ? 'gray' : 'orange'}
			leftSection={expiresAt !== null ? <IconClock size={10} /> : undefined}
			title={expiryText(expiresAt, locale)}
			style={{
				textTransform: 'none',
				cursor: writable && onChange ? 'pointer' : undefined,
			}}
			onClick={writable && onChange ? () => setOpened((prev) => !prev) : undefined}
		>
			{label}
		</Badge>
	)

	// Lazy-mount Popover: avoid FloatingUI overhead on closed table rows
	if (!writable || !onChange || !opened) return badge

	return (
		<Popover opened onChange={setOpened} position="bottom-start" withArrow shadow="md" width={240}>
			<Popover.Target>{badge}</Popover.Target>
			<Popover.Dropdown>
				<Stack gap="xs">
					<Text size="xs" fw={600}>
						{m.set_expiration({}, { locale })}
					</Text>
					<Group gap={4}>
						{expiryPresets(locale)
							.filter((p) => p.value !== 'custom')
							.map((preset) => (
								<Button
									key={preset.value}
									size="compact-xs"
									variant="light"
									color={preset.minutes === null ? 'gray' : 'blue'}
									onClick={() => {
										onChange(
											preset.minutes === null
												? null
												: computeExpiryFromMinutes(preset.minutes, locale),
										)
										setOpened(false)
									}}
								>
									{preset.label}
								</Button>
							))}
					</Group>
					<Group gap="xs" align="end" wrap="nowrap">
						<NumberInput
							size="xs"
							label={m.custom_minutes({}, { locale })}
							min={1}
							allowDecimal={false}
							value={customMinutes}
							onChange={setCustomMinutes}
							style={{ flex: 1 }}
						/>
						<Button
							size="xs"
							disabled={typeof customMinutes !== 'number' || customMinutes <= 0}
							onClick={() => {
								if (typeof customMinutes === 'number' && customMinutes > 0) {
									onChange(computeExpiryFromMinutes(customMinutes, locale))
									setOpened(false)
								}
							}}
						>
							{m.apply({}, { locale })}
						</Button>
					</Group>
				</Stack>
			</Popover.Dropdown>
		</Popover>
	)
}

export function ExpirySelectControl({
	preset,
	customMinutes,
	onPresetChange,
	onCustomMinutesChange,
	size = 'xs',
	w = 110,
	withinPortal = true,
}: {
	readonly preset: string
	readonly customMinutes: number | string
	onPresetChange(preset: string): void
	onCustomMinutesChange(minutes: number | string): void
	readonly size?: 'xs' | 'sm'
	readonly w?: number
	readonly withinPortal?: boolean
}) {
	const locale = usePermissionLocale()
	return (
		<Group gap={4} wrap="nowrap">
			<Select
				size={size}
				w={w}
				aria-label={m.expiration({}, { locale })}
				data={expiryPresets(locale).map((p) => ({ value: p.value, label: p.label }))}
				value={preset}
				allowDeselect={false}
				comboboxProps={{ withinPortal }}
				onChange={(val) => val && onPresetChange(val)}
			/>
			{preset === 'custom' && (
				<NumberInput
					size={size}
					w={78}
					min={1}
					allowDecimal={false}
					placeholder={m.minutes({}, { locale })}
					aria-label={m.custom_minute_count({}, { locale })}
					value={customMinutes}
					onChange={onCustomMinutesChange}
				/>
			)}
		</Group>
	)
}

export function resolveExpirySelection(
	preset: string,
	customMinutes: number | string,
	locale: Locale = baseLocale,
): number | null {
	if (preset === 'permanent') return null
	if (preset === 'custom') {
		if (
			typeof customMinutes !== 'number' ||
			!Number.isSafeInteger(customMinutes) ||
			customMinutes <= 0
		) {
			throw new TypeError(m.positive_minutes({}, { locale }))
		}
		return computeExpiryFromMinutes(customMinutes, locale)
	}
	const found = expiryPresets(locale).find((p) => p.value === preset)
	if (!found || found.minutes === null) return null
	return computeExpiryFromMinutes(found.minutes, locale)
}
