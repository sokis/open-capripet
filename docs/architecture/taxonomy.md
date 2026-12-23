# 内容与插件分类

> 分类、权限与合成顺序的唯一真源。`PRODUCT.md` 与 `docs/architecture/repo-layout.md` 只引用本文件，不复制完整表格。
> 口号：**体验分内容和插件，内核握边界。**

不要再用「一切皆插件 / 体验皆插件」去概括宠物包或资料片。不要使用「资源包」「能力插件」。不要把 `packs/` 叫成「情境包」。情境只指 `envs/`。

## 平台只留三件事

| 角色 | 位置 | 做什么 | 不做什么 |
|---|---|---|---|
| 宿主 | `apps/desktop/runtime/` | 窗口、输入、tick、仲裁、安全 | 不把这些下放到插件或「新内核」 |
| 内核 | `@xpet/pet-kernel`（`packages/pet-kernel`） | 注册表、总线、沙箱 | 不碰 Electron，不加载纯数据内容 |
| 包加载 | `@xpet/pet-core`（`packages/pet-core`） | 加载与合成纯数据 | **不是内核** |

进程内的宿主模块（如 `CapabilityRegistry` / `PluginHost` 槽位：`sprite-core`、`overlay-weather`、`weather-visual`）叫 **宿主能力槽**，不叫插件。「插件」只留给带 `plugin.json`、跑 QuickJS 的那一条。

## 体验两类

| 类型 | 本质 | 目录投影（仓库根） | 用户数据目录 |
|---|---|---|---|
| 内容 | 纯数据（`.json` / `.png` / `.txt` / `.md`），无代码 | `packs/`、`envs/`、`extensions/` | `<userData>/packs\|envs\|extensions` |
| 插件 | 沙箱中的 JS，经宿主 `ctx` 跑逻辑 | `plugins/builtin/`、`plugins/examples/` | `<userData>/plugins` |

目录布局是这套定义的投影。装船名与 `<userData>/packs|envs|extensions|plugins` 对齐。不要把内容或插件塞进 `packages/`（那是 `@xpet` 库的 pnpm workspace）。

## 内容四种权限（不可合并）

| 类型 | 目录 / 清单 | 允许 | 禁止 |
|---|---|---|---|
| 宠物包 | `packs/<id>/` + `pack.json` | 定义角色本体：状态、帧、人格、行为参数 | 不跑代码 |
| 皮肤 | 从属于某个宠物包，`skins/<id>/skin.json` | 只换装、覆盖已有状态外观 | 不得新增 / 删除状态 |
| 情境 | `envs/<id>/` + `env.json` | 按场景 / 时段 / 天气叠倍率或开关 | 不带形象、不带动画、不进驱力本体定义 |
| 资料片 | `extensions/<id>/` + `extension.json` | 可开关、可卸载地追加状态 / 动作 / 剧情等纯数据 | 不跑代码、不改基础包身份、不进驱力 |

合成顺序（内容轴）：**宠物包 → 皮肤 → 已启用资料片**。情境在另一轴叠倍率 / 开关，不参与形象合成。

## 清单 `kind`

顶层字段取值（字符串）：`pack` / `skin` / `env` / `extension` / `plugin`。

- 现役清单应显式写入 `kind`。
- 缺省时由路径推断：`**/pack.json` → pack；`**/skins/*/skin.json` → skin；`**/env.json` → env；`**/extension.json` → extension；`**/plugin.json` → plugin（含历史路径 `builtin-plugins/`、`examples/plugins/`）。
- 写了但与路径 / 加载器期望不符 → 校验失败（`E_KIND` / `E_PLUGIN_KIND`）。
- 实现：`packages/pet-spec` 的 `resolveManifestKind` / `inferKindFromPath`；插件侧在 `@xpet/pet-plugin-sdk`。

## 插件

- 形态：`plugin.json` + QuickJS 沙箱，只能使用宿主中介的 `ctx`。
- 内置插件（`plugins/builtin/`）：随应用发布，**不可停用**；可有内置专用权限。
- 示例 / 用户插件：必须安装并启用才执行；未启用绝不跑。
- 不能读包文件、不能 `setPos`、不能绕过仲裁抢气泡。
