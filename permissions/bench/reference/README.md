# 权限服务性能对照

业务基准从消费插件调用公开 API。三个版本使用同一驱动、两个匹配的权限维度、16 个不同动作、真实 Host 和磁盘 libSQL。迁移前的夹具通过构造函数注入 `Permissions`，直接返回旧插件的原生视图。可以分别复测以下工作区。

| 工作区     | 主仓                                       | 插件子仓                                   |
| ---------- | ------------------------------------------ | ------------------------------------------ |
| 迁移前     | `2dc17d8213e7e2ac9e0c6baa2b732fde8f2badf0` | `915767571bc7b5f22be04eb1e65028ffb02325e5` |
| 优化前服务 | `933bed9f5edff0d6fe475a681993ae13d325c5ab` | `c54729605369024808e5cecb60743c1119f36230` |
| 优化后     | 本版主仓                                   | 主仓锁定的 `plugins` 提交                  |

## 同机测量

2026-12-01，在 Intel Core Ultra 5 245K 的 CPU 3 上运行，使用 Node 24.22.2、Vitest 5.0.5 和 Tinybench 6.2.3。三版各自构建，按「迁移前、优化前服务、优化后」「优化前服务、优化后、迁移前」「优化后、迁移前、优化前服务」轮换运行。每格取三次独立进程 p50 的中位数。业务单查和管理地址单查计入 Promise 完成时间。批量每次返回完整的 16 项结果。

| 业务插件入口                      | 单位  | 迁移前 | 优化前服务 | 优化后 |
| --------------------------------- | ----- | -----: | ---------: | -----: |
| 同一事件 `can`                    | ns/op |    785 |      2,642 |    490 |
| 新事件 `can`，独立调用方信号      | ns/op |  1,193 |      3,447 |    843 |
| 新事件 `can`，省略调用方信号      | ns/op |  1,172 |        918 |    795 |
| 同一事件 `access`                 | ns/op |  1,267 |      3,025 |    667 |
| `access` 后立即 `checkMany(16)`   | ns/op |  1,351 |      4,006 |    936 |
| 绑定后 `can`                      | ns/op |    4.1 |       21.8 |     29 |
| 绑定后 `checkMany(16)`            | ns/op |     94 |        288 |    211 |
| 新主体首次 `can`，已打开的 SQLite | µs/op |  179.6 |      183.4 |  194.3 |

| 管理端按目录地址检查，ns/op     | 优化前服务 | 优化后 |
| ------------------------------- | ---------: | -----: |
| `can`                           |      3,394 |    655 |
| 从 DTO 构造事件再 `can`         |      4,605 |  1,730 |
| `access` 后立即 `checkMany(16)` |     18,177 |  1,164 |
| 绑定后 `checkMany(16)`          |     14,103 |    325 |

预绑定公开视图在每次同步调用的开始和交付结果时检查取消、运行代、目录和策略有效性。可重入的提供方能够在裁决或新鲜度 getter 中改变这些状态。判定内核单独复用已绑定视图时，单动作判断分别为 5.3 和 4.9 ns/op（迁移前、优化后）。两种单动作基准分别在样本内循环 64 次和 128 次，分位数以每批的平均耗时计算。[业务驱动](../public.bench.ts) · [策略内核](../kernel.bench.ts)

目录用例在计时前登记动作并绑定视图，随后启停一个没有声明权限的插件。已有 0 个动作时，优化前服务和优化后的启停耗时分别为 110.4 和 106.9 µs。已有 8,192 个动作时分别为 2,471 和 107 µs。用例同时校验无关启停后目录对象和原视图仍然有效。[目录驱动](../catalog.bench.ts)

## 复测

从已检出本版及子模块的主仓根目录运行。以下命令在相邻的临时目录检出两个历史版本，子模块使用各自主仓锁定的提交。首次安装会下载锁文件依赖。

```sh
set -eu
repo=$(pwd -P)
runs=$(mktemp -d "$(dirname "$repo")/.permissions-bench.XXXXXXXX")
legacy="$runs/legacy"
service="$runs/service"
current="$repo/plugins/permissions"

checkout_baseline() {
  git clone --quiet --shared --no-checkout "$repo" "$1"
  git -C "$1" checkout --quiet --detach "$2"
  for module in plugins vendor/gqlens vendor/split-like-vscode; do
    revision=$(git -C "$1" rev-parse "HEAD:$module")
    git clone --quiet --shared --no-checkout "$repo/$module" "$1/$module"
    git -C "$1/$module" checkout --quiet --detach "$revision"
  done
}
checkout_baseline "$legacy" 2dc17d8213e7e2ac9e0c6baa2b732fde8f2badf0
checkout_baseline "$service" 933bed9f5edff0d6fe475a681993ae13d325c5ab

for root in "$legacy" "$service" "$repo"; do
  (cd "$root" && vp install --frozen-lockfile &&
    vp run -F @pluxel/test -F @pluxel/plugin-permissions compile)
done
for root in "$legacy" "$service"; do
  dir="$root/plugins/permissions"
  cp "$current/vitest.bench.config.ts" "$dir/"
  cp "$current/bench/measure.ts" "$current/bench/public.bench.ts" "$dir/bench/"
done
cp "$current/bench/reference/public-fixture.ts.snapshot" "$legacy/plugins/permissions/bench/public-fixture.ts"
cp "$current/bench/public-fixture.ts" "$current/bench/address.bench.ts" \
  "$current/bench/catalog.bench.ts" "$service/plugins/permissions/bench/"

oldbench="$legacy/plugins/permissions/bench"
sed '/^const retained =/,$d' "$oldbench/hot-path.mjs" > "$oldbench/kernel.bench.ts"
cat "$current/bench/reference/kernel-cases.ts.snapshot" >> "$oldbench/kernel.bench.ts"
```

以下命令运行一轮。Linux 可在函数中的 `vp test bench` 前加 `taskset -c 3` 绑定同一可用核心。按照上面的顺序再轮换两次。每行 `PERMISSION_BENCH` 给出样本数、每个样本的操作次数、mean、p50、p99（ns/op）和均值相对误差。[计时配置](../measure.ts)

```sh
measure() (
  cd "$1/plugins/permissions"
  shift
  vp test bench --config vitest.bench.config.ts --run --maxWorkers=1 \
    --reporter=verbose --silent=false "$@"
)
for root in "$legacy" "$service" "$repo"; do
  measure "$root" bench/public.bench.ts
  if [ "$root" != "$legacy" ]; then
    measure "$root" bench/address.bench.ts bench/catalog.bench.ts
  fi
  if [ "$root" != "$service" ]; then
    measure "$root" bench/kernel.bench.ts \
      -t 'evaluate one compiled action|bind one view|reused view.can, one action'
  fi
done
```

在本版主仓单独运行全套基准可用 `vp run @pluxel/plugin-permissions#bench`。
