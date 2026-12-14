import { defineConfig } from 'vite-plus'
import { pluginPackage } from '../../../packages/rolldown/src/config/index.ts'
import { repositoryTasks } from '../../../scripts/vite-tasks'

const tasks = repositoryTasks({
	compile: 'vp pack',
	'check-tests': 'vp test run --config vitest.config.ts',
	'check-types': 'tsc --noEmit --pretty false',
})

// Vite Task does not include relative development links in its workspace dependency graph.
for (const name of ['compile', 'check-tests', 'check-types'] as const) {
	const task = tasks[name]!
	// Only the integration tests execute Typst; source imports use its type and Plugin reference.
	const typstTask = name === 'check-tests' ? 'compile' : 'compile-lib'
	task.dependsOn = [...(task.dependsOn ?? []), `@pluxel/plugin-typst#${typstTask}`]
}

export default defineConfig({
	pack: {
		tsconfig: './tsconfig.build.json',
		dts: true,
		entry: { index: 'src/index.ts' },
		plugins: [pluginPackage()],
	},
	run: { tasks },
})
