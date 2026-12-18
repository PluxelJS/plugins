# Pluxel 官方插件开发约束

修改官方插件前，先阅读本目录的 [`README.md`](README.md) 和对应包内的设计文档。

- 只使用 Pluxel 公开的插件作者 API。官方插件业务源码不得依赖框架的 `/internal` 入口，也不得在 Host 或服务中
  获得只服务于自身的特殊入口。白盒框架集成测试可以使用 `/internal/test`，普通作者测试使用公开 test host。
- 将官方插件视为跨插件组成、调用方归属、生命周期、配置、日志和可选 Workbench 集成的实践验证层与
  一致性验证层。
- Workbench 关闭时，业务能力仍必须完整运行。在 `workbench.define({ owner, moduleUrl: import.meta.url, entries })` 中声明固定入口，
  View 的 `renderer` 和 Content 的 `document` 路径相对定义模块，`placement.kind` 选择 route、tab 或 panel。
  要向其他 Plugin 提供可放置的 renderer 时声明 Attachment。
- 配置 schema 与 `this.$use.config()` 共用一份声明。Plugin 用 `declare static readonly $spec: typeof Config` 声明配置与静态规格（可分叉插件额外声明 `static readonly forkable = true`），运行期通过 `this.$use.config(Config)` 绑定，并在 `init(setup: PluginInit)` 中读取 `setup.signal` / `setup.optional` / `setup.attachTo` / `setup.onConfigUpdate`。环境和文件来源由 Host 声明。部署配置、业务保存状态与调用参数各有明确所有者，保存状态不得暗中绕过部署预算或策略。仅持久化操作需要的服务在该能力边界取得，基础能力不为可选编辑界面强制建立存储。修改这些边界时验证无 Workbench 的真实 Host 路径。
- Host 在一份 `pluxel.yaml` 中保存节点配置与部署策略。隔离测试需要关闭这份文档的 I/O 时，在 Host 顶层写 `document: 'session'`。在线修改后分别核对保存回执和运行代采用结果。[Host 部署配置](https://github.com/PluxelJS/pluxel/blob/main/docs/host/configuration.md#离线部署文件与在线采用)
- 操作已有实例使用 `vp exec pluxel agent run-script ./dev/task.ts --receipt-file task.receipt`。本地按项目和 profile 选择，同一目标有多个实例时加 `--instance ID`，远端用 `--endpoint`。查询或取消用 `agent get-script-result` 或 `agent cancel-script` 加原 `--receipt-file`。业务写入还需核对脚本返回的领域回执。[执行与恢复](https://github.com/PluxelJS/pluxel/blob/main/docs/development/scripts.md#保存和恢复-receipt)
- 包内问题优先在包内解决。只有当需求能够表达为可复用的跨插件不变量，而不是单个插件的实现捷径时，
  才提议修改 Pluxel core/runtime。
- Pluxel 作者 API 变化时，在同一变更中更新受影响的官方插件，使它们始终代表当前推荐写法。
- 设计失败契约时，先按 [Better Result 指南](https://github.com/PluxelJS/pluxel/blob/main/docs/plugin-development/better-result.md) 判断调用方如何恢复。
  调用方需要恢复分支时，可用 `@pluxel/core/better-result`；原生 SDK、miss、判定、回执和生命周期保留原契约。
  适用的官方插件须在用户指南和可执行 consumer 示例中展示错误分支与成功分支，并验证未知异常不会被误分类。
  不为演示增加平行 `tryXxx()` API，也不把 Result/Error 实例直接写入缓存或传输。
- 不发布占位 API。包仍标记为 private 且尚未实现时，保持源码入口为空，把尚未落地的决定记录在包内
  设计文档中。
