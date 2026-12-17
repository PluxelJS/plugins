import { createTestHost } from '@pluxel/test'
import { expect, it } from 'vitest'
import { S3Plugin } from '../src/index.ts'
import { S3Workbench } from '../src/workbench.ts'

it('projects isolated bucket health and retries an unavailable bucket through the operations tab', async () => {
	await using host = await createTestHost({ workbench: true })
	await host.start(S3Plugin, {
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
		target: S3Plugin,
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
		host.config.patch(S3Plugin, {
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
