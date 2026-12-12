import { definePluxelVitestConfig } from '@pluxel/test/vitest'

export default definePluxelVitestConfig({
	test: {
		include: ['tests/**/*.test.ts', 'tests-node/**/*.test.ts'],
		exclude: ['node_modules/**', 'dist/**'],
		passWithNoTests: false,
		testTimeout: 15_000,
	},
	pluxel: {
		include: ['src/**/*.ts', 'tests/**/*.ts', 'tests-node/**/*.ts'],
		exclude: ['node_modules/**', 'dist/**', '**/*.d.ts'],
	},
})
