import { plugin, defineHostApplication, fromEnv, type HostApplicationFactory } from '@pluxel/host'
import { PlaywrightPlugin } from '@pluxel/plugin-playwright'
import { InvoicePlugin } from '@pluxel/plugin-invoice'
import { InvoiceConsumer } from './consumer.ts'

const application: HostApplicationFactory = defineHostApplication((startup) => ({
	coreConfig: { vault: { backend: 'bindings' } },
	plugins: [
		plugin(PlaywrightPlugin, {
			config: { endpoint: fromEnv('BROWSER_ENDPOINT') },
		}),
		plugin(InvoicePlugin, {
			config: {
				vlm: {
					endpoint: startup.env.INVOICE_VLM_ENDPOINT,
					model: startup.env.INVOICE_VLM_MODEL,
					credentialKey: 'primary',
				},
				captchaAttempts: 1,
			},
			vault: { primary: fromEnv('INVOICE_VLM_CREDENTIAL', { format: 'json' }) },
		}),
		plugin(InvoiceConsumer, { autoStart: true }),
	],
}))

export default application
