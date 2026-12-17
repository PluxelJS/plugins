import { definePluginRef } from '@pluxel/core'
import { workbench } from '@pluxel/workbench'
import type { AuthPlugin } from './index.ts'
import type { AuthSetupApi } from './workbench-contracts.ts'

const AuthRef = definePluginRef<AuthPlugin>()

export type {
	AuthCredentialSetupMode,
	AuthOidcSecretSetupInput,
	AuthPasswordSetupInput,
	AuthSetupApi,
	AuthSetupFailure,
	AuthSetupFailureCode,
	AuthSetupMode,
	AuthSetupMutationResult,
	AuthSetupSnapshot,
	AuthTotpConfirmationInput,
	AuthTotpEnrollment,
	AuthTotpEnrollmentResult,
} from './workbench-contracts.ts'

export const AuthWorkbench = workbench.define({
	owner: AuthRef,
	moduleUrl: import.meta.url,
	entries: {
		setup: workbench.view<AuthSetupApi>({
			renderer: './ui/setup.tsx',
			placement: {
				kind: 'route',
				path: '/auth/setup',
				title: 'Authentication setup',
				icon: 'shield-lock',
				navigation: { label: 'Authentication' },
				order: 10,
			},
		}),
	},
})
