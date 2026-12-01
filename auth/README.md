# `@pluxel/plugin-auth`

Workbench / Management 认证，支持 password、password + TOTP 与 OIDC。

在直接导入它的包目录安装（catalog 工作区见下方指南）：

```sh
vp add @pluxel/plugin-auth
```

在宿主 catalog 中启动 `AuthPlugin`，让 Management 会话使用配置的登录方式。

- [用法、配置与验证](https://github.com/PluxelJS/pluxel/blob/main/docs/plugins/auth.md)
- [维护约束](DESIGN.md)

password 和 confidential OIDC 可通过部署绑定读取凭据。TOTP 验证会保存防重放计数，账号记录需要可写 Vault。公开 OIDC 客户端直接使用部署的非私密配置。[凭据与生命周期](DESIGN.md#credential-and-lifecycle-rules)
