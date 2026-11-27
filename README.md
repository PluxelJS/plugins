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

在 Pluxel checkout 中，本仓位于 `plugins/`。在子仓切换分支和提交代码，从框架根目录安装依赖和运行验证。

```sh
git submodule update --init --recursive
git -C plugins switch -c feat/my-plugin
vp install --frozen-lockfile
vp run @pluxel/plugin-playwright#check-tests
```

[CI](.github/workflows/ci.yml) 调用主仓可复用 workflow，用固定的框架和 lockfile 执行 `plugins:ci`。本地可从框架根目录运行 `vp run --concurrency-limit=2 plugins:ci`。涉及 Typst 原生构建时，使用 `vp run verify`。修改依赖时，配套更新框架的 lockfile 和两个调用方的 `framework-ref`。插件改动提交到本仓，主仓通过 `git add plugins` 更新联调使用的提交。

[发布](.github/workflows/publish.yml) 接收精确 npm 包名，由主仓 workflow 构建并发布该包。为每个公开包登记本仓的 `publish.yml` 为 npm Trusted Publisher。设置 `PLUXEL_MARKET_URL` 并完成市场登记后，发布 run 会显示市场回执。勾选 `wait-for-indexing` 可在同一次 run 验证最终收录结果。[发布与通知指南](https://github.com/PluxelJS/pluxel/blob/main/docs/development/plugin-market.md#github-actions)

本地可恢复失败、原生 SDK 和传输回执的选择见 [Better Result 指南与官方示例索引](https://github.com/PluxelJS/pluxel/blob/main/docs/plugin-development/better-result.md)。
新增领域 Result 时同时演示 provider 返回、consumer 分支处理和边界投影，验证未知异常不会被误分类。
