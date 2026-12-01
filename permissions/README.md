# @pluxel/plugin-permissions

官方 `Permissions` 插件用 SQLite 保存权限策略，支持按范围授权、角色等级、临时授权、裁决解释和 Workbench 管理。

应用安装 `sqlite(driver)` 和 `permissions()`，并启动 `Permissions` 节点。业务插件通过 `ctx.service(Perm)` 登记和检查自己的动作。[权限用法、装配与数据库迁移](https://github.com/PluxelJS/pluxel/blob/main/docs/plugins/permissions.md)
