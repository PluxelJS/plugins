import { CanvasPlugin } from '@pluxel/plugin-canvas'
import { FontsPlugin } from '@pluxel/plugin-fonts'
import { plugin, defineHostApplication } from '@pluxel/host'
import { elysia } from '@pluxel/services/elysia'
import { nodeModules } from '@pluxel/services/node'
import { workers } from '@pluxel/services/workers'
import { EChartsPlugin } from '../../../src/index.ts'
import { EChartsDynamicProbePlugin } from './probe.ts'

export default defineHostApplication(() => ({
	name: 'render-fixture',
	plugins: [
		plugin(FontsPlugin, { autoStart: true }),
		plugin(CanvasPlugin, { autoStart: true }),
		plugin(EChartsPlugin, { autoStart: true }),
		plugin(EChartsDynamicProbePlugin, { autoStart: true }),
	],
	services: [elysia(), nodeModules(), workers()],
	document: 'session',
}))
