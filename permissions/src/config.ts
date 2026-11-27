import * as v from 'valibot'

const principalId = v.pipe(v.string(), v.nonEmpty())
const principal = v.strictObject({ provider: principalId, subject: principalId })

export const PermissionsConfig = v.strictObject({
	workbench: v.optional(
		v.strictObject({
			readers: v.optional(v.array(principal)),
			writers: v.optional(v.array(principal)),
		}),
	),
})
