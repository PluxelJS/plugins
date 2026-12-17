import { definePluginRef } from '@pluxel/core'
import type { TestHost, PluginTestTarget } from '@pluxel/test'
import type { WorkbenchOpenedLocalEntry } from '@pluxel/workbench/test'
import { workbench } from '@pluxel/workbench'
import { FontsPlugin } from '../src/index.ts'
import { FontsWorkbench } from '../src/workbench.ts'
import type { FontsTestConsumer } from './fonts.test.ts'

const FontsTestConsumerRef = definePluginRef<FontsTestConsumer>()

export const FontsTestWorkbench = workbench.define({
	owner: FontsTestConsumerRef,
	moduleUrl: import.meta.url,
	entries: {
		fonts: FontsWorkbench.selection.place({
			kind: 'tab',
			label: 'Fonts',
			icon: 'typography',
		}),
	},
})

export function openFontsManager(
	host: TestHost<true>,
): Promise<WorkbenchOpenedLocalEntry<typeof FontsWorkbench.manager>> {
	return host.workbench.open({
		target: FontsPlugin,
		entry: FontsWorkbench.manager,
		principal: testPrincipal,
	})
}

export function openFontSelection(
	host: TestHost<true>,
	consumer: PluginTestTarget,
): Promise<WorkbenchOpenedLocalEntry<typeof FontsTestWorkbench.fonts>> {
	return host.workbench.open({
		target: consumer,
		entry: FontsTestWorkbench.fonts,
		principal: testPrincipal,
	})
}

const testPrincipal = Object.freeze({ provider: 'test', subject: 'fonts-tests' })
