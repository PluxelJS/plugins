import { BasePlugin, Plugin } from '@pluxel/core'
import { fromSecret, plugin } from '@pluxel/host'
import { createTestHost } from '@pluxel/test'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const s3Mock = vi.hoisted(() => {
	const clients: Array<Record<string, any>> = []
	const configs: Array<Record<string, any>> = []
	return { clients, configs }
})

vi.mock('s3mini', () => ({
	S3mini: class {
		getObject = vi.fn()
		putObject = vi.fn()

		constructor(config: Record<string, unknown>) {
			s3Mock.configs.push(config)
			s3Mock.clients.push(this)
		}
	},
}))

import { S3, S3NotRunningError, S3Plugin } from '../src/index.ts'
import { DocumentsPlugin } from './fixtures/result-consumer.ts'

@Plugin()
class S3Consumer extends BasePlugin {
	constructor(readonly s3: S3) {
		super()
	}
}

@Plugin()
class S3ConsumerA extends BasePlugin {
	constructor(readonly s3: S3) {
		super()
	}
}

@Plugin()
class S3ConsumerB extends BasePlugin {
	constructor(readonly s3: S3) {
		super()
	}
}

beforeEach(() => {
	s3Mock.clients.length = 0
	s3Mock.configs.length = 0
	vi.unstubAllGlobals()
})

describe('S3Plugin remote backend', () => {
	it('demonstrates object absence as a Result without swallowing IO or permission failures', async () => {
		await using host = await createTestHost()
		await host.start(S3Plugin.nodeAddress(), { initialConfig: remoteConfig({ type: 'anonymous' }) })
		const documents = await host.start(DocumentsPlugin.nodeAddress())
		const client = s3Mock.clients.at(-1)!
		client.getObject.mockResolvedValueOnce('').mockResolvedValueOnce(null)
		const empty = await documents.read('empty')
		expect(empty.unwrap()).toBe('')
		const missing = await documents.read('missing')
		expect(missing.isErr()).toBe(true)
		if (missing.isOk()) throw new Error('Expected a missing document')
		expect(missing.error).toMatchObject({ _tag: 'DocumentNotFound', id: 'missing' })
		const denied = new Error('AccessDenied')
		client.getObject.mockRejectedValueOnce(denied)
		await expect(documents.read('private')).rejects.toBe(denied)
		await host.stop(S3Plugin.nodeAddress())
		await expect(documents.read('stopped')).rejects.toThrow(Error)
	})

	it('exposes a real anonymous s3mini client from the same configurable provider', async () => {
		await withRemoteS3(async (s3, client, config) => {
			expect(s3.bucket().client).toBe(client)
			expect(config).toMatchObject({
				accessKeyId: '',
				secretAccessKey: '',
				endpoint: 'https://bucket.s3.example.com',
				region: 'auto',
				requestSizeInBytes: 4 * 1024 * 1024,
				requestAbortTimeout: 30_000,
				minPartSize: 8 * 1024 * 1024,
			})
			client.putObject.mockResolvedValue(new Response(null, { status: 200 }))
			await s3.bucket().client.putObject('native/key', 'body')
			expect(client.putObject).toHaveBeenCalledWith('native/key', 'body')
		})
	})

	it('hot adopts rotated access keys through the config patch and clears a single bucket', async () => {
		await using host = await createTestHost({
			plugins: [
				plugin(S3Plugin, {
					configMode: 'saved-first',
					config: {
						buckets: {
							default: remoteBucket(
								{
									type: 'accessKey',
									accessKeyId: fromSecret('access-id'),
									secretAccessKey: fromSecret('secret-value'),
								},
								'https://bucket.s3.example.com',
							),
						},
					},
				}),
			],
		})
		await host.start([S3Plugin.nodeAddress(), S3Consumer.nodeAddress()])
		const handle = host.require(S3Consumer.nodeAddress()).s3.bucket()
		const previous = handle.client
		expect(s3Mock.configs.at(-1)).toMatchObject({
			accessKeyId: 'access-id',
			secretAccessKey: 'secret-value',
		})
		await expect(
			host.config.patch(S3Plugin.nodeAddress(), {
				set: {
					buckets: {
						default: {
							backend: {
								credentials: {
									accessKeyId: 'rotated-id',
									secretAccessKey: 'rotated-secret',
								},
							},
						},
					},
				},
			}),
		).resolves.toMatchObject({ ok: true, application: 'applied' })
		expect(handle.client).not.toBe(previous)
		expect(s3Mock.configs.at(-1)).toMatchObject({
			accessKeyId: 'rotated-id',
			secretAccessKey: 'rotated-secret',
		})
		await host.config.patch(S3Plugin.nodeAddress(), {
			remove: [
				['buckets', 'default', 'backend', 'credentials', 'accessKeyId'],
				['buckets', 'default', 'backend', 'credentials', 'secretAccessKey'],
			],
		})
		expect(s3Mock.configs.at(-1)).toMatchObject({
			accessKeyId: 'access-id',
			secretAccessKey: 'secret-value',
		})
	})

	it('selects named buckets and withdraws only the stopped caller’s handle', async () => {
		{
			await using host = await createTestHost()

			await host.start(S3Plugin.nodeAddress(), {
				initialConfig: {
					buckets: {
						east: remoteBucket({ type: 'anonymous' }, 'https://east-bucket.s3.example.com'),
						west: remoteBucket({ type: 'anonymous' }, 'https://west-bucket.s3.example.com'),
					},
				},
			})
			await host.start([S3ConsumerA.nodeAddress(), S3ConsumerB.nodeAddress()])
			const eastCapability = host.require(S3ConsumerA.nodeAddress()).s3.bucket('east')
			const westCapability = host.require(S3ConsumerB.nodeAddress()).s3.bucket('west')
			const eastClient = eastCapability.client
			const westClient = westCapability.client
			expect(eastClient).not.toBe(westClient)
			expect(host.require(S3ConsumerA.nodeAddress()).s3.bucketIds()).toEqual(['east', 'west'])
			expect(() => host.require(S3ConsumerA.nodeAddress()).s3.bucket('missing')).toThrowError(
				expect.objectContaining({ code: 'S3_BUCKET_NOT_FOUND' }),
			)
			expect(s3Mock.configs.map((config) => config.endpoint).sort()).toEqual([
				'https://east-bucket.s3.example.com',
				'https://west-bucket.s3.example.com',
			])
			await host.stop(S3ConsumerA.nodeAddress())
			expect(() => eastCapability.client).toThrow('Plugin owner stopped')
			expect(westCapability.client).toBe(westClient)
		}
	})

	it('isolates a bucket with missing credentials from a healthy bucket', async () => {
		await using host = await createTestHost()
		await host.start(S3Plugin.nodeAddress(), {
			initialConfig: {
				buckets: {
					broken: remoteBucket({ type: 'accessKey' }, 'https://broken.example'),
					healthy: remoteBucket({ type: 'anonymous' }, 'https://healthy.example'),
				},
			},
		})
		const consumer = await host.start(S3Consumer.nodeAddress())
		expect(consumer.s3.bucketIds()).toEqual(['broken', 'healthy'])
		expect(() => consumer.s3.bucket('broken')).toThrow(expect.objectContaining({ code: 'error' }))
		expect(consumer.s3.bucket('healthy').client).toBe(s3Mock.clients.at(-1))
	})

	it('aborts s3mini fetches and revokes the capability when the provider stops', async () => {
		const fetchMock = vi.fn(
			(_input: unknown, init?: RequestInit) =>
				new Promise<Response>((_resolve, reject) => {
					init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), {
						once: true,
					})
				}),
		)
		vi.stubGlobal('fetch', fetchMock)

		{
			await using host = await createTestHost()

			await host.start(S3Plugin.nodeAddress(), {
				initialConfig: remoteConfig({ type: 'anonymous' }),
			})
			await host.start(S3Consumer.nodeAddress())
			const capability = host.require(S3Consumer.nodeAddress()).s3
			const client = s3Mock.clients.at(-1)!
			const config = s3Mock.configs.at(-1)!
			client.getObject.mockImplementation(() => config.fetch('https://bucket/key', {}))
			const bucket = capability.bucket()
			const pending = bucket.client.getObject('key')
			await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())

			await host.stop(S3Plugin.nodeAddress())
			await expect(pending).rejects.toBeInstanceOf(S3NotRunningError)
			expect(() => bucket.client).toThrow('Plugin owner stopped')
		}
	})
})

function remoteConfig(credentials: { type: 'anonymous' }) {
	return {
		buckets: { default: remoteBucket(credentials, 'https://bucket.s3.example.com') },
	}
}

function remoteBucket<const C extends { type: 'anonymous' | 'accessKey' }>(
	credentials: C,
	endpoint: string,
) {
	return {
		backend: {
			type: 'remote' as const,
			endpoint,
			region: 'auto',
			credentials,
			requestSizeInBytes: 4 * 1024 * 1024,
			requestAbortTimeout: 30_000,
			minPartSize: 8 * 1024 * 1024,
		},
	}
}

async function withRemoteS3(
	run: (s3: S3, client: Record<string, any>, config: Record<string, any>) => void | Promise<void>,
): Promise<void> {
	{
		await using host = await createTestHost()

		await host.start(S3Plugin.nodeAddress(), {
			initialConfig: remoteConfig({ type: 'anonymous' }),
		})
		await host.start(S3Consumer.nodeAddress())
		await run(
			host.require(S3Consumer.nodeAddress()).s3,
			s3Mock.clients.at(-1)!,
			s3Mock.configs.at(-1)!,
		)
	}
}
