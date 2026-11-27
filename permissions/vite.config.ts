import { defineConfig } from 'vite-plus'
import { repositoryTasks } from '../../scripts/vite-tasks'
import pack from './tsdown.config'

export default defineConfig({
	pack,
	run: {
		tasks: repositoryTasks({
			compile: 'pluxel build',
			'check-tests': 'vp test run --config vitest.config.ts',
			'check-types': 'tsc --noEmit --pretty false',
		}),
	},
})
