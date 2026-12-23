# runtime/src 目录地图

> 这是桌面宿主的**运行时源码**，`src/` 下不再有 vendor 构建副本（`renderer/assets/` 下
> 打包时重生成的品牌图是既有静态资源例外）。
> `packages/*` 的 TS 真源与 npm `three` 在 `pnpm core:vendor` 时输出到
> `apps/desktop/runtime/dist/vendor/`（gitignore）；打包时该目录随 `src/` 一起进入 `.app`。

18 个目录是按职责分的，不是同一份代码的副本。按“想改什么”找入口：

| 想改什么 | 看哪里 |
|---|---|
| 启动、窗口、托盘、系统对话框 | `main.js`、`preload.js`、`host/`、`ipc/`、`tray/`、`app/` |
| 宠物、桌面行为、渲染与动作 | `renderer/`（其中 `renderer/runtime/` 是逐帧状态与行为） |
| AI / 助理 / Bot / 聊天 / 记忆 / 语音 | `ai/`、`assistant/`、`bot/`、`chat/`、`companion/`、`voice/` |
| 宠物包、内容扩展、插件、能力目录 | `pack-load/`、`plugin-host/`、`catalog/`、`pets/` |
| 遥测 | `telemetry/` |
| 运行时生成物（不在 src，别手改） | `../dist/vendor/`、`../dist/vendor/renderer/` |

边界约定：

- 新功能放进已有功能目录；不要往 `src/` 根上再摊 JS。
- 无 I/O、可独立测试的纯逻辑放 `packages/*`（TS 真源）；需要跨包 import 时，
  经 `dist/vendor/` 的生成物引用，不要把构建副本放回 `src/`。
- 生成物清单在 `tools/build/runtime-vendor-manifest.json`，每个文件都有 `.sha256` 与打包硬闸门；
  改了 `packages/` 后跑 `pnpm core:vendor`（`pnpm test` / `pnpm typecheck` 会自动补建）。
- 第一方产物来源必须同时是 runtime 的 `workspace:*` 依赖；构建顺序由 pnpm 依赖图推导。
- `window.petAPI` 与 preload 的对象字面量都直接使用 `@xpet/contracts` 的 `PetApi` 类型，
  不再另维护一份宽松的方法清单。
- 更细的分类和硬规则见 `docs/architecture/taxonomy.md` 与
  `docs/architecture/repo-layout.md`。
