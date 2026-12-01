# @pluxel/plugin-permissions

Pluxel 官方 SQLite 权限提供方。为显式安装 `permissions()` 的 Host 提供多维策略、临时授权和成员绑定、角色等级、预演与 Workbench 策略管理。业务插件通过 `@pluxel/services/permissions` 声明及检查权限。

- [公开用法与装配](https://github.com/PluxelJS/pluxel/blob/main/docs/plugins/permissions.md)
- [实现设计与验证入口](DESIGN.md)

从 Pluxel 工作区根目录执行验证。

```sh
vp run @pluxel/plugin-permissions#check-types
vp run @pluxel/plugin-permissions#check-tests
vp run @pluxel/plugin-permissions#compile
```

在本包目录执行 `vp exec pluxel database check` 检查初始迁移。默认节点沿用原 SQLite 数据库和策略行。此前使用多个 Permissions fork 的部署将各策略域迁到独立 Host，显式映射各 fork 的原存储及超级主体配置。迁移方式见公开指南。

从工作区根目录运行权限基准。业务与管理入口加载实际构建产物，策略内核由 Node 原生 ESM 加载。Vitest 使用内置的 Tinybench 提供方。[Vitest 基准 API](https://vitest.dev/guide/benchmarking)

```sh
vp run @pluxel/plugin-permissions#bench
```

每行 `PERMISSION_BENCH` 输出每次操作的耗时（ns/op）、样本数和均值相对误差。每组预热至少 150 ms，采样至少 400 ms。异步调用计入 Promise 完成时间。`checkMany(16)` 的一次操作返回完整的 16 项结果。对于单个样本循环多次的同步路径，`operationsPerSample` 给出除数，p50 和 p99 表示每批平均耗时的分位数。

- 目录用例比较已有 0 个及 8,192 个动作时无权限插件的启停耗时。注册与绑定均在计时前完成，启停后复核目录与绑定视图。[目录基准](bench/catalog.bench.ts)
- 业务入口通过真实消费插件检查句柄。策略仅在两个维度都匹配时允许 16 个动作。用例比较复用事件、新建有无调用方信号的事件，以及复用已绑定视图。新主体用例计入构造事件和从已打开的 SQLite 加载主体的时间。[业务基准](bench/public.bench.ts) · [复测迁移前版本](bench/reference/README.md)
- 管理入口使用同样的策略，按目录地址比较原生事件、DTO 和批量判定。[管理基准](bench/address.bench.ts)
- 策略内核直接测量上下文、取消信号转发、编译后的动作、角色匹配、视图绑定和复用，独立测量内存存储冷读。热路径会校验额外的存储读取、维度编码和说明求值次数均为零。[内核基准](bench/kernel.bench.ts)
