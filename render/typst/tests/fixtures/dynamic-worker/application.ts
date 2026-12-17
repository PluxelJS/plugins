import { FontsPlugin } from '@pluxel/plugin-fonts'
import { plugin, defineApplication } from '@pluxel/host'
import { elysia } from '@pluxel/services/elysia'
import { nodeModules } from '@pluxel/services/node'
import { workers } from '@pluxel/services/workers'
import { TypstPlugin } from '@pluxel/plugin-typst'
import { TypstDynamicProbePlugin } from './probe.ts'

export default defineApplication(() => ({
	name: 'typst-document-fixture',
	plugins: [
		plugin(FontsPlugin, { autoStart: true }),
		plugin(TypstPlugin, { autoStart: true }),
		plugin(TypstDynamicProbePlugin, { autoStart: true }),
	],
	services: [elysia(), nodeModules(), workers()],
	document: 'session',
}))
