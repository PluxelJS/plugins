import type { PluginStatusSnapshot } from '@pluxel/services/management/client'
import type { WorkbenchShellFacade } from '@pluxel/workbench/react'

type PackagePlugin = Readonly<{
	address: PluginStatusSnapshot['address']
	route: string
	label: string
	running: boolean
	status: string
}>

export type PackageUsage = Readonly<{ name: string; plugins: readonly PackagePlugin[] }>

/** Group reported nodes by their declared npm identity. A host observation has no installed version. */
export async function readPackageUsage({
	management,
}: Pick<WorkbenchShellFacade, 'management'>): Promise<readonly PackageUsage[] | null> {
	if (!management) return null
	const catalog = await management.catalog.snapshot()
	const packages = new Map<string, PackagePlugin[]>()
	for (const {
		address,
		route,
		label,
		lifecycleState,
		availability,
		activationReason,
	} of catalog.plugins) {
		const { entry } = address.definition
		if (entry.kind === 'source-entry') continue
		const running = lifecycleState === 'running'
		let status = running ? 'Running' : 'Stopped'
		if (availability === 'unavailable') status += ' · Unavailable'
		if (running && activationReason === 'dependency') status += ' · Dependency'
		const plugin = { address, route, label: label.text, running, status }
		const group = packages.get(entry.packageName)
		if (group) group.push(plugin)
		else packages.set(entry.packageName, [plugin])
	}
	return Array.from(packages, ([name, plugins]) => ({ name, plugins })).sort((a, b) =>
		a.name.localeCompare(b.name),
	)
}
