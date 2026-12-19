import { definePluginRef } from '@pluxel/core'
import { defineCommandSpec, definePluginCommands } from '@pluxel/commands/pluxel'
import { Type } from '@pluxel/commands/typebox'
import { confirmationReceipt, installPlan, mutationReceipt } from './command-contracts.ts'
import { packageMutationLimit } from './contracts.ts'
import type { PackageManagerPlugin } from './index.ts'

const PackageManagerRef = definePluginRef<PackageManagerPlugin>()

const mutationInput = Type.Object({
	specs: Type.Array(Type.String({ minLength: 1, maxLength: 512 }), {
		minItems: 1,
		maxItems: packageMutationLimit,
	}),
})

export const packageManagerCommands = definePluginCommands(PackageManagerRef, {
	prepare: defineCommandSpec({
		title: 'Preview package changes',
		description:
			'Review exact plugin packages, affected Host nodes and their direct consumers before publishing.',
		keywords: ['dry run'],
		input: mutationInput,
		output: installPlan,
		annotations: { effect: 'read' },
	}),
	confirm: defineCommandSpec({
		title: 'Confirm package plan',
		description: 'Recheck the reviewed Host state and publish the prepared source entries.',
		keywords: ['apply plan'],
		input: Type.Object({ planId: Type.String({ minLength: 1, maxLength: 64 }) }),
		output: confirmationReceipt,
		annotations: { effect: 'write' },
	}),
	install: defineCommandSpec({
		title: 'Install plugin package',
		description: 'Install plugin packages into the managed dynamic source project.',
		keywords: ['add package'],
		input: mutationInput,
		output: mutationReceipt,
		annotations: { effect: 'write' },
	}),
	remove: defineCommandSpec({
		title: 'Remove plugin package',
		description: 'Remove plugin packages from the managed dynamic source project.',
		keywords: ['uninstall'],
		input: mutationInput,
		output: mutationReceipt,
		annotations: { effect: 'destructive' },
	}),
})
