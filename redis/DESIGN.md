# Redis 插件设计

## 目标与边界

`@pluxel/plugin-redis` 拥有 Redis connection capability，并附带常用的 Redis cache/rates adapter 与 Lua authoring primitive：

```text
Redis consumer -> Redis abstract token -> selected Redis provider -> named connection catalog
                                                             \-> node-redis/platform clients
```

Redis raw capability 不提供 caller namespace、distributed lock、queue abstraction 或业务 schema。cache namespace 与
single-flight 仍由 `@pluxel/plugin-cache` 拥有，rates namespace 与 decision 仍由 `@pluxel/plugin-rates` 拥有；本包内 adapter 只桥接
两侧 contract。

cache adapter 不重新编码 managed canonical key，也不解释 loader/database 语义。它只添加 Redis keyspace prefix、保存
opaque defined value、原子返回 value + remaining TTL，并对 exact managed prefix 执行有界 clear。`undefined` 只表示 miss，
`null` 是合法 hit，adapter failure 必须 reject。

Cache coordinator 的 opaque value 已包含完整结构化 owner envelope；Redis adapter 原样 round-trip。Rates adapter 的 Hash/ZSET
metadata 直接保存 structured owner address，并在 Lua transition 内校验；两者的物理 key 都只暴露 address-derived digest，
digest 不替代 payload 中的完整 owner。

cache/rates `keyPrefix` 必须是 well-formed Unicode，避免不同的未配对 surrogate 在 Redis UTF-8 transport 上折叠为同一
byte prefix。

rates sliding log 的常规 allow 不全量读取 event ZSET：脚本以 metadata、cardinality 和首尾 event 验证结构，cleanup 只读取
到期 score 区间，全部到期直接删除；deny 用一次最多 10,000 条的 bounded range read 计算 retry，并核对 live event cost
总和。rates storage key 必须由 adapter Lua 独占，外部 writer 不属于完整性边界；被读取的非法 metadata/event 仍会
fail closed。这样正常 allow 保持与 `limit` 无关的读取量，deny 不使用在同一 Lua invocation 内反复跳过 offset 的伪分页。

## API

公开作者面只有：

- `Redis`：required dependency token；
- `Redis.connection(id)` / `connectionIds()`：有界 named connection catalog；
- `RedisConnection.client`：原生 node-redis compatible client；
- `defineRedisScript()` / `RedisConnection.scripts`：typed Lua definition、EVALSHA 与 NOSCRIPT fallback；
- `RedisPlugin`：standalone provider；
- `RedisCacheBackendPlugin`：内置 `CacheBackend` adapter；
- `RedisRatesBackendPlugin`：内置四算法 `RatesBackend` adapter；
- `RedisConfig`：连接与有界 queue 配置；
- `RedisClient`：client type；
- `RedisNotRunningError` / `RedisConnectionNotFoundError` / `RedisConnectionError`：稳定的 lifecycle 与 selection failure。

不包装普通 node-redis command。额外 facade 会制造第二套 Redis API，并阻碍 transaction、stream、pub/sub 与新命令。

## Lua scripts

script definition 是 immutable module-level value，包含稳定 name、source、SHA1、可选 key count 与 reply decoder。
`RedisConnection.scripts.use(definition)` 按 definition identity 缓存 runner；`run()` 校验 key count，先执行 EVALSHA，只有错误前缀
为 NOSCRIPT 时才回退 EVAL。其他 Redis、network、auth 或 decoder error 不被吞掉。

`readOnly: true` 使用 EVALSHA_RO/EVAL_RO，为 Redis 7+ Cluster/replica routing 保留明确语义；默认 false 保持旧 server
兼容。helper 不根据 Lua source 猜测 read/write 属性。

connection handle 按 bound caller Context 与 connection ID 缓存，不使用共享的可变“当前 caller”。handle 同时检查 consumer owner
与 provider generation；其 script registry 因而也不会跨 consumer 或 connection 串线。

这比启动时强制 SCRIPT LOAD 更适合 standalone、reconnect、failover 与 Cluster：script cache 是 server/node-local 且
可能随时被清除，lazy EVALSHA fallback 才是持续正确的执行语义。helper 不建立另一套 global registry，也不包装普通
command。

## 配置与生命周期

`RedisConfig.connections` 以稳定 ID 为键，允许单独设置 URL、数据库、timeout 和 queue。URL 不含凭据，密码用可选的 `secret()` 字段。宿主选择部署来源及保存模式。

`createKeyedReconciler` 为各 ID 并行建立连接。同一 ID 的重试和变更需要等旧 attempt 退出，连接失败只影响自己的 handle。node-redis 负责临时重连，连接重试期间显示 degraded，认证拒绝或连接终止撤回该项。Workbench 通过同一运行态订阅显示状态，提供显式重试与 PING。

连接句柄绑定 caller 与 provider 的生命周期。已借出的原生 client 继续遵循 node-redis 的关闭语义，按 ID 借用的句柄在重新连接成功后取得当前 client。

## Package composition

`@pluxel/plugin-redis` 依赖 node-redis，并通过 peer dependency 消费 `@pluxel/plugin-cache` 与 `@pluxel/plugin-rates` 的
provider contract。依赖方向是：

```text
@pluxel/plugin-cache <- @pluxel/plugin-redis
CachePlugin   <- RedisCacheBackendPlugin -> Redis

@pluxel/plugin-rates <- @pluxel/plugin-redis
RatesPlugin   <- RedisRatesBackendPlugin -> Redis
```

Redis consumer 只安装一个 Redis package，就同时拥有 raw capability、Lua helper 与可选 cache/rates integration；
memory-only consumer 仍不安装 node-redis。adapter 源码是本包内唯一同时知道 backend contract 与 `Redis` 的模块。

Workbench 继续用 host-owned dependency selection 选择 Redis provider。默认 standalone provider另外发布一张固定
host-rendered Content，以 bounded rows 读取全部 connection state，并提供一个按 ID 选择、带有界 transient payload 的原生 `PING`
action。动态连接数量不改变 Workbench definition、entry 或 socket。状态变化复用既有 Workbench Cap'n Web session 调用
binding `subscribe(changed)` 中登记的 latest-state callback；Content 不复制 endpoint 持久配置，不保留 payload，也不暴露
credential、任意 Redis command 或 key browser。Workbench disabled 时不注册额外 Redis event listener，且不影响 Redis
capability 或 lifecycle。
