# 官方 Permissions 提供方

每个 Host root 持有权限目录及引擎插槽。官方 `PermissionsPlugin` 节点接入默认 provider 模式，持有 SQLite 策略、缓存、写入恢复和管理入口。可信入口构造主体与维度，业务插件登记动作并在受保护操作前调用 `Perm`。公开调用见[权限指南](https://github.com/PluxelJS/pluxel/blob/main/docs/plugins/permissions.md)。

## 裁决、继承与有效期

1. Host 权限服务验证静态动作、调用者代际和事件取消，使用已提交的动作描述调用就绪引擎。
2. `superSubjects` 中的主体获得许可。
3. 主体直接规则先裁决。
4. 显式角色（含通过静态 DAG 继承激活的祖先角色）按等级降序裁决，同等级的角色共用一层。无等级角色（`rank: null`）在显式 rank 0 层参与规则裁决且不抬高职级。
5. 常驻基础组 `BASE_ROLE_ID = 1` 裁决。
6. 动作的 `defaultEffect` 决定未表态的位。

组继承采用静态全局 DAG（`permission_role_parents`）。启动与恢复时从权威记录计算传递祖先 `roleAncestors`，遇到继承环或缺失的父角色即拒绝加载。变更继承边或删除角色时，提交前用显式栈按深度优先顺序检查环，父角色的祖先列表完成后再归并到子角色。成环错误指向新增环路边的 `changes[i].parents`。工作台按当前草稿一次收集子角色和后代，筛除会成环的父角色候选。提交时由引擎校验最终继承图。

侧栏仅在角色继承树视图下构造树行。每条可见父子边都显示一次，同一角色只在首次出现时继续展开后代。仅看已改会先筛选角色，失去可见父角色的节点成为根。名称与备注搜索只过滤展示行，保留其原有层级。

[编译器](src/compiler.ts)构建主体的 `MembershipIndex` 时，将每条直接成员绑定展开到该角色和所有祖先，沿用原选择器与有效期。裁决直接查询展开后的索引。`referencedRoleIds` 同时记录直接角色和祖先，供缓存失效时使用。

官方实例保存 `slot.provide(runtime)` 返回的 `PermissionEngine.Decisions`，用它实现管理方的 `can(address, context)` 与 `access(context)`。该入口绑定本代引擎，Host 把 `{ definition, action }` 解析到已提交目录。有效视图对离线地址判为 `false`，请求取消传播原始原因，策略、目录、运行代或有效期失效后的视图判定抛 `stale_view`。预演放行当前有效动作，管理方通过插件的 `explain` 取得真实策略原因。

引擎的 `cached.can` 和 `cached.access` 使用当前驻留的策略快照、已编译的主体与角色索引。单动作检查只要求足以裁决该动作的索引。显式角色已经表态时可以跳过基础组和较低等级。更高等级的缺失索引可改变结果，同级的缺失索引可推翻允许，两者都需要冷读。超级主体和预演模式的 `access` 直接返回无期限放行视图，不触发冷读；其他常规视图绑定仍需全部适用角色。缺少必要索引或尚未就绪时，引擎返回 `undefined`，Host 把完整的取消信号交给常规读取。两条路径共用裁决和视图绑定逻辑，冷读通过队列、写入栅栏和版本检查装载策略。

同一个 Owner、规范化 Selector 和到期时间构成一个桶。桶内按精确动作、最长点分割前缀、全通配的顺序选出每位的规则。同层多个桶发生冲突时拒绝胜出。高层给出的结果锁定对应权限位。角色绑定和角色授权各自校验 Scope。

对一个角色，适用的成员绑定取最晚有效期。视图 `expiresAt` 取激活角色的合并有效期和命中授权桶有效期的最早值。若胜出层只含临时拒绝，`explain().decision.until` 取这些拒绝的最晚有效期。每条角色拒绝的有效期由该角色合并有效期和授权有效期的较早值决定。永久拒绝省略 `until`。到达截止时间即失效。

`getSubjectRoleSummary` 返回有效角色（继承激活的角色带 `inheritedFromRoleId`）、最高的非空角色等级和按需计算的等级比较结果。整数 0 提供实际等级，`null` 表示无等级。超级主体比较先于数值等级，同级双方均未占优。

## 内核与缓存

| 模块                                                                       | 职责                                                                                                                                            |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| [catalog](src/catalog.ts) 和 [scope](src/scope.ts)                         | 以已提交 Host 动作 ordinal 建稠密槽位表、默认位和范围条件（冷路径元数据 `label / description / scopes` 不进裁决槽位），重上线自动复用原 ordinal |
| [compiler](src/compiler.ts) 和 [CompactMask](src/compact-mask.ts)          | 有效授权桶、继承展平后的成员索引、锚点和固定形状的位容器                                                                                        |
| [evaluator](src/evaluator.ts)                                              | 源绑定、单权限位短路、按 word 归并、视图双槽缓存及等级比较                                                                                      |
| [runtime](src/runtime.ts) 和 [owner-cache](src/owner-cache.ts)             | 发布、恢复、读写栅栏、角色快照与祖先表、共享缓存预算和有界读取                                                                                  |
| [policy-input](src/policy-input.ts) 和 [policy-store](src/policy-store.ts) | 统一原子变更集校验、确定性 `next_role_id` 分配、DAG 无环检查、SQL 批次、Writer Epoch、聚合读与分页清理                                          |
| [inspection](src/inspection.ts)                                            | 权威记录解释、继承来源标注（`inheritedFromRoleId`）、`getOwnerPolicy` 展开和显式全量权限归并                                                    |

Owner 以全局永久、单键永久、带锚点的复合或临时记录、全局临时记录四个入口索引。成员索引采用相同路径。索引通过 Scope ordinal 直接查找 posting。锚点选择每个 term 中最大原子频率最低的 term，平手比较候选数和 Scope ordinal。一个锚点的所有候选值均进入 posting。每个 posting 只保留剩余 Scope 条件和期限。最多四个候选用数组比较，更多候选用 `Set`。

可信会话、事件或作业以 `createPermContext(subjectKey, options?)` 构造原生身份。维度条目由静态 `scope.of(value)` 构造。上下文可在多个 Host 中复用，各自的已提交目录将定义映射为本地序号，按自己的策略裁决。命令入口通过 `permContext.of(context)` 传入可信上下文，Host 每次合成调用、身份、期限和插件停止信号。业务方法用该上下文附加资源维度，通过 `Perm.can` 或 `Perm.access` 完成裁决后访问资源。提供方通过 Scope 表读取原生维度值，为缓存之外的超大 Owner 查询才将事件编码为 DTO。永久授权和绑定可跳过时钟读取。主体直授已经裁决时，单动作检查立即返回。需要角色裁决时，按最高有效裁决等级归并该级的授权与拒绝。事件视图按等级绑定授权，单独永久角色可复用编译好的全局授权层，仅为包含期限的层保存期限数组。角色摘要按需构造并冻结角色投影。比较两个主体时，在同一次有效性检查中采用两个绑定较早的截止时间。

位容器按非零 word 数和跨度采用空值、对象内联、连续交错数组或有序稀疏数组。稠密条件为 `2 * span <= 3 * count`。小稀疏采用线性查找，其余二分。归并时分别保留允许位、拒绝位和已裁决位。事件视图同步复用同一策略版本。Host 检查运行代、目录与截止时间并验证批量动作，提供方报告策略发布是否仍然有效。视图通过动作 `ordinal` 直接 O(1) 定位槽位与位偏移；没有适用授权层时直接采用动作的默认许可，导出完整位图时复制默认位。存在授权层时提供方优先内联缓存前两个 word，跨更多 word 时按 word 序号延迟建稠密数组缓存。

每个节点的缓存默认保留最多 4,096 个 Owner，估算预算 64 MiB。主体 LRU 与角色 Map 共用两个限额。进入新主体时优先淘汰最久未用的主体。角色装载可以先腾出一个旧角色的位置，给最近使用的主体保留空间。角色按装载顺序淘汰，优先保留基础组。计费包含 Owner 基础开销、共享位容器、TypedArray 和索引条目及字符串。超过 2,000 条有效记录、2 MiB 估算大小或节点预算的 Owner 以哨兵表示。请求读取当前 Context 命中的记录并临时编译。单次 `can()` 加入动作定义和模式过滤。复杂 Selector 在 SQL 校验全部条件，随后仍进入同一编译管线。告警按节点节流。

新增动作时保留已解析且全部为精确动作的 Owner。包含通配或尚未解析的规则会重新编译。owner 停止时关闭接纳，Host 提交时更新公开目录。离线 Scope 记录整体不可匹配，保留在原始记录和解释中。注册新键时驱逐有离线 Scope 标记的编译物。

## 数据、并发与原子批次

初始迁移保存稳定的角色、继承边、授权和成员 ID，并创建基础组 `role_id = 1`。`policy_state.next_role_id` 在串行写入队列内为 `create-role` 分配确定性主键，使单次 `db.batch([...])`（兼容 libSQL 与 Cloudflare D1）可在同一原子批次内新建多个角色（按 `ref` 引用）、建立角色间继承边、原地更新或撤销规则（`update-grant` / `update-membership`）并写入成员绑定，末尾原子递增 `revision` 与 `next_role_id`。

角色等级、非空备注与基础组保护由 API 与 SQLite CHECK / 触发器共同校验。`permission_role_parents` 外键级联删除，成员外键级联，角色删除在同批次显式清理多态授权。列表按权威记录分页，游标绑定节点代际、查询参数及对应版本。`listPolicySubjects` 通过索引 keyset 分页列出已有策略的主体；`getWorkspaceOverview` 与 `getOwnerPolicy` 为管理端提供聚合只读视图。按范围查看和清理使用单键单值的冗余列和部分索引。按 ID 可以撤销复合范围及离线记录。

持久化和管理面共用 `PermissionScopeSelectorDto` 对象数组。键及候选文本分别按字典序排列并去重。空数组用空摘要，其他 Selector 对规范 JSON 的 UTF-8 字节做同步 SHA-256。整数和大整数经 codec 编码为文本。权威表保存动作与范围名称，运行期 ordinal 随节点构建。

写入先在串行队列检查预期版本。调用方传入的 `signal` 在排队等待期间可立即取消并跳过数据库批次，批次一旦开始则等待提交完成以保留真实回执。D1 每条语句保留 100 参数内的余量，一个编辑用单次原子批次提交。每条写语句，包括末尾递增 revision，均匹配当前 revision 与 writer epoch。

授权和成员编辑复用已发布的角色表和祖先索引。角色变更按需浅拷贝角色表，只替换有改动的不可变条目。重命名、改备注和改等级沿用祖先索引。提交确认后同步发布版本、角色表和祖先索引，驱逐变动的 Owner，并按 `referencedRoleIds` 一次清除受角色删除或继承变更影响的主体缓存。无变化批次沿用原版本。

写入期间，已足以裁决的缓存来源可同步读取稳定版本。需要碰库的读取等待栅栏，醒来重新绑定。冷读按 Owner、policy revision、catalog revision 和 write sequence 合并，并在发布缓存前再次核对。每节点最多 32 个并发持久化读取，读队列、共享装载订阅者和栅栏合计 1,024 个等待位置，写队列 128。取消会释放当前调用的等待，其他订阅者可继续共享冷加载。

提交结果未知时立即失效视图、清空 Owner 缓存并进入 `not_ready`。恢复通过新 epoch 废除迟到写批次并读取权威角色、继承边与 revision，成功后重新接纳请求。启动先预留 Host 引擎插槽，再激活 SQLite writer epoch。停止时 Host 关闭接纳，释放预留并取消本代在途裁决，运行时等待已经开始的 I/O 收束。新的已接纳引擎在 Host 提交后提供裁决。

## Workbench 管理面

管理页面和其他插件提供的策略操作共用 `PermissionsPlugin.workbenchAccess(principal)`。传入 Workbench 认证的 `principal`，按 `provider` 和 `subject` 精确匹配，写入名单优先。省略 `workbench` 时已认证主体可写，显式空配置拒绝全部主体。查询自身不加载 RPC Target。其他插件在管理操作入口按 `none`、`read`、`write` 做服务端授权。

Workbench 使用固定发布声明（[workbench.ts](src/workbench.ts) 与 [workbench-target.ts](src/workbench-target.ts)）。可选服务存在且打开页面时加载 RPC Target。会话绑定取消、语言偏好和读写权限。模拟测试通过 `explainDto` 解释所选动作。角色、继承、授权与成员编辑由 `applyChangesDto` 一次提交，清理主体、清理范围和清除到期记录各自返回独立回执。授权目标使用 `target: { definition, pattern }`，精确范围使用 `{ scopeId, value }`。RPC Target 解析 `scopeId`，将资源传入本地的 `listByScope({ scope })` 或 `clearScopePolicy({ scope, expectedRevision })`。本地 `scope` 由目录统一解析为规范资源，接受静态条目和已编码的资源。

动作名和通配符语法由 `@pluxel/services/permissions` 的 `parsePermissionActionName` 与 `parsePermissionActionPattern` 校验。管理页面、候选查询与策略写入共用这两个入口，插件负责模式展开、索引与匹配。

页面文案由包内的 inlang 词条生成。消息格式和编辑器匹配模块从本包开发依赖加载，以便 Vite 更新时离线校验输入并复用编译结果。动作、维度与候选查询透传会话语言，候选源按主体或 `scopeId` 精确路由（`definePermissionScopeCandidates` 返回原生维度值并由目录 codec 编码校验）且支持 `Disposable` 注销。切换语言时，已选候选用原查询重新读取展示文本并按规范身份匹配，表单和草稿继续使用原主体键或资源值。

前端（[src/ui/](src/ui)）采用主从暂存编辑器架构：

- **查询层（[manager.scope.ts](src/ui/manager.scope.ts)）**：`workspaceOverviewDto` 返回角色与维度，`ownerPolicyDto` 返回选中对象的策略。主体、授权和角色成员按页读取。`allActionsQuery` 按语言缓存动作目录供本地检索。
- **不可变暂存引擎（[staging.ts](src/ui/staging.ts)）**：跨角色与主体暂存新建角色（确定性 `ref`）、改名/改备注/批量拖拽重排 Rank、继承边变更、规则与成员绑定的新增/原地修改/撤销，支持单条还原、Diff 预览并编译为一次原子 `applyChangesDto` 提交；提交失败（如 `revision_conflict`）保留草稿。
- **主从编辑与矩阵视图**：左侧实体导航（[sidebar.tsx](src/ui/sidebar.tsx)）支持按 Rank 拖拽重排与继承树视图、角色计数及候选搜索主体；右侧主编辑区（[entity-editor.tsx](src/ui/entity-editor.tsx)、[grant-table.tsx](src/ui/grant-table.tsx)、[quick-add-bar.tsx](src/ui/quick-add-bar.tsx)）提供行内效果/情境/有效期编辑、批量工具条、继承规则覆写与底部常驻多选快捷添加条（支持锁定情境）；多组矩阵（[matrix-view.tsx](src/ui/matrix-view.tsx)）与暂存草稿共享状态；模拟测试（[explain-drawer.tsx](src/ui/explain-drawer.tsx)）与范围维护（[maintenance-drawer.tsx](src/ui/maintenance-drawer.tsx)）以右侧滑出抽屉呈现。

## 验证入口

内核测试将位图裁决（含多级 DAG 继承）与按名称扫描的结果对照。存储和 Host 测试覆盖写入、原子批次、继承与环检测、隔离、到期与恢复，交付用例在 modules 和 standalone 中验证业务方法、作业和静态命令使用同一身份裁决。[内核 Oracle](tests/engine.test.ts) · [SQLite 和 D1](tests/storage.test.ts) · [隔离 Host](tests/permissions.test.ts) · [应用制品](tests/host-delivery.test.ts) · [Workbench RPC](tests/workbench.test.ts) · [Workbench UI 与暂存引擎](tests/workbench-ui.test.tsx)

从工作区根目录运行 `vp run @pluxel/plugin-permissions#bench`。Vitest 用 Tinybench 测量静态动作、管理地址、目录发布和策略内核。`PERMISSION_BENCH` 以 ns/op 输出，`checkMany(16)` 的一次操作包含整批 16 项。[基准用例](bench)
