import { createTestHost } from '@pluxel/test'
import { elysia } from '@pluxel/services/elysia'
import { expect, it } from 'vitest'
import { S3Plugin } from '../src/index.ts'
import { S3Workbench } from '../src/workbench.ts'

it('projects isolated bucket health and retries an unavailable bucket through the operations tab', async () => {
	await using host = await createTestHost({ workbench: true, services: [elysia()] })
	const owner = S3Plugin.nodeAddress()
	await host.start(owner, {
		initialConfig: {
			buckets: {
				assets: {
					backend: {
						type: 'remote',
						endpoint: 'https://bucket.s3.example.com',
						credentials: { type: 'accessKey' },
					},
				},
			},
		},
	})
	using opened = await host.workbench.open({
		target: owner,
		entry: S3Workbench.buckets,
		principal: { provider: 'local', subject: 'operator' },
		location: '/storage/s3',
	})
	await expect(opened.root.subscribeDto(() => {})).resolves.toMatchObject({
		ok: true,
		data: { status: { buckets: [{ id: 'assets', state: 'error' }] } },
	})
	await expect(opened.root.runDto('retry', { bucketId: 'assets' })).resolves.toMatchObject({
		action: { ok: false },
	})
	await expect(
		host.config.patch(owner, {
			set: {
				buckets: {
					assets: {
						backend: {
							credentials: { accessKeyId: 'key-id', secretAccessKey: 'credential-value' },
						},
					},
				},
			},
		}),
	).resolves.toMatchObject({ ok: true, application: 'applied' })
	const result = await opened.root.runDto('retry', { bucketId: 'assets' })
	expect(result).toMatchObject({
		action: { ok: true },
		data: { data: { status: { buckets: [{ id: 'assets', state: 'ready' }] } } },
	})
	expect(JSON.stringify(result)).not.toContain('credential-value')
})
