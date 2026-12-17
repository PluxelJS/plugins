import { definePluginRef } from '@pluxel/core'
import { definePluginPermissions } from '@pluxel/services/permissions'
import type { Reports, Entrypoints } from './business.ts'

const ReportsRef = definePluginRef<Reports>()
export const reportPerms = definePluginPermissions(ReportsRef, {
	scopes: { project: { type: String } },
	actions: {
		export: {
			description: 'Export report details',
			defaultEffect: 'deny',
			scopes: ['project'],
		},
	},
})

const EntrypointsRef = definePluginRef<Entrypoints>()
export const entrypointPerms = definePluginPermissions(EntrypointsRef, {
	scopes: {
		channel: { type: BigInt },
		guild: { type: BigInt },
	},
})
