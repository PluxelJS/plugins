import { BasePlugin, definePluginRef, Plugin } from '@pluxel/core'
import { Result, TaggedError } from '@pluxel/core/better-result'
import { Type } from '@pluxel/commands/typebox'
import { Commands, defineCommandSpec, definePluginCommands } from '@pluxel/commands/pluxel'
import {
	createPermContext,
	definePluginPermissions,
	definePermissionSubject,
	ForbiddenError,
	Perm,
	permContext,
} from '@pluxel/services/permissions'

const subject = definePermissionSubject('discord', BigInt)

export class ProjectNotFound extends TaggedError('project_not_found')<{
	readonly project: string
	readonly message: string
}> {
	override readonly name = 'ProjectNotFound'
	readonly code = 'project_not_found'
}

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

const ReportsRef = definePluginRef<Reports>()
const EntrypointsRef = definePluginRef<Entrypoints>()

@Plugin()
export class Reports extends BasePlugin {
	static readonly perms = definePluginPermissions(ReportsRef, {
		scopes: { project: { type: String } },
		actions: {
			export: {
				description: 'Export report details',
				defaultEffect: 'deny',
				scopes: ['project'],
			},
		},
	})

	private readonly perm = this.ctx.service(Perm)

	constructor(private readonly store: ReportStore) {
		super()
	}

	protected override init() {
		this.perm.register(Reports.perms)
		this.ctx
			.service(Commands)
			.register(reportCommands.export, ({ project }, ctx) =>
				this.exportDetails(project, ctx.caller),
			)
	}

	async exportDetails(project: string, caller: Perm.Context) {
		const allowed = await this.perm.can(
			Reports.perms.actions.export,
			caller.with(Reports.perms.scopes.project, project),
		)
		if (!allowed) return Result.err(new ForbiddenError({ message: 'Permission denied' }))
		const details = this.store.readDetails(project)
		if (details === undefined)
			return Result.err(new ProjectNotFound({ project, message: 'Project was not found' }))
		return Result.ok(details)
	}
}

export const reportCommands = definePluginCommands(ReportsRef, {
	export: defineCommandSpec({
		description: 'Export the details for a project',
		input: Type.Object({ project: Type.String() }),
		output: Type.Array(Type.String()),
		context: { caller: permContext },
		errors: [ProjectNotFound],
		annotations: { effect: 'read' },
	}),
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
	static readonly perms = definePluginPermissions(EntrypointsRef, {
		scopes: {
			channel: { type: BigInt },
			guild: { type: BigInt },
		},
	})

	constructor(private readonly reports: Reports) {
		super()
	}

	protected override init() {
		this.ctx.service(Perm).register(Entrypoints.perms)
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
			scopes: [
				Entrypoints.perms.scopes.guild.of(1n),
				Entrypoints.perms.scopes.channel.of(channelId),
			],
			signal,
		})
	}
}
