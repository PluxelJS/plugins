# @pluxel/plugin-permissions

官方 `Permissions` 插件用 SQLite 保存权限策略，支持按范围授权、角色等级、临时授权、裁决解释和 Workbench 管理。

应用安装 `sqlite(driver)` 和 `permissions()`，并启动 `Permissions` 节点。业务插件通过 `ctx.service(Perm)` 登记和检查自己的动作。[权限用法、装配与数据库迁移](https://github.com/PluxelJS/pluxel/blob/main/docs/plugins/permissions.md)

业务命令从调用上下文取得 `permissionContext`，将它传给负责授权的插件方法。交付示例按 `{ node: Reports.nodeAddress(), name: 'report.export' }` 调用命令，和聊天、作业入口共用同一个 `exportDetails` 裁决。业务入参只包含 `project`。[受保护的方法与命令](tests/fixtures/permission-host/business.ts) · [实际调用](tests/fixtures/permission-host/app.ts)
