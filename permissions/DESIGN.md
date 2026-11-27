# Permissions 官方插件设计

业务插件声明动作，应用提供外部主体键，Permissions 管理权限组与授权规则，并判断一次请求是否允许。Chatbot 可以把自己已经算出的 ID 交给它，HTTP 入口也可以为同一个 ID 检查同一项授权。两边都无需在 Permissions 创建用户。本包以工作区预览交付。应用装配、最短用法与管理配置见[权限管理](https://github.com/PluxelJS/pluxel/blob/main/docs/plugins/permissions.md)。

## 所有者与调用

| 事实                | 所有者与寿命                                                                                                                                                                                                                        |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 主体键 `subjectKey` | 应用提供稳定的非空字符串，按原值比较。认证、账号合并与删除由应用处理。若两个来源的 ID 空间相交，由应用选择带来源的键，如 `chatbot:42`。调用插件名不参与主体身份。                                                                   |
| 权限地址            | 由声明者的 `PluginDefinitionAddress` 和本地动作名组成。SQLite 的 definition 文本列使用 Core 导出的 `formatPluginDefinitionReference()`，读入用 `parsePluginDefinitionReference()`。同址重新声明沿用原授权，改地址创建新的授权对象。 |
| 动作声明            | 业务插件在 `init` 中通过 constructor 注入的 Permissions 声明动作及其默认效果。插件从调用方 Context 取得 owner，调用方只能在自己的 definition 下声明。                                                                               |
| 权限数据            | Permissions 节点持有组、成员关系、直接规则与组规则。两个入口共用同一个 Permissions 节点及同一个主体键，才共用策略。                                                                                                                 |
| 目标范围            | 入口根据可信业务事实传入可选的非空 `scopeKey`，例如项目键或已解析的生产 fork 地址。省略表示全局。键按相等匹配，租户、频道和资源关系由应用解释。                                                                                     |

例如，报表插件声明 `report.export`，默认拒绝。「审阅」组允许导出，「只读」组仅允许查看。管理者把 `chatbot:42` 在项目 A 加入「审阅」，在项目 B 加入「只读」。聊天和 HTTP 入口分别完成认证，将同一主体键和可信的项目键交给报表插件。两个入口都允许在 A 导出，在 B 拒绝导出。两个组可以复用于其他项目。第一次检查新主体键无须写入数据库。

普通项目授权只在加组时选择一次项目，组内规则直接复用。成员绑定限定「谁在哪里属于这个组」，规则上的可选范围限定「这条授权在哪里生效」。例如，让所有 operator 成员在 Telegram 禁止 `deployment.run`，一次设置组规则即可覆盖已有及后来加入的成员。若只需要一个人在 A 当审阅者，给他一条 A 的成员绑定即可。业务传入同一个目标键参与两项匹配。通用插件只支持精确相等，平台到频道的层级语义由调用方负责。[Chatbot 的平台规则用例](https://github.com/PluxelJS/chatbot/blob/3713aea3343a9f801a0e0432d2e59ab69453fd43/capabilities/access/tests/access.test.ts#L513-L541)

### 业务插件怎样调用

以下代码使用包根入口。应用需安装 SQLite 服务，并将报表插件绑定到选定的 Permissions 节点。声明在插件初始化时同步完成，省略 `defaultEffect` 表示 deny。声明方的 effects 自动撤回注册，业务方只保存本代的 `PermissionHandle`。它是只能由声明产生的不透明类型，运行时另行验证对象身份、owner 与代际。[官方插件约束](../AGENTS.md) · [Plugin 身份](https://github.com/PluxelJS/pluxel/blob/main/engineering/PLUGIN_IDENTITY.md) · [调用方归属](https://github.com/PluxelJS/pluxel/blob/main/engineering/CORE.md)

```ts
import { BasePlugin, Plugin } from '@pluxel/core'
import {
	Permissions,
	type PermissionHandle,
	type PermissionRequest,
} from '@pluxel/plugin-permissions'

@Plugin()
export class Reports extends BasePlugin {
	constructor(private readonly permissions: Permissions) {
		super()
	}

	private exportAction!: PermissionHandle

	protected override init() {
		this.exportAction = this.permissions.declare({ action: 'report.export' })
	}

	canExport(request: PermissionRequest & { readonly scopeKey: string }) {
		if (typeof request.scopeKey !== 'string') throw new TypeError('导出需要项目键 scopeKey')
		return this.permissions.check(this.exportAction, request)
	}
}
```

入口完成认证并解析目标项目后，用 `await reports.canExport({ subjectKey, scopeKey: projectKey })` 决定是否开始本次导出。`permissions.check(handle, request)` 始终返回 `Promise<boolean>`，热命中只求布尔值，冷查才读 SQLite。策略拒绝返回 false。非法输入、必需的存储读取失败和已撤回的 DI 调用保留异常。只有 true 才执行业务操作，展示权限的预检结果只供展示，实际执行入口在接纳本次操作前检查。

`PermissionRequest` 只读，包含必填的 `subjectKey: string`、可选的 `scopeKey?: string | undefined` 和 `signal?: AbortSignal | undefined`。省略或传 undefined 表示全局，显式空字符串和 null 均视为无效输入，防止项目键缺失时意外执行全局检查。要求项目的业务入口自行保证项目键已解析。检查请求仅接受上述字段，陌生字段报告 TypeError 并指出字段名。TS 对预声明变量允许额外属性，运行时需挡住如 `scope` 拼错后意外落入全局的请求。两个字符串使用具名字段，调用方可在同一请求中复用输入。方法进入时读取字段，跨 await 保留本次取得的键值。已取消的请求拒绝并保留 signal 的原因。冷查询中取消只结束该请求的等待，其他等待者仍可使用共享加载。热检查无需安装取消监听器。

### 管理者怎样修改策略

管理方法使用同一个 Permissions 节点上的稳定地址。可信部署脚本或已授权的产品入口负责调用。请求形状和 TypeScript 可见性都不能授予管理权。Workbench 接口由服务端认证、授权，并把本地结果投影为 DTO。[Workbench 权限管理](#workbench-权限管理) · [本地插件与 RPC 边界](https://github.com/PluxelJS/pluxel/blob/main/docs/plugin-development/contracts.md) · [Better Result](https://github.com/PluxelJS/pluxel/blob/main/docs/plugin-development/better-result.md)

| 管理任务       | 操作与完成语义                                                                                                                                                                                                                                                                                                                                                                    |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 读取或解释     | `listRules({ owner, cursor? })` 返回只读的一页 `items`、`policyRevision` 和 `nextCursor`（末页为 null）。游标属于同一查询，后续页的版本变化时从首页重读。`explain({ definition, action, subjectKey, scopeKey? })` 接受精确动作的稳定地址，按需返回裁决来源。                                                                                                                      |
| 设置或撤销规则 | `setRule({ owner, definition, pattern, scopeKey?, effect, expectedRevision })` 与 `revokeRule({ owner, definition, pattern, scopeKey?, expectedRevision })`。owner 用 `kind: 'group'` 携带 groupId，或用 `kind: 'subject'` 携带 subjectKey，两种标识互斥。definition 直接接受 Core 的 `PluginDefinitionAddress`。显式 deny 仍是一条规则，撤销该键才恢复继承。                     |
| 管理组         | `listGroups` 的页带 policyRevision。`createGroup({ name, parentGroupId?, rank?, expectedRevision })` 成功时也返回新 groupId。`updateGroup` 只改提供的字段，parentGroupId 省略保留、传 null 解除继承，rank 可显式设为 0。`deleteGroup({ groupId, expectedRevision })` 按下文的原子删组规则执行。                                                                                   |
| 调整成员       | `addGroupMember` 与 `removeGroupMember` 接受具名的 groupId、subjectKey、可选 scopeKey 和 expectedRevision。单次加减只提交一个绑定。`replaceSubjectGroups({ subjectKey, scopeKey?, groupIds, expectedRevision })` 原子替换该范围内的**显式绑定**，空数组清空该范围。同范围的 `listSubjectGroups` 分页返回直接绑定及 policyRevision，不能把一页或跨范围继承的结果当作完整替换输入。 |
| 退役主体键     | `clearSubjectPolicy({ subjectKey, expectedRevision })` 一次清理该主体在所有范围的直接规则与成员绑定。应用负责停用凭据，清理后按默认策略求值。                                                                                                                                                                                                                                     |

跨读取与编辑复用的 owner 可用 `satisfies PermissionRuleOwner` 校验。group 分支的 subjectKey 和 subject 分支的 groupId 分别声明为 `?: never`，预先存入变量的混合目标也会被类型拒绝。JS 调用和 RPC 解码同样检验判别字段与目标标识。

组规则编辑器默认全局，仅在管理者选择「限制这条规则的适用范围」时填写范围。已有局部规则始终显示并保留其原范围。为主体分配项目角色时，项目只出现在成员绑定。编辑器打开规则页时取得 `page = await permissions.listRules({ owner })`，保存时传入当时的 `page.policyRevision`。下例是管理方的本地函数，`Reports` 来自上面的报表插件。

```ts
import type { Permissions } from '@pluxel/plugin-permissions'
import { Reports } from './reports'

export async function allowGroupExport(
	permissions: Permissions,
	edit: { groupId: number; expectedRevision: number },
) {
	const saved = await permissions.setRule({
		owner: { kind: 'group', groupId: edit.groupId },
		definition: Reports.address(),
		pattern: 'report.export',
		effect: 'allow',
		expectedRevision: edit.expectedRevision,
	})
	if (saved.isErr()) {
		if (saved.error.code !== 'REVISION_CONFLICT') throw saved.error
		console.info('权限已变更，请重新读取组规则', saved.error.currentRevision)
		return
	}
	console.info('权限已生效', saved.value.policyRevision)
}
```

本地管理写入返回 `@pluxel/core/better-result` 的 Result。成功值含 `policyRevision`，表示持久化与本节点发布都已完成，可直接作为下一次编辑的期望版本。管理方法在排队前取得输入的只读快照，替换成员时复制并去重组 ID。JS 或外部数据形状非法时以 TypeError 指出字段。以下失败可由管理者恢复，其他存储或生命周期异常仍以原因为 cause 或原异常 reject。

| error.code          | 调用方的下一步                                                             |
| ------------------- | -------------------------------------------------------------------------- |
| `REVISION_CONFLICT` | 读取 `currentRevision`，重新打开编辑对象，确认意图后再写。                 |
| `INVALID_POLICY`    | 根据 `field` 与 `message` 改正策略，例如换父组成环或设定规则时动作已离线。 |
| `COMMIT_UNKNOWN`    | 写入已发出。待存储恢复后重读目标规则或绑定，核对是否生效。                 |

## 优先覆盖的实际用法

- **一次操作检查一个动作。** 现有 Chatbot 的聊天命令和 Discord 命令共用 `system.status.read`，默认拒绝。旧版预览插件则默认允许自动预览和代码预览，另设默认拒绝的 `auto.public`。这两种用法只需要读取本次执行涉及的动作，默认效果可逐动作声明。[状态命令](https://github.com/PluxelJS/chatbot/blob/3713aea3343a9f801a0e0432d2e59ab69453fd43/plugins/system-status/src/plugin.ts#L145-L167) · [旧版预览声明](https://github.com/ahdg6/chatbots/blob/72e06a5a1a6ef32f551c30c5a7d33826085fb0c4/plugins/chatbots/og-image/src/og-image.ts#L46-L49)
- **多人共用角色，按资源分配。** GitHub 按仓库给成员或团队分配角色，Kubernetes 的 RoleBinding 可以把可复用的 ClusterRole 绑定在一个 namespace。Pluxel 对应到两件可独立管理的事：组规则定义「审阅者可以做什么」，带 scope 的成员关系定义「谁在哪个项目是审阅者」。[GitHub 仓库角色](https://docs.github.com/en/organizations/managing-user-access-to-your-organizations-repositories/managing-repository-roles/repository-roles-for-an-organization) · [Kubernetes RoleBinding](https://kubernetes.io/docs/reference/access-authn-authz/rbac/#rolebinding-and-clusterrolebinding)
- **共享授权上有少量例外。** 一组允许导出，可以只对一个主体在项目 A 直接拒绝导出。撤销这条例外即恢复组授权。主体同时是多个组的成员时，由显式 rank 解决冲突。命中直接规则或首个给出结论的组后即可结束检查。

以上是从调用方与已有产品选出的设计用例。实际流量占比需在接入后测量。首版以单动作准入作为性能基线，活跃组的有效动作采用原生位图。

## 一次检查怎样产生唯一结果

1. 确认句柄来自本次调用的声明者与 Permissions 节点。伪造或跨 owner 使用句柄属于调用错误。已进入方法且句柄归属正确、注册已释放时判为拒绝。已撤回的 DI facade 保留框架的生命周期失败。
2. 在该主体的直接规则中取最佳匹配，遇到 allow 或 deny 即返回。内部的第三态 `unset` 表示本层没有意见。
3. 成员关系按「主体、组、范围」设定或撤销。合并全局和请求 scope 的成员关系，同组去重。请求未带 scope 时只取全局成员关系。按 `rank` 降序、稳定组 ID 升序依次检查适用组的有效规则。第一个非 unset 的组获胜，数据库行序和加组顺序不参与裁决。组 ID 使用稳定整数，一经删除不再分配给新组。
4. 本次请求没有适用的显式组时，第 3 步改用一个保留的默认组。有适用组而全部 unset 时，直接进入第 5 步。应用如需所有组共享一组基础授权，可显式继承该组。
5. 返回动作声明的默认效果，省略时为 deny。内部 unset 永远不会越过业务准入边界。

**同一层内先比动作，再比范围。** 候选只来自全局和请求的精确 scope。精确动作优先，然后是最长的末段通配前缀，最后是该 definition 的根通配 `*`。同一个动作模式同时命中两种范围时，精确 scope 胜出。请求未带 scope 时只看全局。每个「所有者、权限 definition、模式、范围」只有一条规则，设为 deny 会替换原来的 allow，撤销则删除这条规则，下次检查继续继承。

**组支持单父继承，主体可加入多组。** 从根到子组合规则，相同模式且相同范围由最近子组覆盖。继承完成后，按上面的匹配规则求值。父组的精确 deny 仍胜过子组的宽泛 allow。子组可以在相同键上显式改成 allow。rank 仅排列主体直接加入的组。建组、换父级与恢复存档均校验父组存在和无环。删除普通组在一次策略提交中清理本组规则与成员关系，将直接子组接到被删组的父级，并刷新受影响的继承结果。默认组有固定 ID，允许编辑规则，禁止删除。

**只有声明的精确动作可以执行。** 本地名以点分段，使用小写 ASCII 字母、数字、下划线和连字符，拒绝空段、大小写变换和嵌入式通配。精确授权要求动作在线。新增前缀授权要求该 definition 已声明至少一个匹配的后代。根通配只覆盖本 definition。通配表示当前及将来匹配的已声明动作。批量勾选当前目录则保存精确条目。撤销按持久键定位，插件卸载后仍能清理旧授权。相较旧版，前缀直接从目录推导，省去单独的 `declareStar`。本方案明确 `report.*` 仅匹配严格后代，动作 `report` 自身要单独匹配。

### 可直接转成回归的裁决表

除跨 definition 的用例外，表中动作由同一插件声明。省略范围表示全局，动作默认 deny。

| 输入或变更                                                                 | 结果与依据                                                                                     |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 父组允许 `report.*`，子组拒绝 `report.delete`，成员只加入子组              | `report.read` 允许，`report.delete` 拒绝。                                                     |
| 父组拒绝 `report.delete`，子组允许 `report.*`                              | 拒绝删除。子组在同一精确键设为 allow 后允许。                                                  |
| rank 20 的组拒绝 `report.*`，rank 10 的组允许 `report.export`              | 拒绝导出。排名靠前的组先命中。两组同 rank 时由较小 ID 决定。                                   |
| 上一行的主体另有直接 `allow report.export`，随后撤销                       | 先允许，撤销后恢复组拒绝。直接 deny 同样可以覆盖组 allow。                                     |
| 同一组在全局允许 `report.export`，在 A 拒绝 `report.*`                     | A 仍允许导出。再给 A 设置精确 `deny report.export`，A 拒绝、B 允许。                           |
| 默认组允许导出。新键没有成员关系，随后被加入一个空组                       | 先允许，后按声明默认拒绝。两次检查都不创建主体记录。                                           |
| 仅在 A 加入允许导出的审阅组，仅在 B 加入只允许查看的只读组。默认组允许查看 | A 可导出。B 拒绝导出。C 和无 scope 请求均用默认组，只能查看。                                  |
| 同一组在全局和 A 各绑定一次，撤销全局绑定，再撤销 A 绑定                   | 首次在 A 只检查该组一次。撤销全局绑定后该组仍适用于 A，其他范围不再适用。再次撤销后 A 也回退。 |
| 组允许根通配。另一 definition 有同名动作，本 definition 后来新增动作       | 另一 definition 独立判定。新动作在成功声明后被本组通配覆盖。                                   |

管理端的 `explain` 与编译器共用优先级定义。同一版本和有效请求下，`check` 的值须等于 `explain` 给出的 `effect === 'allow'`。测试另用朴素解释器独立判对错。[旧版继承、覆盖、同 rank、离线撤销与 namespace 回归](https://github.com/ahdg6/chatbots/blob/72e06a5a1a6ef32f551c30c5a7d33826085fb0c4/plugins/chatbots/bot-suite/src/permissions/test/permissions.runtime.test.ts)

## Workbench 权限管理

每个 Permissions 节点可发布一个「权限」管理文档。在本插件的 `workbench.define(import.meta.url, …)` 中声明 `placement.kind: 'route'` 和路径 `/permissions`，通过可选的 `WorkbenchRef` 发布。每次打开为当前节点和已认证管理者创建独立 RPC target，服务端按该管理者的权限分开校验查阅与修改。被测试的 subjectKey 只是输入。页面关闭时释放本次打开的资源，Workbench 关闭时脚本和业务插件仍能使用领域方法。[Workbench View](https://github.com/PluxelJS/pluxel/blob/main/docs/workbench/view.md) · [节点、管理者与打开寿命](https://github.com/PluxelJS/pluxel/blob/main/engineering/WORKBENCH.md#definition-与-publication)

### 输入一个权限，查到来源

管理员输入外部主体键、精确动作字符串和可选范围，然后点击「测试权限」。例如在报表 definition 下测试 `chatbot:42`、`report.export`、`project:A`。输入框支持粘贴动作名，也可以按插件筛选或搜索目录。同名动作按 definition 分行，要求选定声明者。已知 definition 时允许手输当前未声明的动作以诊断拼写或停用问题。`report.*` 是可编辑的规则模式，测试时提示选择一个具体动作。单次提交只调用一次现有 `explain({ definition, action, subjectKey, scopeKey? })`。测试使用当前已提交策略，可查询陌生主体，零业务执行、零主体建档、零策略写入。

结果显示 `effect`、`policyRevision`、`catalogRevision` 与判定来源。在同一快照中，按实际求值顺序给出主体覆盖、适用组及回退步骤。组命中同时显示主体加入的组、绑定范围、rank、实际持有规则的组与继承路径、匹配模式和规则范围。默认组参与时标明自动回退。命中后短路，后续组标为「未检查」。大量组只返回有界的步骤摘要，截断时标明省略，胜出规则始终完整。声明默认值说明由哪个动作提供；查无活动声明显示「当前未声明，拒绝」，存储故障显示查询失败。仅 `explain` 构造这些信息。[LuckPerms permission check](https://github.com/LuckPerms/wiki/blob/master/pages/Permission-Commands.md) · [Chatbot 模拟器](https://github.com/PluxelJS/chatbot/blob/3713aea3343a9f801a0e0432d2e59ab69453fd43/capabilities/access/src/ui/policy-simulator.tsx)

解释结果用可判别的来源区分主体规则、组规则、声明默认和当前未声明。规则命中返回完整的持久键（owner、definition、pattern、可选 scopeKey），页面可直接传给规则编辑器。组规则的 owner 指向实际持有规则的祖先或本组，成员绑定范围单列。来源为声明默认或未声明时，界面只显示对应操作。前端无需解析解释文案来定位编辑对象。

例如「审阅」组全局允许 `report.*`，其子组「项目审阅」rank 为 20，主体在 A 加入子组，并在 A 有一条直接 `deny report.export`。

| 操作                               | 管理者看到的结果                                                                                                                                   |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| 在 A 测试                          | **拒绝**。来源是主体自己的精确规则，规则范围 A。可直接打开该主体的这条规则。                                                                       |
| 撤销该例外，保存后用原输入复测     | **允许**。绑定来自 A 的「项目审阅」，命中的规则由父组「审阅」提供，模式为 `report.*`，规则范围为全局。可打开父组原规则，也可只给当前主体设置例外。 |
| 改测 B，无适用组，默认组也没有规则 | **拒绝**。来源是 `report.export` 的声明默认值。它由业务插件维护，页面提供新建授权入口。                                                            |

查询结果保留本次提交的输入与版本。输入切换或版本变化时标明上次测试的对象，迟到响应不得覆盖后来提交的请求。跳到来源编辑保留测试条件，保存后可一键复测，比较前后效果与来源。草稿只展示待改差异。LuckPerms 的 Verbose 用于观察真实发生的调用；本次首版提供按需解释，常规 `check` 不采集逐次轨迹。[Chatbot 交互回归](https://github.com/PluxelJS/chatbot/blob/3713aea3343a9f801a0e0432d2e59ab69453fd43/capabilities/access/tests/access-ui.test.tsx) · [LuckPerms Verbose](https://luckperms.net/wiki/Verbose)

### 从来源修改权限

| 工作区   | 可以完成的操作                                                                                                                                                                                                                                            |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 动作目录 | 按插件和动作搜索。用 `listActions({ definition?, query?, cursor? })` 分页列出活动精确动作、稳定 definition 和声明默认值，包括从未获授权的动作。页携带 catalogRevision，目录变化后重新取页。可带入测试或规则编辑器。持久规则列表另行保留可撤销的离线授权。 |
| 主体     | 直接输入外部键，分开显示指定范围的直接例外、显式绑定和本次适用的全局组。可设 allow/deny、撤销例外、加减成员或原子换组。在主体页能清理其全部策略并明确显示跨范围影响。                                                                                     |
| 权限组   | 创建、改名、调 rank、换父组、编辑规则和管理成员。用 `listGroupMembers({ groupId, cursor? })` 走反向索引分页显示外部键及绑定范围。继承的规则指向真实来源。删除前展示子组重接与成员绑定清理的影响；默认组保留。                                             |

规则编辑器支持按 definition、动作前缀、allow/deny、范围筛选。在同一主体或组内可暂存新增、修改和撤销，逐条还原草稿。批选当前列表保存所选的精确条目，新增通配时明确提示也会覆盖将来声明的后代。整批保存使用 `applyRuleChanges({ owner, changes, expectedRevision })`，每项是具名的 set（含 effect）或 revoke（仅规则键）；规则键由 definition、pattern、可选 scopeKey 组成。草稿按规则键保留最终意图，提交重复键报出对应输入项。版本匹配且全部变更有效时同一事务结算，一次发布；全无变化沿用原版本。冲突或校验失败保留草稿供对照修正，确认回滚时整批无改动，提交未知时恢复后重读。单条 `setRule`、`revokeRule` 与编辑器复用同一写入逻辑。[旧 Chatbot 批量规则编辑](https://github.com/ahdg6/chatbots/blob/72e06a5a1a6ef32f551c30c5a7d33826085fb0c4/plugins/chatbots/bot-suite/src/ui/features/permissions/page.tsx)

## 启停、持久化与撤权

同一 definition 的多个 fork 共享动作地址，各自持有本 generation 的注册。同址声明语义一致时共享目录条目，默认效果冲突时拒绝新声明。同一 owner 重复相同声明复用句柄。每个 owner 单独在 effects 登记清理。在线目录只来自活注册。最后一个注册释放或进程重启后，按主体或组列出的持久规则仍可审阅和撤销。精确规则可显示目标已离线，通配规则保留模式本身。没有规则的历史声明无需另建永久目录。查询指定 fork 的业务必须经过该 fork 的注册，目标范围从实际目标取得。

`check` 通过声明方保留的公开依赖 facade 进入，并校验句柄与注册归属。关闭声明方或 Permissions 任一代的 admission 后，旧调用无法再通过。一份普通返回对象上的闭包或延迟到 effects drain 的布尔标记均不足以提供这一保证。Part 的清理只释放自己的注册。新代声明同名动作获得新句柄，依据稳定地址继续采用策略。失败的初始化也释放已登记的注册。已获准并开始的业务操作由原业务 owner 结算，撤权约束此后的新检查。[依赖 facade 与撤回](https://github.com/PluxelJS/pluxel/blob/main/engineering/PROVIDER_WITHDRAWAL_AUDIT.md) · [generation 生命周期](https://github.com/PluxelJS/pluxel/blob/main/engineering/CORE_LIFECYCLE_SEMANTICS.md)

### SQLite 与索引

首版选用 `@pluxel/services/sqlite` 的 `Sqlite` 服务。Permissions 在初始化时通过 `await this.ctx.service(Sqlite).use(PermissionsDatabase)` 取得本节点的 handle，借用 `handle.run(db => …)` 读写 Drizzle 表。逻辑规则、成员关系和 `policyRevision` 持久化在同一库中，每次变更与 revision 用 `db.batch()` 原子提交。本地 libSQL 支持交互式事务，D1 支持预先确定语句的原子 batch。首版由同一个活动 Permissions 节点负责一份策略库的全部裁决与修改。独立进程或 Worker isolate 即使共用 SQLite/D1、只有一个写者，各自的热缓存仍可见不同策略。要求立即撤权的部署须把读写路由到同一权威节点。SQLite 服务提供存储与事务，跨节点缓存一致性另行评估。[SQLite 服务契约](https://github.com/PluxelJS/pluxel/blob/main/docs/plugin-development/database.md#sqlite)

Pluxel 当前托管的 TinyBase 将一个节点的 Tables 和 Values 整体恢复、按 JSON 快照保存，默认每份完整快照预算为 8 MiB。权限库需要按主体点查、按组分页和单行撤权。成员与授权留在 SQLite，用索引定位，进程内仅保留活跃数据。外部 ID 直接作为键，查询没有建档副作用。[TinyBase 快照与预算](https://github.com/PluxelJS/pluxel/blob/main/engineering/TINYBASE.md#快照与预算)

| 持久数据       | 查询与索引                                                                                                                                                                                                                                                                                                                             |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 组与成员       | 组表用 `INTEGER PRIMARY KEY AUTOINCREMENT` 分配已提交后不复用的 ID，组名可改，rank 默认为 0。默认组及初始 revision 随首次迁移写入，按固定 ID 定位。成员表以 `(subjectKey, scopeKey, groupId)` 为主键，另建 `(groupId, subjectKey, scopeKey)` 索引供组内分页列成员绑定与删组。[SQLite ID 分配规则](https://www.sqlite.org/autoinc.html) |
| 主体与组的授权 | 两张规则表分别以主体键或组 ID 开头，其后为 `(definitionKey, scopeKey, pattern)`，共同组成唯一键，effect 作为值。pattern 保存可审阅的精确名或通配名。                                                                                                                                                                                   |
| 作用域与版本   | SQLite 只存 `scopeKey TEXT NOT NULL COLLATE BINARY`。省略范围在存储边界编码为 `''`，精确范围以原值写入，读取全局行时恢复为省略。主体规则、组规则、成员绑定和查询共用此转换。主体键与范围键接收良构 Unicode，按原值比较，拒绝 NUL，避免本地 SQLite 驱动读回截断。持久 revision 与业务变更同批提交。                                     |

启动在 SQLite 一批内取得新的写入代、策略版本和组拓扑，校验父组关系。写入代独立于策略版本，由本节点持有。预期策略版本和写入代都匹配时才允许改事实。成员、主体直接规则及组规则按需加载。冷查成员用主键前缀点查该主体的全局与当前范围，至多两个索引区间。主体即使在一万个项目获授角色，检查项目 A 也只读取全局和 A 的绑定。直接规则查询只取本 definition、全局或当前 scope、句柄候选模式的行。缺少多个组程序时合并所需组和祖先的相关查询，避免逐成员或逐角色往返。索引和约束保护持久键，读取非法数据时报告不可用，离线动作的规则则照常保留。

策略写入在本节点串行结算。队列中校验编辑者看到的 revision、组关系和输入，为受影响的索引准备替换项，再将变更与新 revision 一起持久化。成功后同步发布已准备的索引才回报成功。已确认回滚的写入保留原策略和 revision。若存储无法确认提交结果，作废本地策略视图和缓存。重新取得写入代和已提交快照后才恢复裁决。即便 D1 的旧批次在响应丢失后才抵达，只要新写入代已生效，旧批次就无法再改事实。重启取得新写入代时也会拒绝迟到的旧批次。单独推进写入代无需改变策略版本。写入成功后，同一节点的下一次检查必须采用新 revision。

同一次编辑以期望的 `policyRevision` 为前提。先检查版本，过期则报告冲突并返回当前 revision 供重新读取。版本匹配时，重复设定同值、重复加同一绑定、撤销不存在的规则都返回当前 revision，不重复写库或失效缓存。替换主体在 A 的角色集合、清除主体授权、删除并重接某个组，都须各自一次提交。换组期间的检查只能看到完整旧集合或完整新集合。提交回执丢失时先重读已生效状态再决定是否重试。

目录独立计版本。已接纳的授权写入期间若动作下线，持久授权随之离线。写成功时发布新 revision 并定向失效对应的成员、直接规则或组程序，普通成员调整保留无关组的编译结果。冷读将数据与持久 revision 在同一读批次取得。异步读取或编译完成后，先复核句柄、目录版本与策略版本，再返回或填缓存。版本跨越写入时，丢弃旧结果，待本节点的提交结算后按当前版本重取。否则迟到的一次读可能在撤权之后把旧 allow 填回缓存。`policyRevision` 用于写入冲突与在途校验。驻留缓存依据实际依赖定向失效，修改一个主体不会迫使其他主体在下一次检查重新读库。缓存未命中或存储不可用均不足以判为 unset。

## 执行成本与数据结构

**首版用两张 `Uint32Array` 表示一组的有效动作。** 每个 definition 在声明时为动作分配从零开始的本地编号，句柄保留编号和从精确名到根通配的候选规则键。两张位图分别记录 allow 和 deny，两位均为零表示该组 unset，继续检查下一组。编译器保证同一动作最多置一位。动作默认效果留到所有适用组都 unset 后处理。每个组保持独立，跨组合并 allow/deny 位会丢失 rank 优先级。

- **主体与成员。** 有界缓存先按原始 `subjectKey` 取主体条目，再在该条目内按 `scopeKey` 取已去重、排好序的适用组。应用已经取得的键可直接复用。请求入口校验主体键与范围键一次，后续组匹配复用本次范围；缓存查询使用独立字段，无需拼接复合字符串或先为外部键分配整数。主体直接规则按句柄的整数候选键查询，每个模式先试精确范围再试全局。无局部组规则时复用该组的全局位图。缓存命中省下 SQL、排序与编译，第一次传入的新字符串仍须计入输入校验和索引查找成本。经数据库确认的空结果也计入预算。
- **冷查与并发。** 已缓存的直接规则一旦得出结论即可返回。直接规则和成员都缺失时，在同一 SQLite 读批次取候选规则、适用成员和 revision。需要组规则时，再合并缺失组及其祖先的读取，按驱动绑定参数上限分批并复核版本。对于同代、同版本、同键的在途加载，多个请求共享一次读取或组编译。共享的是规则或位图，每个请求仍各自校验句柄并裁决。任务结束即移除在途条目，失败允许后续重试。首版无需额外缓存最终的「主体 × 项目 × 动作」布尔值。
- **编译与复用。** 按需读取组及祖先在该 definition、适用范围的完整规则，把继承、动作精确度、范围优先级结算到位图中。同一角色在一万个项目被分配，只要组和祖先只有全局规则，各项目都读同一对位图。有精确范围规则时，只为实际查询过的范围按需编译包含全局与局部胜者的位图。全组 unset 可共享空结果。仅取得单个动作的候选规则时，只能确认该动作的结果。预计超出本次编译预算时，只从 SQLite 读取该动作的候选模式，用当前版本规则求出本次裁决。
- **撤权与启停。** 改主体例外时按主体、definition 和影响的范围失效，覆盖之前查出的空结果。改全局规则会影响精确 scope 的回退。组或祖先新增一条项目规则时，原先复用全局位图的该项目也要失效。改精确成员绑定只失效该主体在该范围的组列表，全局绑定变动则失效该主体所有已缓存范围。改 rank 作废相关的驻留排序。改父组按子组邻接表失效后代，每批次合并同一组、definition、范围的重编工作。新动作按声明批次或按需编译，同一活动目录内同名动作可沿用编号，注册归属单独校验。旧编号不可转配给其他动作。最后一个 owner 离开时可释放整份索引与关联位图，新代通过稳定地址重新取得规则。解释按原始规则恢复来源。

所需数据全部命中时，设动作有 `D` 段，本次尝试 `R` 个组。主体覆盖至多查 `2 × (D + 1)` 个候选，每个组至多测两个位，总计 `O(D + R)` 次索引操作，零数据库 IO。冷读另计 SQLite 往返、成员排序及组编译。父组变更最坏可影响整棵组树。缓存按条目及内存预算逐出，编译成本与新旧位图并存的峰值内存单独验收。

若本地编号的位宽为 `A`（含空洞），每对位图的数据区为 `8 × ceil(A / 32)` 字节。64 个动作占 16 B，4,096 个占 1 KiB。估算总驻留量须乘以实际驻留的组、definition、规则范围组合，并计入数组对象与缓存索引。同一组的成员人数不会乘进来。

### Roaring Bitmap 的适用范围

首版只维护原生位图这一种编译表示。当某个 definition 的编号跨度大、有效位稀疏或成段，且普通位图已占据显著的内存预算时，重新评估 Roaring。另一个触发条件是已有调用方频繁对可复用的大集合求交、差、计数。Roaring 按整数分块，根据分布选择数组、位图或连续区间容器。[Roaring 格式规范](https://github.com/RoaringBitmap/RoaringFormatSpec)

下面三组固定输入可复验空间取舍。两列均合计 allow、deny 两份集合，分别取 `Uint32Array.byteLength` 与 `roaring-wasm@1.1.0` 执行 `optimize()` 后的 portable 序列化长度。

| 动作 ID 分布                                                           | 稠密数据区 | Roaring 编码 |
| ---------------------------------------------------------------------- | ---------: | -----------: |
| 位宽 4,096，偶数允许、奇数拒绝                                         |    1,024 B |      8,224 B |
| 位宽 1,048,576，每隔 16,384 位取一个 ID（从 777 开始），交替允许、拒绝 |  262,144 B |        400 B |
| 位宽 1,048,576，允许区间 `[10000, 30000)`，拒绝区间 `[900000, 920000)` |  262,144 B |         40 B |

这些数字只衡量编码体积。评估 WASM 时，单点 `has(id)` 与整批 `andCardinality(other)` 分开计时。后者一次调用可完成整次交集计数。按实际调用方式计入构建、跨边界复制、结果回传与对象释放，单列模块初始化和含 WASM 线性内存的常驻、峰值内存。[Roaring WASM 实现](https://github.com/SalvatorePreviti/roaring-wasm)

旧版的整数路径、最长前缀、共享组程序，以及按需解释都适用于这条执行路径。统一的异步入口同时覆盖热命中和冷读取，定向失效保证本节点的撤权可见性。单父继承使用子组邻接表即可定位受影响的组。`tree-label-planner` 的子树区间适用于持久层按范围查询后代，首版只在内存按父子关系传播失效，直接遍历受影响的子组即可。[旧版热路径与缓存回退](https://github.com/ahdg6/chatbots/blob/72e06a5a1a6ef32f551c30c5a7d33826085fb0c4/plugins/chatbots/bot-suite/src/permissions/service.ts) · [旧版声明编译](https://github.com/ahdg6/chatbots/blob/72e06a5a1a6ef32f551c30c5a7d33826085fb0c4/plugins/chatbots/bot-suite/src/permissions/registry.ts)

## 实现顺序与验收

内部参考匹配覆盖范围键编码、适用成员去重和单层裁决。位图使用相同输入与参考结果对照。应用入口使用托管 SQLite，在隔离 Host 中验证声明、加组、检查、撤权、重启与 Workbench 管理。[参考匹配实现](src/policy.ts) · [范围与优先级回归](tests/policy.test.ts)

公开入口按[库 API 设计规则](https://github.com/PluxelJS/pluxel/blob/main/.agents/rules/library-api-design.md)验收。用独立消费者从包根导入并编译上面的例子，检查带变量的请求、全局检查、项目必填、普通字符串冒充句柄、组与主体字段混用、编辑缺版本和错误分支缩小。隔离 Host 另验伪造或跨 owner 句柄，以及两个请求共用一次冷读时取消一方、另一方仍得到裁决。管理端验证分页期间版本变化、冲突后不继续写、未知提交后重读。业务和管理入口覆盖显式空串、null 与错拼字段的预声明变量。无效范围不得读写全局规则；省略范围只读全局，带 A 的检查只读全局与 A。将请求字段校验与 signal 处理计入端到端成本。位图、缓存、SQLite 句柄和内部编号都由插件持有。

隔离 Host 将一个消费者和一个 Permissions 节点装配到托管本地 SQLite，覆盖「声明 → 加组 → 检查 → 撤权 → 再检查 → 重启」。这一条贯穿公开 DI、存储和真实业务分支。原始规则求值和组位图复用同一组输入及期望结果。缓存容量、冷查并发度与编译预算以首批应用的动作数、适用组数、缓存命中率和实测内存定值。

1. **裁决等价。** 逐行执行裁决表。用独立扫描规则、沿父链求值的参考实现，与主体覆盖、组位图、冷查回退和 explain 对照。小规模穷举可取五种模式（`*`、`report.*`、`report.export.*`、`report`、`report.export`），在全局与 A 分别枚举 unset/allow/deny，共 59,049 份规则。对全局、A、B 检查父节点、精确叶、严格后代和未命中。覆盖位编号 0、31、32、63、64，验证 unset、高位 deny、跨字扩容与旧句柄失效。另用固定种子生成设定/撤销、换组、调 rank、换父级、增删动作的序列，每次变更后对照。加入换父成环、重复写、删除中间组、关闭插件后仍可撤销的用例。
2. **真实调用路径。** 在隔离 Host 中由两个消费者共享一个 Permissions 节点，用同一外部键从两个入口请求同一动作。覆盖未知键零写入、不同 definition 同名、多个 fork、禁用 Workbench、声明冲突、init 失败、检查句柄被缓存到 stop/drain 期间、同址重新声明。分别停止声明者和 Permissions，验证旧句柄永远不会借到新代。让真实业务分支分别收到 true、false 与读取异常，只有 true 能进入执行函数。
3. **提交可见性。** 两个携带同一 revision 的冲突改动至多一个生效，同值重试不增加版本。验证原子换组、清除主体覆盖及绑定、默认组回退和其他主体不受影响。注入落库失败、提交后重启。让取得旧授权的冷读和旧编译任务在撤权或 HMR 后才返回，分别验证返回值和缓存回填。成功撤权后的第一个新检查必须采用新规则。已回滚写入的后续检查和重启后存档须一致。另测存储返回提交状态未知，恢复前只能得到不可用。恢复后以新写入代和已提交版本判定，迟到的旧写入不可更改事实。
4. **结构成本。** 在十万条无关成员和授权上，用 `EXPLAIN QUERY PLAN` 验证主体点查、反向列成员、精确范围和全局规则查询使用对应索引。确认启动不枚举成员与主体规则，热检查零 IO，冷检查的 SQL 次数随批次而非每个组增长。仅含全局规则的角色分配到一万个项目时，每个 definition 只驻留一对组位图。超出编译或缓存预算时按当前规则完整判定。并发请求同一冷组时只触发一次相同版本的编译，失败后下一次可重试。新增全局前缀或首条项目规则后，旧的空结果和全局复用都须重新判定。修改主体例外触及零个无关组，修改父组时独立树的重编次数为零。
5. **性能基线。** 优先测一个 definition 有几十个动作、一次查一个动作的场景，分别覆盖默认效果、单组放行、两组冲突、命中主体例外和全 miss。主体即使拥有大量跨项目绑定，热查也只走本次已排序的适用组。报告热检查吞吐和 P50/P95/P99、首次组编译与冷读耗时、SQL 次数、宽子树撤权从提交到可见的耗时、HMR 批次构建耗时、峰值及稳定内存。端到端计时包含 DI 调用与主体查找，另列单个 matcher 的计时。若实际负载触发 Roaring 评估，同机同种子比较上面的三种分布，区分预先驻留与逐请求建表、计数与返回列表，验证结果一致并重复计时。
6. **Workbench 操作。** 从未授权动作的目录项进入测试，用同一外部键在项目 A、B 复现上表三次结果。由来源跳到正确的主体或父组，批量保存后复测，核对同版本的业务检查。另测同名动作、插件下线后的解释与撤销、成员反向分页、跨主体切换时迟到的响应、只读管理会话拒绝写入及两个文档的版本冲突。混合批次中一项失败时验证其他项未发布、草稿仍可修改。
