import { BasePlugin, Plugin } from '@pluxel/core'
import { plugin, defineHostApplication, fromEnv, resolveHostApplication } from '@pluxel/host'
import { createResolvedHost } from '@pluxel/host/internal'
import { expect, it } from 'vitest'
import { Playwright, PlaywrightPlugin } from '@pluxel/plugin-playwright'

const observations: string[] = []

@Plugin()
export class ExternalBrowserSmoke extends BasePlugin {
	constructor(private readonly browser: Playwright) {
		super()
	}

	protected override async init() {
		const context = await this.browser.newContext()
		try {
			context.setDefaultTimeout(15_000)
			const page = await context.newPage()
			await page.setContent(
				'<!doctype html><title>Pluxel browser smoke</title><p id="result">owned context</p>',
			)
			observations.push(await page.title(), await page.locator('#result').innerText())
		} finally {
			await context.close()
		}
	}
}

it('uses two successive Pluxel generations without stopping the external browser', async () => {
	if (!process.env.PLUXEL_BROWSER_ENDPOINT) {
		throw new Error(
			'Set PLUXEL_BROWSER_ENDPOINT before running test:external; no browser is launched',
		)
	}
	observations.length = 0
	for (let run = 0; run < 2; run++) {
		const application = defineHostApplication(() => ({
			plugins: [
				plugin(PlaywrightPlugin, {
					config: { connectionKey: 'primary', protocol: fromEnv('BROWSER_PROTOCOL') },
					vault: { primary: fromEnv('BROWSER_CREDENTIAL', { format: 'json' }) },
				}),
				plugin(ExternalBrowserSmoke, {
					autoStart: true,
				}),
			],
			coreConfig: { vault: { backend: 'bindings' } },
		}))
		const resolved = await resolveHostApplication(application, {
			root: process.cwd(),
			mode: 'test',
			bindings: {},
			env: {
				BROWSER_PROTOCOL: process.env.PLUXEL_BROWSER_PROTOCOL ?? 'cdp',
				BROWSER_CREDENTIAL: JSON.stringify({
					endpoint: process.env.PLUXEL_BROWSER_ENDPOINT,
					headers: JSON.parse(process.env.PLUXEL_BROWSER_HEADERS ?? '{}'),
				}),
			},
		})
		const host = await createResolvedHost(resolved)
		try {
			await host.start()
			const status = await host.status()
			expect(status.summary.running).toBe(2)
		} finally {
			await host.close()
		}
	}
	expect(observations).toEqual([
		'Pluxel browser smoke',
		'owned context',
		'Pluxel browser smoke',
		'owned context',
	])
})
