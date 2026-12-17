import { BasePlugin, Plugin } from '@pluxel/core'
import { Result } from '@pluxel/core/better-result'
import { Commands } from '@pluxel/commands/pluxel'
import {
	createPermContext,
	definePermissionSubject,
	ForbiddenError,
	Perm,
} from '@pluxel/services/permissions'
import { ProjectNotFound, reportCommands } from './commands.ts'
import { entrypointPerms, reportPerms } from './permissions.ts'

const subject = definePermissionSubject('discord', BigInt)

@Plugin()
export class ReportStore extends BasePlugin {
	private reads = 0
	readCount() {
		return this.reads
	}
	readDetails(project: string): readonly string[] | undefined {
		this.reads++
		return project === 'A' ? ['sensitive report line'] : undefined
	}
}

@Plugin()
export class Reports extends BasePlugin {
	private readonly perm = this.ctx.service(Perm)

	constructor(private readonly store: ReportStore) {
		super()
	}

	protected override init() {
		this.perm.register(reportPerms)
		this.ctx
			.service(Commands)
			.register(reportCommands.export, ({ project }, ctx) =>
				this.exportDetails(project, ctx.caller),
			)
	}

	async exportDetails(project: string, caller: Perm.Context) {
		const allowed = await this.perm.can(
			reportPerms.actions.export,
			caller.with(reportPerms.scopes.project, project),
		)
		if (!allowed) return Result.err(new ForbiddenError({ message: 'Permission denied' }))
		const details = this.store.readDetails(project)
		if (details === undefined)
			return Result.err(new ProjectNotFound({ project, message: 'Project was not found' }))
		return Result.ok(details)
	}
}

const authenticatedTestSessions = new Map([
	['session-user-42', 42n],
	['session-user-99', 99n],
])
const channelProjects = new Map([
	[7n, 'A'],
	[8n, 'A'],
])
const jobSubject = 'discord:42'

@Plugin()
export class Entrypoints extends BasePlugin {
	constructor(private readonly reports: Reports) {
		super()
	}

	protected override init() {
		this.ctx.service(Perm).register(entrypointPerms)
	}

	contextForSession(session: string, channelId: bigint, signal?: AbortSignal): Perm.Context {
		const userId = authenticatedTestSessions.get(session)
		if (userId === undefined) throw new Error('Unknown authentication session')
		return this.createIdentity(subject.key(userId), channelId, signal)
	}

	fromDiscord(session: string, channelId: bigint, signal?: AbortSignal) {
		return this.reports.exportDetails(
			this.projectForChannel(channelId),
			this.contextForSession(session, channelId, signal),
		)
	}

	fromJob(channelId: bigint, signal?: AbortSignal) {
		return this.reports.exportDetails(
			this.projectForChannel(channelId),
			this.createIdentity(jobSubject, channelId, signal),
		)
	}

	projectForChannel(channelId: bigint): string {
		const project = channelProjects.get(channelId)
		if (project === undefined) throw new Error('Channel is unbound')
		return project
	}

	private createIdentity(
		subjectKey: string,
		channelId: bigint,
		signal?: AbortSignal,
	): Perm.Context {
		return createPermContext(subjectKey, {
			scopes: [entrypointPerms.scopes.guild.of(1n), entrypointPerms.scopes.channel.of(channelId)],
			signal,
		})
	}
}
