import { resolve } from 'node:path'
import { createTypecheckSession } from '@pluxel/rolldown/internal/typecheck'
import { expect, it } from 'vitest'

it('preserves the global stream contract with Node, DOM and Bun declarations', () => {
	const root = resolve(import.meta.dirname, '..')
	const source = resolve(root, 'src/local.ts')
	const entry = '.local-stream-environment.ts'
	using session = createTypecheckSession({ cwd: root })
	for (const strictNullChecks of [false, true]) {
		const result = session.check({
			tsconfig: {
				extends: resolve(root, 'tsconfig.json'),
				files: [entry],
				include: [],
				compilerOptions: {
					noEmit: true,
					types: ['node'],
					lib: ['ES2024', 'DOM', 'DOM.Iterable'],
					strictNullChecks,
					customConditions: ['@pluxel/hmr'],
				},
			},
			files: {
				[entry]:
					'import {elysia} from "@pluxel/services/elysia"; import "./src/local.ts"; export const service = elysia();',
			},
			checkFiles: [source],
		})
		expect(result.sourceFileNames.some((path) => path.includes('/bun-types/'))).toBe(true)
		expect(result.diagnostics, `strictNullChecks=${strictNullChecks}\n${result.format()}`).toEqual(
			[],
		)
	}
})
