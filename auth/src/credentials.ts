import * as v from 'valibot'
import { VaultError, type VaultKvHandle, type VaultStorageApi } from '@pluxel/core/vault'
import { normalizeUsername, parsePasswordRecord, type PasswordRecord } from './password.ts'
import { parseTotpRecord, type TotpRecord } from './totp.ts'

export const ACCOUNT_KEY = 'management-account-v1'
export const OIDC_SECRET_KEY = 'oidc-client-secret-v1'

export type LocalAccountRecord = Readonly<{
	version: 1
	type: 'local-account'
	username: string
	normalizedUsername: string
	password: PasswordRecord
	totp?: TotpRecord
}>

type OidcSecretRecord = Readonly<{
	version: 1
	type: 'oidc-client-secret'
	secret: string
}>

function parseAccount(value: unknown): LocalAccountRecord | undefined {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
	const record = value as Record<string, unknown>
	const password = parsePasswordRecord(record.password)
	const totp = record.totp === undefined ? undefined : parseTotpRecord(record.totp)
	if (
		record.version !== 1 ||
		record.type !== 'local-account' ||
		typeof record.username !== 'string' ||
		record.username.length === 0 ||
		record.username.length > 64 ||
		typeof record.normalizedUsername !== 'string' ||
		record.normalizedUsername.length === 0 ||
		record.normalizedUsername.length > 64 ||
		normalizeUsername(record.username) !== record.normalizedUsername ||
		!password ||
		(record.totp !== undefined && !totp)
	) {
		return undefined
	}
	return Object.freeze({
		version: 1,
		type: 'local-account',
		username: record.username,
		normalizedUsername: record.normalizedUsername,
		password,
		...(totp ? { totp } : {}),
	})
}

export const AuthVaultSchema = v.object({
	[ACCOUNT_KEY]: v.optional(
		v.pipe(
			v.object({
				version: v.literal(1),
				type: v.literal('local-account'),
				username: v.string(),
				normalizedUsername: v.string(),
				password: v.variant('algorithm', [
					v.object({
						algorithm: v.literal('pbkdf2-sha256'),
						iterations: v.number(),
						salt: v.string(),
						hash: v.string(),
					}),
					v.object({
						algorithm: v.literal('scrypt'),
						n: v.number(),
						r: v.number(),
						p: v.number(),
						keyLength: v.number(),
						salt: v.string(),
						hash: v.string(),
					}),
				]),
				totp: v.optional(
					v.object({
						algorithm: v.literal('sha1'),
						digits: v.literal(6),
						period: v.literal(30),
						secret: v.string(),
						lastAcceptedCounter: v.number(),
					}),
				),
			}),
			v.check((value) => parseAccount(value) !== undefined, 'Invalid local account record'),
		),
	),
	[OIDC_SECRET_KEY]: v.optional(
		v.object({
			version: v.literal(1),
			type: v.literal('oidc-client-secret'),
			secret: v.pipe(v.string(), v.minLength(1), v.maxLength(4096)),
		}),
	),
})

export class CredentialStore {
	private readonly kv: VaultKvHandle

	constructor(vault: Pick<VaultStorageApi, 'kv'>) {
		this.kv = vault.kv()
	}

	async watch(listener: () => Promise<void>): Promise<() => void> {
		const subscriptions = await Promise.all([
			this.kv.watch(ACCOUNT_KEY, listener),
			this.kv.watch(OIDC_SECRET_KEY, listener),
		])
		try {
			await listener()
		} catch (error) {
			for (const subscription of subscriptions) subscription.dispose()
			throw error
		}
		return () => {
			for (const subscription of subscriptions) subscription.dispose()
		}
	}

	async loadAccount(): Promise<{ account?: LocalAccountRecord; invalid: boolean }> {
		try {
			const { value } = await this.kv.read(ACCOUNT_KEY, AuthVaultSchema.entries[ACCOUNT_KEY])
			return value ? { account: value, invalid: false } : { invalid: false }
		} catch (error) {
			if (error instanceof VaultError && error.code === 'VALIDATION_FAILED')
				return { invalid: true }
			throw error
		}
	}

	async saveAccount(account: LocalAccountRecord): Promise<void> {
		await this.kv.set(ACCOUNT_KEY, account)
	}

	async loadOidcSecret(): Promise<{ secret?: string; invalid: boolean }> {
		try {
			const { value } = await this.kv.read(
				OIDC_SECRET_KEY,
				AuthVaultSchema.entries[OIDC_SECRET_KEY],
			)
			return value ? { secret: value.secret, invalid: false } : { invalid: false }
		} catch (error) {
			if (error instanceof VaultError && error.code === 'VALIDATION_FAILED')
				return { invalid: true }
			throw error
		}
	}

	async saveOidcSecret(secret: string): Promise<void> {
		if (secret.length === 0 || secret.length > 4_096) throw new TypeError('Invalid OIDC secret')
		await this.kv.set(OIDC_SECRET_KEY, {
			version: 1,
			type: 'oidc-client-secret',
			secret,
		} satisfies OidcSecretRecord)
	}
}
