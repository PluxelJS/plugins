import { BasePlugin, Plugin } from '@pluxel/core'
import { Result } from '@pluxel/core/better-result'
import { obj, Type } from '@pluxel/commands/typebox'
import { Commands } from '@pluxel/services/commands'
import { createContext, definePerm, Perm } from '@pluxel/services/permissions'

export const channel = definePerm.scope('discord.channel', BigInt)
const guild = definePerm.scope('discord.guild', BigInt)
const subject = definePerm.subject('discord', BigInt)
const projectScope = definePerm.scope('report.project', String)
const actions = definePerm.actions({
	export: {
		action: 'report.export-details',
		description: 'Export report details',
		defaultEffect: 'deny',
	},
})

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
	private readonly project = this.perm.registerScope(projectScope)
	private readonly actions = this.perm.registerActions(actions)

	constructor(private readonly store: ReportStore) {
		super()
	}

	protected override init() {
		this.ctx.service(Commands).register({
			name: 'report.export',
			description: 'Export the details for a project',
			input: obj({ project: Type.String() }),
			output: Type.Array(Type.String()),
			execute: async ({ project }, { permissionContext, signal }) => {
				if (signal !== permissionContext.signal) throw new Error('Command identity signal mismatch')
				const exported = await this.exportDetails(project, permissionContext)
				return exported.isErr()
					? Result.err(
							exported.error.code === 'FORBIDDEN'
								? exported.error
								: {
										code: 'REJECTED',
										reason: exported.error.code,
										message: 'Project was not found',
									},
						)
					: Result.ok([...exported.value])
			},
		})
	}

	async exportDetails(project: string, context: Perm.Context) {
		if (!(await this.perm.can(this.actions.export, context.with(this.project, project)))) {
			return Result.err({ code: 'FORBIDDEN', message: 'Report export denied' } as const)
		}
		const details = this.store.readDetails(project)
		return details === undefined
			? Result.err({ code: 'PROJECT_NOT_FOUND' } as const)
			: Result.ok(details)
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
	private readonly perm = this.ctx.service(Perm)
	private readonly channel = this.perm.registerScope(channel)
	private readonly guild = this.perm.registerScope(guild)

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
