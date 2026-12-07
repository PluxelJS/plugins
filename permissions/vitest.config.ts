import { definePluxelVitestConfig } from '@pluxel/test/vitest'
import { pluxelParaglideVitePlugin } from '@pluxel/rolldown/vite/paraglide'

export default definePluxelVitestConfig({
	test: { passWithNoTests: false },
	pluxel: {
		include: ['src/**/*.ts', 'src/**/*.tsx', 'tests/**/*.ts', 'tests/**/*.tsx'],
		prePlugins: [pluxelParaglideVitePlugin()],
	},
})
