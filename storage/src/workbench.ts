import { definePluginRef } from '@pluxel/core'
import * as f from 'valibot-form'
import * as v from 'valibot'
import { workbench } from '@pluxel/workbench'
import type { S3Plugin } from './s3.ts'
import { isS3BucketId } from './validation.ts'

const S3Ref = definePluginRef<S3Plugin>()

const BucketId = v.pipe(
	v.string(),
	v.check(isS3BucketId, 'Enter a valid bucket ID'),
	f.formMeta({ title: 'Bucket ID' }),
)
const S3OperationsStatus = v.object({
	buckets: v.pipe(
		v.array(
			v.object({
				id: BucketId,
				backend: v.nullable(v.picklist(['local', 'remote-anonymous', 'remote-access-key'])),
				state: v.picklist(['starting', 'ready', 'degraded', 'disabled', 'error']),
				message: v.nullable(v.string()),
			}),
		),
		v.maxLength(64),
		f.formMeta({ title: 'Buckets' }),
	),
})

const RetryBucketInput = v.object({ bucketId: BucketId })

export type S3OperationsStatus = v.InferOutput<typeof S3OperationsStatus>

export const S3Workbench = workbench.define({
	owner: S3Ref,
	moduleUrl: import.meta.url,
	entries: {
		buckets: workbench.content({
			document: './workbench-buckets.md',
			slots: {
				status: workbench.data(S3OperationsStatus),
				retry: workbench.action({
					label: 'Retry a bucket',
					input: RetryBucketInput,
				}),
			},
			placement: {
				kind: 'route',
				path: '/storage/s3',
				title: 'S3 buckets',
				icon: 'cloud-upload',
				navigation: { label: 'S3 buckets' },
				order: 70,
			},
		}),
	},
})
