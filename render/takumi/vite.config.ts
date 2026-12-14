import { defineConfig } from 'vite-plus'
import { pluginPackage } from '../../../packages/rolldown/src/config/index.ts'
import { repositoryTasks } from '../../../scripts/vite-tasks'

export default defineConfig({
	pack: {
		tsconfig: './tsconfig.build.json',
		dts: true,
		entry: {
			index: 'src/index.ts',
			worker: 'src/worker.ts',
			'jsx-runtime': 'src/jsx-runtime.ts',
			'jsx-dev-runtime': 'src/jsx-dev-runtime.ts',
			heroui: 'src/heroui/index.ts',
		},
		plugins: [pluginPackage()],
	},
	run: {
		tasks: repositoryTasks({
			compile: 'vp pack',
			'check-tests': 'vp test run --config vitest.config.ts',
			'check-types': 'tsc --noEmit --pretty false',
		}),
	},
})
