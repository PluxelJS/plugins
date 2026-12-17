# S3 插件设计

## 能力与治理粒度

`@pluxel/plugin-storage` 以 S3/s3mini 为 canonical contract，但不把每个配置分支提升成插件：

```text
consumer -> S3 token -> S3Plugin -> bounded named bucket catalog
                                   ├─ backend.type=local  -> local s3mini-compatible client
                                   └─ backend.type=remote -> real S3mini
                                                   ├─ anonymous
                                                   └─ accessKey

exceptional platform lifecycle -> custom @Plugin({ provides: S3, ... })
```

官方 `S3Plugin` 以单一节点拥有具名 bucket 目录。消费者通过 `S3.bucket(id)` 和 `bucketIds()` 访问共享能力，`S3Bucket.client` 保留原生 s3mini 方法。local 和 remote backends 共用 ID、资源所有权与配置采用流程。

## 配置与生命周期

`S3Config.buckets` 以稳定 bucket ID 为键。remote 使用 `anonymous` 或 `accessKey`，后者的两项凭据分别由 `secret()` 声明。Host 按配置模式选择外部绑定或 Vault 保存值。

`createKeyedReconciler` 分别管理每个 bucket。缺凭据或打开失败时，其他 bucket 可继续运行。更新单项配置会撤回该 client、排空 effects，再创建新 client。已借出的远端请求随该项的信号取消，本地文件操作由 local client 的清理流程结算。

Workbench 的 bucket 页面只接收状态和失败说明，支持重试。凭据的替换与清除由系统配置页提交。

## 本地数据布局

local backend 的每个 bucket 使用独立目录。S3 key 要求非空、well-formed Unicode 且最多 1,024 UTF-8 bytes；`/`、`..`、
反斜杠、leading slash 和 empty segment 都是 key 内容，不作为本地 path grammar。

完整 key 可逆编码为 lowercase base32，再拆成最多 100 字符的 path component：

```text
<root>/buckets/<encoded bucket>/v1/objects/<encoded key chunks>/.object
<root>/buckets/<encoded bucket>/v1/.multipart/<upload id>/manifest.json + parts
```

原始 key 同时保存在 container header。object container 为：

```text
body bytes | versioned JSON header | uint32 header length | PLUXS301
```

put 流式写同目录随机临时文件，同时计算 size/SHA-256 ETag；完整消费 body、核对 content length、写入 footer 并按配置 fsync 后
才 atomic rename。失败和 lifecycle abort 删除 temp。get 从同一已打开 inode 读取 header/body；same-key concurrency 是 last
completed rename wins，不声称与数据库 transaction 原子组合。

listing 从 header 恢复原始 key，执行 prefix/delimiter grouping 与 UTF-8 byte ordering。continuation token 绑定 version、
delimiter、prefix 和最后 key。multipart part 原子写入并校验 ETag，complete 复用 container commit 路径。

## 诚实兼容

local 覆盖 bucket create/exists、version state `Off`、listing、typed/stream/range/conditional reads、put/putAny、multipart、
copy/move 和 single/batch delete。additional `x-amz-*` headers 随 object 保存。

presigned URL、启用/暂停 versioning、version listing、version-specific copy/delete、SSE-C 和 replacement tagging 抛
`S3UnsupportedOperationError`，稳定 code 为 `s3_unsupported_operation`。只有实现提供相同 observable semantics 并有测试时，
才能将一项改为 supported。
