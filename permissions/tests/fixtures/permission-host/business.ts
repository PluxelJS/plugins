import { BasePlugin, Plugin } from '@pluxel/core'
import { Result, TaggedError } from '@pluxel/core/better-result'
import { ForbiddenError } from '@pluxel/commands'
import { obj, Type } from '@pluxel/commands/typebox'
import { Commands, defineCommands } from '@pluxel/services/commands'
import { createContext, definePerm, Perm, permContext } from '@pluxel/services/permissions'

const subject = definePerm.subject('discord', BigInt)

export class ProjectNotFound extends TaggedError('ProjectNotFound')<{
	readonly project: string
	readonly message: string
}> {}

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
	private readonly registered = this.perm.register(reportPerms)
	private readonly project = this.registered.scopes['report.project']
	private readonly actions = this.registered.actions

	constructor(private readonly store: ReportStore) {
		super()
	}

	protected override init() {
		this.ctx
			.service(Commands)
			.register(reportCommands['report.export'], ({ project }, ctx) =>
				this.exportDetails(project, ctx.caller),
			)
	}

	async exportDetails(project: string, caller: Perm.Context) {
		const allowed = await this.perm.can(
			this.actions['report.export-details'],
			caller.with(this.project, project),
		)
		if (!allowed) return Result.err(new ForbiddenError({ message: 'Permission denied' }))
		const details = this.store.readDetails(project)
		if (details === undefined)
			return Result.err(new ProjectNotFound({ project, message: 'Project was not found' }))
		return Result.ok(details)
	}
}

export const reportCommands = defineCommands.plugin(Reports, {
	'report.export': {
		description: 'Export the details for a project',
		input: obj({ project: Type.String() }),
		output: Type.Array(Type.String()),
		context: { caller: permContext },
		errors: [ProjectNotFound],
	},
})

export const reportPerms = definePerm.plugin(Reports, {
	scopes: {
		'report.project': { type: String },
	},
	actions: {
		'report.export-details': {
			description: 'Export report details',
			defaultEffect: 'deny',
			scopes: ['report.project'],
		},
	},
})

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
	private readonly perm = this.ctx.service(Perm)
	private readonly registered = this.perm.register(entrypointPerms).scopes
	private readonly channel = this.registered['discord.channel']
	private readonly guild = this.registered['discord.guild']

	constructor(private readonly reports: Reports) {
		super()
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
		return createContext(subjectKey, {
			scopes: [
				[this.guild, 1n],
				[this.channel, channelId],
			],
			signal,
		})
	}
}

const entrypointPerms = definePerm.plugin(Entrypoints, {
	scopes: {
		'discord.channel': { type: BigInt },
		'discord.guild': { type: BigInt },
	},
})
