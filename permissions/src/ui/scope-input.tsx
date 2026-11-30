import { Button, Group, Select, Stack, TextInput } from '@mantine/core'
import type {
	PermissionScope,
	PermissionScopeResource,
	SerializedScopeSelector,
} from '../contracts.ts'
// Single-value forms emit the event shape expected by management RPC.
export function scopeResources(input: SerializedScopeSelector): readonly PermissionScopeResource[] {
	return input.map(({ key, values }) => ({ key, value: values[0]! }))
}

export function ScopeInput({
	value,
	onChange,
	scopes,
	multiple = false,
}: {
	value: SerializedScopeSelector
	onChange(value: SerializedScopeSelector): void
	scopes: readonly PermissionScope[]
	multiple?: boolean
}) {
	const available = scopes.filter(({ key }) => !value.some((term) => term.key === key))
	const update = (key: string, values: readonly string[]) =>
		onChange(value.map((term) => (term.key === key ? { key, values } : term)))

	return (
		<Stack gap="xs">
			{value.map(({ key, values }) => (
				<Stack key={key} gap={4}>
					{values.map((text, index) => (
						<Group key={index} align="end" gap="xs" wrap="nowrap">
							<TextInput
								label={`${key}${values.length > 1 ? ` · 值 ${index + 1}` : ''}`}
								description={scopes.find((scope) => scope.key === key)?.codec}
								value={text}
								required
								style={{ flex: 1 }}
								onChange={({ currentTarget }) =>
									update(
										key,
										values.map((item, i) => (index === i ? currentTarget.value : item)),
									)
								}
							/>
							<Button
								type="button"
								size="xs"
								variant="subtle"
								onClick={() => {
									if (values.length > 1)
										update(
											key,
											values.filter((_, i) => i !== index),
										)
									else onChange(value.filter((term) => term.key !== key))
								}}
							>
								移除
							</Button>
						</Group>
					))}
					{multiple && values.length < 128 && (
						<Button
							type="button"
							size="xs"
							variant="subtle"
							w="fit-content"
							onClick={() => update(key, [...values, ''])}
						>
							为 {key} 加候选值
						</Button>
					)}
				</Stack>
			))}
			{available.length > 0 && (
				<Select
					label="添加作用域"
					placeholder="选择维度"
					data={available.map(({ key, codec }) => ({ value: key, label: `${key} · ${codec}` }))}
					value={null}
					searchable
					onChange={(key) => key && onChange([...value, { key, values: [''] }])}
				/>
			)}
		</Stack>
	)
}
