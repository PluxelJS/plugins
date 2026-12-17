import { definePluginRef } from '@pluxel/core'
import {
	workbench,
	type WorkbenchAttachment,
	type WorkbenchDefinition,
	type WorkbenchView,
} from '@pluxel/workbench'
import type { FontsPlugin } from './index.ts'
import type { FontSelectionApi, FontsManagerApi } from './workbench-contracts.ts'

export type {
	DefaultFontSnapshot,
	FontFamilySnapshot,
	FontSelectionApi,
	FontSelectionSnapshot,
	FontsManagerApi,
	FontsManagerSnapshot,
	FontStyleSnapshot,
	InstallManagedFontInput,
	ManagedFontSnapshot,
} from './workbench-contracts.ts'

const FontsPluginRef = definePluginRef<FontsPlugin>()

/** Font management View and reusable selector for the bound FontsPlugin node's shared default family. */
export const FontsWorkbench: WorkbenchDefinition<
	{
		readonly manager: WorkbenchView<FontsManagerApi>
		readonly selection: WorkbenchAttachment<FontSelectionApi, never, FontsPlugin>
	},
	FontsPlugin
> = workbench.define({
	owner: FontsPluginRef,
	moduleUrl: import.meta.url,
	entries: {
		manager: workbench.view<FontsManagerApi>({
			renderer: './ui/manager.tsx',
			placement: {
				kind: 'tab',
				label: 'Fonts',
				icon: 'typography',
			},
		}),
		/** Edits this FontsPlugin node's default family preference, shared by all consumers bound to it. */
		selection: workbench.attachment<FontSelectionApi>({
			renderer: './ui/selection.tsx',
		}),
	},
})
