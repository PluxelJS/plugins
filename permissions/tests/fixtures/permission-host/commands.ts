import { definePluginRef } from '@pluxel/core'
import { TaggedError } from '@pluxel/core/better-result'
import { Type } from '@pluxel/commands/typebox'
import { defineCommandSpec, definePluginCommands } from '@pluxel/commands/pluxel'
import { permContext } from '@pluxel/services/permissions'
import type { Reports } from './business.ts'

export class ProjectNotFound extends TaggedError('project_not_found')<{
	readonly project: string
	readonly message: string
}> {
	override readonly name = 'ProjectNotFound'
	readonly code = 'project_not_found'
}

const ReportsRef = definePluginRef<Reports>()

export const reportCommands = definePluginCommands(ReportsRef, {
	export: defineCommandSpec({
		description: 'Export the details for a project',
		input: Type.Object({ project: Type.String() }),
		output: Type.Array(Type.String()),
		context: { caller: permContext },
		errors: [ProjectNotFound],
	}),
})
