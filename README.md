# 官方插件维护

官方插件通过 Pluxel 的公开作者 API 装配。插件按领域组织，框架和服务包的配套入口由 Pluxel 主仓维护。
领域子目录只做分类，不引入聚合插件或隐式 catalog。

- 选择、安装、配置插件：[用户指南](https://github.com/PluxelJS/pluxel/blob/main/docs/plugins/index.md)。
- 修改实现：先读 [开发约束](AGENTS.md)，再读对应包的 `DESIGN.md`。
- 渲染插件的共同调度与资源规则：[执行架构](render/ARCHITECTURE.md)。
- [Permissions](permissions/README.md)提供类型化范围、角色等级、临时授权与 Workbench 解释。
- 框架集成验证使用 `projects/plugin-host`；独立产品的源码协作使用 [源码开发工具](https://github.com/PluxelJS/pluxel/blob/main/docs/development/tooling.md)。

官方插件同时验证公开作者模型：框架 API 变化时同步迁移受影响实现。包内问题先在包内解决；只有第三方 provider
也需要的跨插件不变量才进入框架。secret 不进入普通配置、日志或 Workbench DTO。

## 开发与发布

在 Pluxel checkout 中，本仓位于 `plugins/`。两仓遵循相同的[分支与合并约定](https://github.com/PluxelJS/pluxel/blob/main/CONTRIBUTING.md#分支与合并)。维护者可在插件仓 `development` 直接提交规则、文档和局部维护。需要独立评审时，从框架根目录执行以下命令创建主题分支。

```sh
git submodule update --init --recursive
git -C plugins fetch origin
git -C plugins switch --no-track -c feat/my-plugin origin/development
vp install --frozen-lockfile
vp run @pluxel/plugin-playwright#check-tests
```

[CI](.github/workflows/ci.yml) 在 PR、`development` 和 `main` 推送时调用主仓可复用 workflow，用固定的框架和 lockfile 执行 `plugins:ci`。本地可从框架根目录运行 `vp run --concurrency-limit=2 plugins:ci`。涉及 Typst 原生构建时，使用 `vp run verify`。修改依赖时，配套更新框架的 lockfile 和两个调用方的 `framework-ref`。

主仓用插件仓 `development` 上已验证的实际提交更新 `plugins` 指针并重新联调。两边都有 PR 时相互链接。稳定交付时先将对应插件提交合入本仓 `main`，再合入引用它的框架批次。

在本仓 `main` 上手动触发[发布](.github/workflows/publish.yml)，传入精确 npm 包名，由主仓 workflow 构建并发布该包。为每个公开包登记本仓的 `publish.yml` 为 npm Trusted Publisher。设置 `PLUXEL_MARKET_URL` 并完成市场登记后，发布 run 会显示市场回执。勾选 `wait-for-indexing` 可在同一次 run 验证最终收录结果。[发布与通知指南](https://github.com/PluxelJS/pluxel/blob/main/docs/development/plugin-market.md#github-actions)

本地可恢复失败、原生 SDK 和传输回执的选择见 [Better Result 指南与官方示例索引](https://github.com/PluxelJS/pluxel/blob/main/docs/plugin-development/better-result.md)。
新增领域 Result 时同时演示 provider 返回、consumer 分支处理和边界投影，验证未知异常不会被误分类。
