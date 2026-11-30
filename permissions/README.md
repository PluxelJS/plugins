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

从工作区根目录运行热路径基准。

```sh
vp exec node --experimental-transform-types plugins/permissions/bench/hot-path.mjs
```

基准测量缓存未命中请求进行内存策略加载的时间，并输出已预热路径 9 组样本的中位数与范围（ns/op）。用例覆盖双维上下文、追加维度、单动作和同一事件多动作，核对预热时的存储读取、说明求值和范围编码次数。测量对象是策略内核与本地缓存。
