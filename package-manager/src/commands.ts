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
		description:
			'Review exact plugin packages, affected Host nodes and their direct consumers before publishing.',
		annotations: { tags: ['准备安装插件', '安装预检', '预览安装影响', 'prepare install'] },
		input: mutationInput,
		output: installPlan,
	}),
	confirm: defineCommandSpec({
		description: 'Recheck the reviewed Host state and publish the prepared source entries.',
		annotations: { tags: ['确认安装插件', '确认发布', 'confirm install'] },
		input: Type.Object({ planId: Type.String({ minLength: 1, maxLength: 64 }) }),
		output: confirmationReceipt,
	}),
	install: defineCommandSpec({
		description: 'Install plugin packages into the managed dynamic source project.',
		annotations: { tags: ['安装插件', 'install plugin'] },
		input: mutationInput,
		output: mutationReceipt,
	}),
	remove: defineCommandSpec({
		description: 'Remove plugin packages from the managed dynamic source project.',
		annotations: { tags: ['卸载插件', '移除插件', 'uninstall'] },
		input: mutationInput,
		output: mutationReceipt,
	}),
})
