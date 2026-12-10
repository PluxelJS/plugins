# @pluxel/plugin-permissions

官方 `PermissionsPlugin` 插件用 SQLite 保存权限策略，支持按范围授权、角色等级、临时授权、裁决解释和 Workbench 管理。

应用安装 `sqlite(driver)` 和 `permissions()`，并启动 `PermissionsPlugin` 节点。业务插件通过 `ctx.service(Perm)` 登记和检查自己的动作。[权限用法、装配与数据库迁移](https://github.com/PluxelJS/pluxel/blob/main/docs/plugins/permissions.md)

报表插件在读取项目前对当前项目范围调用 `perm.can()`。聊天、作业和命令共用 `exportDetails()`。命令入口用 `permContext.of()` 传入已验证的主体，并通过 `Commands.execute(reportCommands.export, { project }, { context })` 调用静态命令声明。[受保护的方法与命令](tests/fixtures/permission-host/business.ts) · [实际调用](tests/fixtures/permission-host/app.ts)
