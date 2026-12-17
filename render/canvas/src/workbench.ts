import { definePluginRef } from '@pluxel/core'
import { FontsWorkbench } from '@pluxel/plugin-fonts/workbench'
import { workbench } from '@pluxel/workbench'
import type { CanvasPlugin } from './index.ts'

const CanvasPluginRef = definePluginRef<CanvasPlugin>()

export const CanvasWorkbench = workbench.define({
	owner: CanvasPluginRef,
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
