import { defineConfig } from 'vite-plus'
import { repositoryTasks } from '../../scripts/vite-tasks'
import pack from './tsdown.config'

export default defineConfig({
	pack,
	run: {
		tasks: repositoryTasks({
			measure: {
				command:
					'vp test bench --config vitest.bench.config.ts --run --maxWorkers=1 --reporter=verbose --silent=false',
				dependsOn: ['compile', '@pluxel/test#compile'],
				cache: false,
			},
			compile: 'pluxel build',
			'check-tests': 'vp test run --config vitest.config.ts',
			'prepare-i18n': {
				command: 'pluxel i18n',
				dependsOn: ['@pluxel/cli#compile', '@pluxel/rolldown#compile'],
				cache: { output: ['.pluxel/i18n/**'] },
			},
			'check-types': {
				command: 'tsc --noEmit --pretty false',
				dependsOn: [
					'prepare-i18n',
					{ task: 'compile', from: ['dependencies', 'devDependencies', 'peerDependencies'] },
				],
			},
		}),
	},
})
