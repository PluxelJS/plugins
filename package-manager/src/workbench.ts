import { workbench } from '@pluxel/workbench'
import type { PackageManagerWorkbenchApi } from './contracts.ts'

export const PackageManagerWorkbench = workbench.define(import.meta.url, {
	marketplace: workbench.view<PackageManagerWorkbenchApi>({
		renderer: './ui/marketplace-page.tsx',
		placement: {
			kind: 'route',
			path: '/market',
			title: 'Plugin marketplace',
			icon: 'cloud-upload',
			navigation: { label: 'Marketplace' },
			order: 75,
		},
	}),
	manager: workbench.view<PackageManagerWorkbenchApi>({
		renderer: './ui/manager.tsx',
		placement: {
			kind: 'route',
			path: '/packages',
			title: 'Plugin packages',
			icon: 'cloud-upload',
			navigation: { label: 'Packages' },
			order: 80,
		},
	}),
})

export type {
	PackageRegistryCandidate,
	PackageRegistrySearch,
	PackageRegistryInspection,
	LocalPackageLocation,
	PackageManagerWorkbenchApi,
} from './contracts.ts'
export type { PackageDocument, LocalPackageDependency } from './package-document.ts'
