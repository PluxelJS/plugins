import { definePluginRef } from '@pluxel/core'
import { FontsWorkbench } from '@pluxel/plugin-fonts/workbench'
import { workbench } from '@pluxel/workbench'
import type { EChartsPlugin } from './index.ts'

const EChartsPluginRef = definePluginRef<EChartsPlugin>()

export const EChartsWorkbench = workbench.define({
	owner: EChartsPluginRef,
	moduleUrl: import.meta.url,
	entries: {
		fonts: FontsWorkbench.selection.place({
			kind: 'tab',
			label: 'Fonts',
			icon: 'typography',
			order: 30,
		}),
	},
})
