# @pluxel/plugin-permissions

Pluxel 官方权限插件。工作区预览版提供类型化多维 Scope、临时授权和成员绑定、角色等级、事件内同步裁决以及可选的 Workbench 策略管理。

- [公开用法与装配](https://github.com/PluxelJS/pluxel/blob/main/docs/plugins/permissions.md)
- [实现设计与验证入口](DESIGN.md)

从 Pluxel 工作区根目录执行验证。

```sh
vp run @pluxel/plugin-permissions#check-types
vp run @pluxel/plugin-permissions#check-tests
vp run @pluxel/plugin-permissions#compile
```

在本包目录执行 `vp exec pluxel database check` 检查初始迁移。v2 预览使用新的 SQLite 表。接入时为节点配置新的存储，既有预览数据由应用方按需要显式重新录入。

从工作区根目录运行热路径基准。

```sh
vp exec node --experimental-transform-types plugins/permissions/bench/hot-path.mjs
```

基准预热 Owner 和事件视图，校验计时期间的存储读取次数为零，并输出 9 组样本的中位数及范围（ns/op）。用例覆盖 Scope 构造、请求校验、同步内核和事件视图。Pluxel 注入、异步入口和 SQLite 延迟需另行测量。对照另一个 v2 检出版本时，可附加已装依赖的权限包 `src/` 路径。
