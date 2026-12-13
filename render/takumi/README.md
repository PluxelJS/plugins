# `@pluxel/plugin-takumi`

通过插件依赖使用 Takumi 原生 API，或在共享 Worker 中渲染 HTML、node tree 与业务 JSX 模板。

在直接导入它的包目录安装（catalog 工作区见下方指南）：

```sh
vp add @pluxel/plugin-takumi
```

宿主 catalog 包含 TakumiPlugin；业务插件通过 constructor 注入。`render`、`renderSvg`、`renderAnimation` 保留上游参数、返回值和错误。

`renderInWorker`、`renderSvgInWorker`、`renderAnimationInWorker` 使用已安装的 NodeModules / Workers 服务，只传可克隆的 HTML、node tree、CSS 与字体/图片 bytes。业务 JSX task 在 Worker 内构建组件，并从 `@pluxel/plugin-takumi/worker` 导入 `render`、`renderSvg` 或 `renderAnimation`，复用有界的线程内 Renderer 缓存。两种 Worker 用法都使用宿主共享线程池。

反复渲染同一组字体时，调用一次 `await prepareWorkerFonts(fonts, signal)`，把返回的 `WorkerFontSet` 作为 `fonts` 传给 Worker 方法或 HeroUI。调用方按字体版本保留原句柄，更新后释放旧引用。

首张图片对延迟敏感时，可在业务启动阶段显式调用 `await takumi.prepareRenderer({ fonts, signal })`。它通过同一个渲染任务初始化一个共享 Worker 的 Renderer 和常规字体，无需绘制占位图。省略 `fonts` 可提前初始化默认 Renderer。池内没有线程亲和保证。

`@pluxel/plugin-takumi/jsx-runtime` 提供零 React 依赖的自定义 JSX Runtime（支持文件级 `/** @jsxImportSource @pluxel/plugin-takumi */`），在 TSX 执行期直接构造可 `structuredClone` 的 Takumi `Node` 树，跳过 React Element 与 `fromJsx()`。

`@pluxel/plugin-takumi/heroui` 提供基于上述零 React JSX Runtime 与 `@heroui/styles` 构建期编译产物（`HEROUI_CSS`）的 HeroUI v3 静态卡片设计系统：内置 WCAG AA+ 自动对比度校准引擎、`Card` / `Chip` / `Alert` / `Surface` / `Avatar` / `Separator` / `Meter`、实用高密度积木（`KpiRail` / `KvGrid` / `ScoreTile` / `SolidStatusChip` / `MediaHero` / `MediaGrid` / `QuoteBox` / `PollBars` / `TagList`）、`PluxelPostCard` / `PluxelMediaCard` / `PluxelRecordCard` 预设，以及共享 Worker 直出入口 `renderHeroUi` / `renderHeroUiSvg` / `renderHeroUiPreset`。

- [用法与验证](https://github.com/PluxelJS/pluxel/blob/main/docs/plugins/rendering/takumi.md)
- [维护约束](DESIGN.md)

跨 renderer 的调度、输入所有权与取消规则见 [执行架构](../ARCHITECTURE.md)。
