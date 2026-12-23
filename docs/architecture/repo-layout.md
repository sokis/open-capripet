# 仓库目录约定

> 目的：让「东西该放哪」有唯一答案，避免产物、工具、素材和运行时互相渗透。
> 分类、权限与合成顺序以 [`taxonomy.md`](taxonomy.md) 为准；本文件只约定目录投影。
> 目录约定由 `apps/desktop/scripts/check-repo.mjs` 接入 `pnpm test` 守门。

## 四条原则

1. **运行时目录只放运行时**：`apps/desktop/runtime/` 只保留手写源码 `src/`、`tests/`、构建生成的 `dist/vendor/`（gitignore）、运行时兜底 `assets/{fallback,tray}`、`node_modules`（Electron 打包原料，由 `pnpm runtime:electron` 显式安装）、`package.json`、`tsconfig*.json`、`types.d.ts`。验收门禁实现在 `apps/desktop/gates/`，不放进 `src`，也不随 `.app` 交付。
2. **工具入库、产物不入库**：可复用的构建、素材、门禁和开发脚本进 `tools/`；一次性的生成物、抽帧、试验和取证不提交。
3. **构建输入与运行时分离**：源帧、台词源和运动档案是构建输入，不应被 `build_app.py` 复制进 `.app`。
4. **生成物以真源为准**：`pack.json`、`persona/`、`sprites/manifest.json` 由生成器产出，CI 做漂移检查（`pack:gen:check` / `sprites:check`），不手改产物。

## `runtime/src` 源码边界

`apps/desktop/runtime/` 已纳入 pnpm workspace，依赖统一由根 `pnpm-lock.yaml` 管理；Electron
二进制不走 pnpm 依赖安装，另由 `pnpm runtime:electron` 显式安装（CI 已接入）。
`src/` 的边界靠 `check-repo`、`check-renderer` 与 `build_app` 的硬闸门守护；`src/` 只放手写源码，
vendor 生成物一律落 `apps/desktop/runtime/dist/vendor/`（gitignore）。源码按归属分为三类：

| 类别 | 判定 | 落位 | 类型/测试 |
|---|---|---|---|
| 运行时生成物 | 由 `packages/*` 的 TS 真源或 npm `three` 构建而来 | `apps/desktop/runtime/dist/vendor/`、`dist/vendor/renderer/`（**不在 src**） | 真源侧 Vitest + 哈希/打包闸门；**不手改、不入库** |
| 应用胶水 | 依赖 Electron / IPC / 窗口 / DOM，不可跨应用复用 | `src/{main,preload}.js`、`host/`、`ipc/`、`tray/`、`hostkit/`、`renderer/` | 留在应用层，逐步补 JSDoc 纳入 `checkJs` |
| 纯领域逻辑 | 无 I/O、可单测、可被其它应用复用 | `packages/*` 的 TS 真源 | Vitest；构建后生成到 runtime `dist/vendor/` |

规则：

- **src 根只放 `main.js` 与 `preload.js`**：新代码必须归入功能模块目录，不往根上摊。
- **`src/` 里不得出现 vendor 生成物**：`check-repo.mjs` 禁止被跟踪的
  `runtime/src/**/vendor/**` 或 `runtime/dist/**`。打包前由 `build_app.py` 按
  `tools/build/runtime-vendor-manifest.json` 逐项校验生成物及 `.sha256`。
- **生成物的唯一路径**：TS 真源（`packages/`）→ 包构建（`packages/*/dist/`，gitignore）→
  `apps/desktop/runtime/dist/vendor/`（gitignore，`pnpm core:vendor`）→ src 通过相对路径
  `../dist/vendor/…` 或 `../../../dist/vendor/renderer/…` 消费；npm `three` 也经
  `tools/build/three-vendor.mjs` 生成到 `dist/vendor/renderer/three.min.js`。
  `pnpm test` / `pnpm typecheck` 的 pre 脚本会调 `pnpm vendor:ensure` 自动补建过期或缺失的生成物。
  runtime 的 `package.json` 必须以 `workspace:*` 声明全部第一方产物来源；`check-repo` 会对照
  vendor manifest 拒绝漏声明。`@xpet/desktop` 的 `build:deps` 用 `capricorn-pet^...` 选择依赖，
  由 pnpm 按 workspace 拓扑顺序执行 build/vendor。
- **门禁实现不进 src**：门禁需要运行时模块时走 `gates/runtime.js::runtimeRequire`，
  不能 `require("../runtime/src/...")` 加载仓库副本。

`renderer/` 的静态 import 方向与循环依赖由 `apps/desktop/scripts/check-renderer.mjs`
守门（runtime 只可依赖 runtime/capabilities，import 只可额外指向 `dist/vendor/renderer/` 的生成叶子）；
`tsconfig.renderer.json` 独立做 renderer 全量 checkJs，不混入 Node 类型。

## 顶层职责

| 目录 | 放什么 | 入库 |
|---|---|---|
| `packages/` | workspace 库：contracts / pet-spec / pet-core / 插件 SDK / pet-assets 等（不要把内容或沙箱插件放进来） | ✅ |
| `apps/` | pet-studio（素材台）、desktop（路径/IPC/门禁契约 + `runtime/` Electron 宿主） | ✅ |
| `apps/desktop/runtime/` | Electron 宿主（**已纳入** pnpm workspace；Electron 二进制另需 `pnpm runtime:electron`；`dist/vendor/` 是生成物） | 源码 ✅ / `dist` ❌ |
| `apps/desktop/gates/` | 运行时验收门禁实现（仅在验收时由 `gate.mjs` 加载，**不进 .app**） | ✅ |
| `packs/` | 宠物包；皮肤从属于包内 `skins/` | ✅ |
| `envs/` | 情境（倍率 / 开关，随包复制进 .app） | ✅ |
| `plugins/examples/` | 示例代码插件 | ✅ |
| `tools/` | 构建、素材、门禁、开发与文档脚本 | ✅ |
| `docs/` | 面向使用者和开发者的正式文档，入口是 [`docs/index.md`](../index.md) | ✅ |
| `.github/` | CI 与仓库自动化 | ✅ |

构建产物、Electron 缓存、临时文件和本机实验记录不入库，由 `.gitignore` 排除。

## `tools/` 结构

```
tools/
├─ build/        打包、运行时生成物与发布布局脚本
├─ assets/       素材处理与画风检查脚本
├─ gates/        门禁夹具与校验工具
├─ dev/         soak / acceptance / ai_eval / 开发辅助脚本
├─ docs/         Wiki 生成与检查脚本
├─ security/     路径、文本与凭据边界检查
└─ requirements.txt
```

## 发布产物

分发构建只落一个目录树，按版本、平台和架构隔离；规则真源是
`tools/build/release_layout.py`，统一入口是 `tools/build/release.py`（`pnpm release`）。
`release/` 是构建产物目录，**不入库**。根目录的 `.app` 是本机开发运行物，不是分发归档。

## 新增目录的检查清单

- [ ] 它属于宿主、内核、包加载、内容数据、代码插件、构建输入，还是临时产物？对不上就不要新开根目录。
- [ ] 装船名必须能对上 `<userData>/packs|envs|extensions|plugins` 之一，或明确只是构建输入。
- [ ] 不要把纯数据或沙箱插件放进 `packages/`。不要为了「根上少一个文件夹」先套 `content/`，除非评审过负载路径迁移。
- [ ] 构建输入 → 不进 `.app`（改 `build_app.py` 的复制清单，而非整目录复制）。
- [ ] 派生文件 → 由脚本生成并进 CI 漂移检查，不手改。
- [ ] 目录职责变化时更新本文件；`README.md` 只保留入口链接。必要时才改 `apps/desktop/scripts/check-repo.mjs`。
