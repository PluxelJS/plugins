import * as v from 'valibot'
import { isTextKey } from './input.ts'

const nonEmptyText = v.pipe(
	v.string(),
	v.check<string, string>(isTextKey, 'Expected well-formed, non-empty text without NUL'),
)
const principal = v.strictObject({ provider: nonEmptyText, subject: nonEmptyText })
const positiveInt = v.pipe(v.number(), v.safeInteger(), v.minValue(1))

export const PermissionsConfig = v.strictObject({
	enforce: v.optional(v.boolean(), true),
	superSubjects: v.optional(v.array(nonEmptyText)),
	cache: v.optional(
		v.strictObject({
			maxOwners: v.optional(positiveInt),
			maxBytes: v.optional(positiveInt),
		}),
	),
	workbench: v.optional(
		v.strictObject({
			readers: v.optional(v.array(principal)),
			writers: v.optional(v.array(principal)),
		}),
	),
})

export type PermissionsPluginConfig = v.InferOutput<typeof PermissionsConfig>
