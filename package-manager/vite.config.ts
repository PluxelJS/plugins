import { defineConfig } from 'vite-plus'
import { pluginPackage } from '../../packages/rolldown/src/config/index.ts'
import { repositoryTasks } from '../../scripts/vite-tasks'

export default defineConfig({
	pack: {
		tsconfig: './tsconfig.build.json',
		dts: true,
		entry: {
			index: 'src/index.ts',
			commands: 'src/commands.ts',
			workbench: 'src/workbench.ts',
			marketplace: 'src/marketplace.tsx',
		},
		plugins: [pluginPackage({ contractEntries: ['./commands'] })],
	},
	run: {
		tasks: repositoryTasks({
			compile: 'vp pack',
			'check-tests': {
				command: 'vp test run --config vitest.config.ts',
				cache: false,
				dependsOn: [
					{
						task: 'compile',
						from: ['dependencies', 'devDependencies', 'peerDependencies'],
					},
					'compile',
					'@pluxel/test#compile',
				],
			},
			'check-types': 'tsc --noEmit --pretty false',
		}),
	},
})
