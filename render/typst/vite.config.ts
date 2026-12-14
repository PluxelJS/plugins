import { defineConfig } from 'vite-plus'
import { pluginPackage } from '../../../packages/rolldown/src/config/index.ts'
import { repositoryTasks } from '../../../scripts/vite-tasks'

export default defineConfig({
	pack: {
		tsconfig: './tsconfig.build.json',
		dts: true,
		entry: {
			index: 'src/index.ts',
			browser: 'src/browser/preview.ts',
			wasm: 'src/wasm.ts',
			source: 'src/source/node.ts',
			document: 'src/document/index.ts',
			'document/react': 'src/document/react.tsx',
			'source/browser': 'src/source/browser.ts',
			'source/library': 'src/source/library.ts',
			tiptap: 'src/tiptap/index.ts',
			'tiptap/react': 'src/tiptap/react.tsx',
			'tiptap/document': 'src/tiptap/document-editor.ts',
			'tiptap/document/react': 'src/tiptap/document-editor-react.tsx',
		},
		deps: { neverBundle: [/^@tiptap\//, /^react(?:\/|$)/, /^@r4ai\//] },
		copy: [
			{ from: 'src/tiptap/style.css', to: 'dist/tiptap', flatten: true },
			{
				from: 'node_modules/@r4ai/typst-ast-web/typst_ast_bg.wasm',
				to: 'dist/source',
				flatten: true,
			},
		],
		minify: false,
		plugins: [pluginPackage()],
	},
	run: {
		tasks: repositoryTasks({
			// Type-only consumers and public package builds need JavaScript and declarations.
			'compile-lib': 'vp pack',
			compile: {
				command: 'node native/build.mjs',
				dependsOn: ['compile-lib'],
				cache: false,
			},
			'check-tests': {
				command: 'vp test run --config vitest.config.ts',
				dependsOn: ['compile', '@pluxel/test#compile'],
			},
			'check-wasm': {
				command: 'vp test run --config vitest.config.ts tests/wasm.test.ts',
				dependsOn: ['@pluxel/test#compile'],
			},
			'check-types': 'tsc --noEmit --pretty false',
		}),
	},
})
