# 宠物包作者指南

本文面向“零上下文”的包作者：照着做可以写出一个可被 `pack:check` 通过、可导入运行的宠物包（Pack），并看懂校验错误。分类与权限见 [`docs/architecture/taxonomy.md`](../architecture/taxonomy.md)。

## 1. 目录结构

一个宠物包就是一个文件夹，目录名建议与 `pack.json` 的 `id` 一致：

```
packs/<id>/
  pack.json                 # 必需：包清单
  sprites/
    manifest.json           # 旧格式：雪碧图清单 v2（每个状态一张 sheet）
    idle.webp               # 旧格式：每个状态一张 sheet
    walk.webp
    atlas.json              # 新格式（可选）：单图集清单，存在时优先于 manifest.json
    atlas.webp              # 新格式（可选）：所有状态共享的一张图
    ...
  persona/
    idle.txt                # 默认语言台词，按状态名命名
    walk.txt
    idle_en.txt             # 其它语言：<state>_<lang>.txt；声明了就必须齐全
  skins/
    <skinId>/
      skin.json             # 皮肤清单
      sprites/
        manifest.json       # 皮肤雪碧图清单（可只覆盖部分状态）
      persona/              # 可选：皮肤专属台词覆盖
```

说明：

- 数据层只允许 `.json`、`.png`、`.webp`、`.txt`、`.md` 五类文件，**不允许任何代码**；其他扩展名会被 `E_EXT` 拒绝。macOS Finder/Spotlight/Windows 资源管理器生成的系统元数据（`.DS_Store`、`._*`、`Thumbs.db`、`desktop.ini` 以及 `.Spotlight-V100`/`.Trashes` 等目录）不属于包内容，加载时会自动忽略，不算文件类型错误。
- 包内**不允许符号链接**，路径不能是绝对路径、不能含 `..` 目录穿越。
- 上限：普通单文件 ≤ 8MB、单图集 `sprites/atlas.webp` ≤ 32MB、整包 ≤ 200MB、文件数 ≤ 5000。
- `packs/test-pixel/` 是仓库内的最小开发夹具（4 个状态，含 `sprites/`），只用于验证“非 15 状态全集”的通用性，**不进交付包**。

## 2. 状态与必填角色

`animations` 的键必须是规范状态名（`PET_STATES`），不能自造：

```
idle, walk, drag, drop, sleep, greet, interact, crouch,
cheer, land, look_left, look_right, rise, sink, dash,
working, waiting, review, failed
```

最后四个是可选 Agent 语义状态，缺省时运行时回退（见 §4.2）；资料片状态（`poseidon` 等）由扩展包追加。

必填角色共四个，每个都必须映射到一个**固定状态名**：

| 角色（role） | 必须使用的状态名 | 说明 |
|---|---|---|
| `idle` | `idle` | 待机 |
| `move` | `walk` | 移动；**不能**自造 `move` 状态名 |
| `drag` | `drag` | 被拖动 |
| `drop` | `drop` | 落地 |

- 必填状态的 `role` 字段必须与上表一致，否则报 `E_ROLE`；缺少任一必填状态报 `E_REQUIRED`。
- 其余状态为可选。缺失的可选状态会在生成运行时配置时被移除：缺 `dash` 会关闭冲刺（`dashChance = 0`）；缺 `sleep`/`greet`/`interact`/`crouch`/`cheer`/`land`/`look_left`/`look_right`/`rise`/`sink` 会从 `behaviors.mood.actions` 及 `behaviors.interactions.clickReactions` 中过滤掉不存在状态。
- `role` 只是作者别名，不进入运行时；同一个 `role` 不允许重复（`E_ROLE_DUP`）。

## 3. `pack.json` 关键字段

顶层可选 `kind: "pack"`（P1 起建议写入；缺省按路径推断）。皮肤 / 情境 / 资料片清单同理，取值见 [`docs/architecture/taxonomy.md`](../architecture/taxonomy.md)。


```json
{
  "specVersion": 1,
  "id": "test-pixel",
  "name": "像素测试",
  "version": "0.0.1",
  "runtimeConfigVersion": 1,
  "canvas": { "width": 256, "height": 256, "scale": 0.5 },
  "anchor": "feet-center",
  "animations": {
    "idle": { "role": "idle", "sheet": "idle", "fps": 8, "loop": true, "priority": 0, "facing": "front" },
    "walk": { "role": "move", "sheet": "walk", "fps": 10, "loop": true, "priority": 1, "facing": "front" },
    "drag": { "role": "drag", "sheet": "drag", "fps": 8, "loop": true, "priority": 8, "facing": "front" },
    "drop": { "role": "drop", "sheet": "drop", "fps": 8, "loop": false, "priority": 9, "next": "idle", "facing": "front" }
  },
  "persona": { "name": "方块", "language": "zh", "dir": "persona" },
  "bubble": { "enabled": false },
  "behaviors": {},
  "viewSets": { "enabled": false }
}
```

| 字段 | 规则 |
|---|---|
| `specVersion` | 必须为 `1`，不兼容会被拒绝加载 |
| `id` | 匹配 `^[a-z0-9][a-z0-9-]{1,31}$`；内置 `capricorn` 为保留 id，用户包不可覆盖 |
| `name` / `version` | 非空字符串；`version` 仅用于展示与缓存键 |
| `runtimeConfigVersion` | ≥ 1 的整数，映射到运行时 `config.version`；小羯固定 `18` |
| `canvas` | v1 **固定 256×256**，`scale` 为正数，不开放自定义 |
| `anchor` | v1 **固定 `feet-center`** |
| `animations` | 非空对象；键只能来自 `PET_STATES`；每项含 `fps`（>0）、`loop`（布尔）、`priority`（数字）、`facing`（`front`/`left`/`right`）；可选 `sheet`（包内相对路径）、`next`（必须指向已存在状态）、`moveSpeed`（>0）、`swim`（`stridePx`/`strokesPerLoop` 数字）、`phase`（数字 `min <= max`） |
| `persona` | `{ name, language, dir }`，可选 `address`（非空字符串，作为对用户称呼的包默认值）与 `languages`（两位小写语言码数组，缺省 `[language]`，必须包含 `language` 且不重复）；`dir` 为包内相对路径（通常 `persona`），不能是 `.` |
| `bubble` | 气泡展示参数，如 `enabled`、`showMs`、`typewriter`、`typeMs` |
| `behaviors` | 必须是对象；已知键有顶层类型校验（`idleTimeoutSec`/`idleBubbleSec`/`sleepAutoWakeSec` 为有限非负数，`roam`/`motion`/`micro`/`aware`/`tech`/`systemMonitor`/`facing`/`transition`/`mood`/`swim`/`drives` 为对象），未知键原样透传。`behaviors.swim.minFps`（默认 16，上限素材 fps）是行走/冲刺动画的显式时间下限：只在低速起步/收步时兜底，不能高于当前巡航的位移锁相帧率，否则动画会被抬快、脚底相对地面滑步（capricorn 设 8，外部宠物导入设 4）。`behaviors.swim.pulse` 与 `behaviors.roam.dashChance` 仍保留字段/校验，但当前运行时不再把 pulse 乘到位移速度、也不再按 dashChance 随机切冲刺（显式 dash 仍可用）；巡航速度只由 `moveSpeed × roam.speedScale` 与加减速曲线控制。`behaviors.micro.boredAfterMs` 已弃用（S2 起无聊由 `behaviors.drives.boredom` 驱动），保留字段仅为兼容 |
| `viewSets` | 必须是对象且 **`enabled: false`**，`enabled: true` 直接拒绝（多视角线仍关闭）；`note`/`sets`/`rules` 等其余字段可原样透传 |

`canvas` 与 `anchor` 故意不开放：物理锚点与美术管线强耦合，改值会导致桌宠悬浮或穿地。

运行时配置永远输出完整默认层：即使是最小包，`buildRuntimeConfig` 也会补出 `viewSets: { enabled: false }`、`bubble: { enabled: false }` 与完整 `behaviors` 默认值。包内显式提供 `behaviors` 时按深合并覆盖默认值；`bubble` 与 `viewSets` 不做默认字段继承——有 pack 值就整体使用，否则兜底 `{ enabled: false }`。情境（env）可以对 `ENV_BEHAVIOR_KEYS` 内的 `behaviors` 键做覆盖，即使包没有显式声明这些键（默认层已提供）。

### 3.1 人格与多语言

- **文件命名**：默认语言是 `persona/<state>.txt`；其它语言加后缀，如 `persona/idle_en.txt`。语言码只支持两位小写（`^[a-z]{2}$`）。
- **声明即承诺完整**：`persona.languages` 里声明的每种语言 × `animations` 里的每个状态，都必须存在对应台词文件；缺任何一个都会在加载/导入/`pack:check` 阶段报 `E_PERSONA_MISSING`，并提供精确路径。单语言包不填 `languages` 即可，此时只要求默认语言的每个状态文件。
- **称呼占位符**：台词可写 `{name}`（角色名）与 `{address}`（对用户的称呼）。优先级是「用户在设置里的覆盖 → `persona.address` → `你`」；`{name}` 的优先级是「用户覆盖 → `persona.name`」。运行时在显示气泡前替换。用户设置存在 `pet-state.json` 的 `identity` 里，不写回包。
- **皮肤覆盖**：皮肤 `persona/` 只需提供想覆盖的文件，不要求完整；运行时按「皮肤同语言 → 基础包同语言 → 基础包默认语言」逐文件回退，都没有才 404。
- **语言切换**：玩家可在托盘「语言」子菜单切换；选择持久化在用户状态里。换到不支持该语言的包时，本会话回退包默认语言并提示，用户选择本身保留，换回支持的包会恢复。

### 3.2 驱力与脾气（`behaviors.drives`）

驱力是连续状态，负责否决或改写过热的交互、让宠物在寂寞时主动开口或靠近。包可以只写想调整的子集，未写的字段继承默认值；情境也可以经 `override.behaviors.drives` 覆盖（该键已在 `ENV_BEHAVIOR_KEYS` 白名单内）。

| 分组 | 字段 | 默认值 | 含义 |
|---|---|---|---|
| `patience` | `baseCost` | `0.08` | 单次交互消耗的耐心 |
| `patience` | `repeatCost` | `0.06` | 重复窗口内再次交互的消耗 |
| `patience` | `repeatWindowMs` | `20000` | 重复计费窗口 |
| `patience` | `refillPerSec` | `0.08` | 安静时每秒恢复量 |
| `patience` | `quietMs` | `12000` | 交互后多久开始恢复 |
| `patience` | `withdrawAt` | `0.4` | 低于该值进入回避（`0..1`） |
| `overstim` | `windowMs` | `2500` | 过刺激命中采样窗口 |
| `overstim` | `hits` | `4` | 满耐心时的命中阈值 |
| `overstim` | `minHits` | `2` | 零耐心时的命中阈值 |
| `overstim` | `annoyedMs` | `4000` | 满耐心时的烦躁时长 |
| `overstim` | `maxAnnoyedMs` | `8000` | 零耐心时的烦躁时长 |
| `boredom` | `riseAfterMs` | `45000` | 安静多久后开始累积无聊 |
| `boredom` | `risePerSec` | `0.018` | 无聊累积速度 |
| `boredom` | `chatterAt` | `0.6` | 达到该无聊值才允许自主开口（`0..1`） |
| `boredom` | `chatterGapMs` | `45000` | 两次自主开口的最小间隔 |
| `boredom` | `approachAt` | `0.85` | 达到该值才考虑主动靠近（`0..1`） |
| `boredom` | `approachCooldownMs` | `30000` | 主动靠近冷却 |
| `boredom` | `approachRushGraceMs` | `2000` | 靠近结束后忽略 rush 的宽限期 |
| `boredom` | `approachWalkPx` | `80` | 距离小于该值只张望不走路 |
| `boredom` | `microScale` | `0.45` | 无聊对微动作间隔的最大收缩比例 |
| `boredom` | `chainScale` | `0.45` | 无聊对动作链间隔的最大收缩比例 |
| `boredom` | `dropOnInteract` | `0.35` | 交互时无聊的下降比例（`0..1`） |
| `boredom` | `postChatQuietMs` | `8000` | 对话结束后无聊出口的冷静期 |

```json
{
  "behaviors": {
    "drives": {
      "patience": { "baseCost": 0.05, "withdrawAt": 0.5 },
      "boredom": { "chatterAt": 0.9, "approachAt": 0.95 }
    }
  }
}
```

低耐心会同时收紧过刺激阈值（`hitThreshold` 向 `minHits` 靠拢），并让真实靠近被拒绝、rush 走克制反应；这些是运行时的推导行为，包无需也不应在配置里重复声明。

校验错误码：`E_DRIVE_TYPE`（分组或整体不是对象）、`E_DRIVE_KEY`（未知分组/字段）、`E_DRIVE_NUMBER`（非有限数字或负数）、`E_DRIVE_RANGE`（比例字段越界，或 `overstim.hits`/`minHits` 小于 1）。

## 4. 雪碧图清单 v2

`sprites/manifest.json` 描述每个状态的 sheet 与帧。几何约定固定：

- `schemaVersion: 2`
- `frameSize: { "w": 256, "h": 256 }`
- `padding: 0`
- `columns: 10`（每行 10 帧，行优先）
- `sheetFormat: "png"`
- 每个状态一张 sheet，帧尺寸 256×256 RGBA。

结构要点：

- `sheets.<state>`：`{ file, width, height, columns, rows, frames: [...] }`。`file` 必须是 `sprites/` 下的**单段** `.png` 文件名（不允许 `/`）；`columns` 固定 10；`width` 固定 `10×256 = 2560`；`rows` 为正整数；`height` 必须等于 `rows×256` 且 ≤ 8192。加载器会读取 PNG 头，实际宽高必须与 manifest 一致。
- 每个 frame 有 `index`、`sha256`、`x`、`y`、`w`、`h`：`index` 必须等于数组下标；`w`/`h` 固定 256；`x`/`y` 必须非负、按 256 网格对齐，且 rect 不得越出 sheet；`sha256` 为 64 位小写十六进制。
- 每个状态的帧数必须 ≤ 320（10 列 × 32 行），同时 ≤ `rows×columns`（容量不足报 `E_CAPACITY`；超过 320 帧优先报 `E_FRAME_COUNT`）。
- `states.<state>`：`{ role, fps, loop, priority, facing, frames }`，其中 `frames` 必须与 `sheets.<state>.frames` 数量一致。`role` 仅要求是字符串（保留字段，不做枚举约束）；角色覆盖以 `roles` 为准。
  可选 `frameDurationsMs` 为正数毫秒数组且长度等于该状态帧数；给出时非位移状态按累计逐帧时长播放，缺省按 `fps` 播放。
- `roles`：必填角色 `idle`/`move`/`drag`/`drop` 到状态名的映射，目标状态必须存在。
- `source`（可选）：`{ digest, frameCount, packId?, configVersion?, profileFile?, movingStates? }`。`source.digest` 必须可复现：按 sheet 顺序、帧顺序拼接 `${state}/${index}:${source}:${sha256}` 行后做 sha256，其中 `frame.source` 缺省按空字符串参与（`frame.source ?? ''`）；`source.frameCount` 必须等于实际帧数。逐帧 sha256 是可复现的作者溯源，不要求运行时解码 PNG 逐像素验证；运行时校验的是 PNG 头与尺寸、sheet 文件存在、`source.digest` 可重算一致。

校验入口：

- 加载/导入时（`requireSprites` 为 true）与 `pnpm pack:check <dir> --assets` 都会执行上述 v2 规则，并检查每个 `sheets[*].file` 对应的 `sprites/<file>` 真实存在且 PNG 头尺寸与 manifest 一致。
- 不带 `--assets` 的 `pack:check` 只做结构校验（文件类型/路径/大小/逐文件 sha256），不解析 sprite manifest。
- 校验不要求 15 个状态齐全：必填角色覆盖即可；出现 `PET_STATES` 之外的键会被拒绝。

类型定义与设计细节：

- [`packages/pet-spec/src/types.ts`](../../packages/pet-spec/src/types.ts)：`SpriteManifestV2`、`SpriteSheetV2`、`SpriteFrameV2`、`SpriteStateMetaV2`
- [`packages/pet-spec/src/validate-manifest.ts`](../../packages/pet-spec/src/validate-manifest.ts)：`validateSpriteManifestV2`

## 4.1 单图集格式（优先于 manifest.json）

目录里同时存在 `sprites/atlas.json` 时，加载器优先走单图集，不再读
`sprites/manifest.json`。`atlas.webp` 是所有状态共享的一张 WebP，帧通过绝对 rect 定位：

```json
{
  "format": "xpet-single-atlas",
  "formatVersion": 1,
  "packId": "pack-id",
  "atlas": {
    "file": "atlas.webp",
    "format": "webp",
    "lossless": true,
    "sha256": "<整张 webp 的 sha256>",
    "width": 5376, "height": 5632,
    "columns": 21, "rows": 22,
    "layout": "packed",
    "frameSize": { "w": 256, "h": 256 },
    "padding": 0
  },
  "frameCount": 458,
  "states": {
    "idle": { "fps": 15, "loop": true, "priority": 0, "facing": "front", "frames": 57, "frameStart": 0 }
  },
  "roles": { "idle": "idle", "move": "walk", "drag": "drag", "drop": "drop" },
  "frames": [
    { "index": 0, "state": "idle", "stateIndex": 0, "x": 0, "y": 0, "w": 256, "h": 256, "sha256": "<可选>" }
  ]
}
```

规则：

- `atlas.file` 固定 `atlas.webp`；`width = columns × frameSize.w`、`height = rows × frameSize.h`，单边 ≤ 8192。
- 帧尺寸目前允许 1–512 的整数；外部宠物导入使用 192×208。运行时按宽高比 fit 进 256 画布，不拉伸。
- `frames[].sha256` 可省略，但此时 `atlas.sha256` 必须是整张 WebP 的 sha256。多个状态可以引用同一坐标（共享帧）。
- `states[state].frameStart` 是该状态在全局 `frames` 中的第一帧下标；必填角色仍是 `idle/move/drag/drop`。
- `states[state].frameDurationsMs`（可选）：正数毫秒数组，长度必须等于该状态帧数；时间驱动状态按累计时长播放，缺省仍按 `fps`。`walk`/`dash` 仍按位移锁相播放，会忽略逐帧时长；`sleep` 等状态可自行决定是否提供。
- `looks`（可选）：多方向注视帧数组，每项 `{ angle, x, y, w, h, source?, sha256? }`；`angle` 在 `[0,360)`（0°=正上、顺时针），rect 必须在图集内，最多 32 项。运行时不把 look 帧算进状态动画，只在 `idle` 且光标靠近时按方向选帧（当前阈值 `AWARE.prox ≥ 0.18`）；没有 `looks` 的包行为不变。
- `sprites/atlas.webp` 单文件上限 32MB。`pnpm atlas:merge --pack <id>` 生成的文件在 `work/atlas/<id>/`，
  校验后把 `atlas.json` 与 `atlas.webp` 放进 `sprites/` 即可从旧分状态格式切到单图集。
- 内置 capricorn 已由 `build_sprites.py` 切到单图集，构建时会清掉旧分状态 sheet 与 manifest；
  `companion-dlc` / `fantasy-dlc` 也已切到单图集；`test-pixel` 夹具、皮肤与 `poseidon-dlc` 仍走 manifest v2。
- 资料片单图集用同样的 `xpet-single-atlas v1`（`atlas.json` + `atlas.webp`），`states` 只含新增状态，
  `roles` 写空对象并由加载层继承基础包；旧 v2 子集继续兼容。皮肤的 `roles`、`states` 校验不变。

单图集清单由 `validateSingleAtlas` 校验（[`packages/pet-spec/src/single-atlas.ts`](../../packages/pet-spec/src/single-atlas.ts)）；
loader 会把它转换为运行时的「共享 asset 的 sheet 视图」，渲染器只用一张图。

## 4.2 Agent 语义状态（可选）

`PET_STATES` 新增 `working` / `waiting` / `review` / `failed`，它们不是必填状态。包里有对应美术时
可以直接声明；没有时宿主在生成运行时配置时自动计算 `stateFallbacks`，按以下候选链回退：

- `working` → `interact` → `idle`
- `waiting` → `crouch` → `idle`
- `review` → `interact` → `idle`
- `failed` → `idle`

这些回退不改变必填角色；外部宠物导入会把其 `running` 映射到 `working`，而不是 `dash`。
自动接线只在包确实定义了对应动画时生效：对话 `sent/listening/thinking` → `working`，面板打开或回复完成后
等待用户 → `waiting`（约 4s 安顿后回 idle/漫游）；AI 工具开始 → `working`、成功结束 → `review`、失败/超时 → `failed`（保持约 1.8s
后按当前节拍回落）；面板关闭 → `idle`。没有这些动画的包保持原有行为。

外部宠物 v2 导入会把行时长写入 `frameDurationsMs`、把第 9/10 行 16 个朝向写入 `looks`；`walk`/`dash`
保持位移锁相，`sleep` 固定 2fps。`look_left`/`look_right` 仍取 270°/90° 两帧。外部宠物 v1 没有方向行，
不产出 `looks`；已导入过的旧外部宠物包需重新导入才能获得逐帧时长与环视。

`running-left` 行会写入 `atlas.walkLeft`，向左走优先播原图左跑帧，缺失才镜像 `walk`（`dash` 仍镜像）。
加载时还会做一次只报告不改帧的体检：内部裁切、walk 帧间高度差、idle/walk 身高比会写进日志和 G1 QUALITY。

外部宠物导入的 `pack.json` 带 `behaviors.swim.autoStride=true` 与 `minFps=4`：运行时按 walk 行
「脚/腿最大横向跨度」估算跑步步幅（约 1.6 个跨度），用位移锁相把步频与地面速度绑定，避免 8 帧跑步循环
在慢速漫游时脚底打滑；`dash`（16 帧 = 两遍跑步循环）改为 12fps。内置 capricorn 没有该标记、步幅保住自身调参，但显式设 `behaviors.swim.minFps=8`，专注 0.6× 时按 12fps 锁相、正常巡航仍 20fps；手工包没有该标记时按自身 `minFps`/默认 16。
旧版导入的外部宠物包需重新导入才会带上该标记。

外部宠物每状态通常只有 4–8 帧，动画观感受素材帧数限制，不是渲染器掉帧；素材移动行本身损坏或裁切时需要换包或修素材。

外部宠物通常没有 `actions.json`。加载时如果包没有任何动作目录，会按实际存在的标准状态自动补一组默认星环表情动作：`cheer` 欢呼、`look-away` 东张西望（`look_left`/`look_right`）、`nod` 应答（`interact`）、`crouch` 蹲一下、`greet` 打招呼；带 `actions.json` 的包以包内目录为准。已导入的旧外部宠物包无需重新导入即可获得这些表情。这 5 条与 capricorn 的星环动作保持同构（标签、反馈、意图、天气自主、权重都一致）；capricorn 的 `rise`/`land` 没有外部等价状态，只作为显式动作保留，不进星环/单击轮播，避免不同宠物包的星环与点击循环不一致。

## 4.5 性格（Traits）

`pack.json` 可选字段，用 0–1 描述行为倾向：

```json
"traits": { "energy": 0.8, "clinginess": 0.3, "curiosity": 0.6, "laziness": 0.1 }
```

- 整个 `traits` 不填 = 完全不启用映射；单个键缺省 = `0.5`（中性）。
- 每个值必须是 0–1 的有限数字，否则 `E_TRAITS`；未知键忽略（前向兼容）。
- 映射顺序：默认值 → 包 `behaviors` → traits → 情境覆盖 → 用户开关。情境仍可临时压过性格。
- 公式：`factor(t)=0.75+0.5t`，`damp(t)=1.25-0.5t`；纯乘法、不取整，`0` 保持 `0`（例如 `idleTimeoutSec:0` 仍是禁用自动入睡）。

| trait | 修改的键 | 方向 |
|---|---|---|
| `energy` | `roam.speedScale × factor`；`micro.intervalMs[] × damp` | 高 → 更快、微动作更密 |
| `clinginess` | `aware.radiusPx × factor`；`aware.nudgeCooldownMs × damp` | 高 → 更敏感 |
| `curiosity` | `roam.stepMin/stepMax × factor`；`micro.idleActionMs[] × damp` | 高 → 更远、张望更勤 |
| `laziness` | `idleTimeoutSec × damp`；`roam.restMs × factor` | 高 → 更早睡、休息更久 |

- `radiusPx` 实际是窗口宽度的倍率（渲染器还会取 120px 下限），不是绝对像素。
- traits 不会出现在运行时配置里；皮肤不能覆盖 traits（性格随包走）。

## 5. 皮肤（Skin）

皮肤是同一角色的外观变体，不改状态集合与动画语义。目录见 §1。`skin.json`：

```json
{
  "specVersion": 1,
  "id": "alt",
  "name": "测试皮肤",
  "sprites": "sprites/manifest.json",
  "persona": "persona"
}
```

规则：

- `sprites` **必须**是 `sprites/manifest.json` 这个固定值，不能写成其他路径。
- 可以只覆盖部分状态（例如只提供 `idle`/`walk`），其余状态回退基础包。
- 皮肤 manifest 的状态集合必须是基础包的**子集**；**`roles` 必须与基础包一致**；帧尺寸与列数必须与基础包一致；皮肤提供的每个状态都必须有对应 sheet。
- 皮肤不能改 `fps`/`loop`/`priority`/`facing`/`moveSpeed`/`swim`，不能增删状态。
- 加载皮肤时（`loadSkin`）会做跨包校验：`roles` 必须与基础包完全一致；皮肤提供的状态必须存在于基础包内；动画语义字段不得改（`E_SKIN_META`）；每个皮肤 sheet 必须真实存在且 PNG 头尺寸与 manifest 一致。
- 有效 manifest 由主进程合并基础包与皮肤覆盖，渲染器不处理覆盖逻辑。皮肤 `skin.json` 的 `persona` 指定台词目录（缺省 `persona`），运行时逐文件覆盖基础包：皮肤缺哪个状态/语言就回退哪个，属预期行为。
- 相关校验器：[`packages/pet-spec/src/validate-skin.ts`](../../packages/pet-spec/src/validate-skin.ts)（`validateSkin`、`validateSkinAgainstPack`、`mergeSkinManifest`）与 [`packages/pet-core/src/skin.ts`](../../packages/pet-core/src/skin.ts)（`loadSkin`）。

## 6. 校验命令

在仓库根目录执行：

```bash
# 1. 结构校验：pack.json、文件类型、路径安全、大小上限、逐文件 sha256
#    （pack:check 脚本会自动先执行 core:build，无需单独构建）
pnpm pack:check packs/test-pixel

# 2. 素材校验：在结构校验基础上，解析 sprites/manifest.json、
#    按 v2 规范校验，并确认每个 sheets[*].file 对应的 sprites/<file> 真实存在
pnpm pack:check packs/test-pixel --assets
```

`packs/test-pixel` 只是具体示例，换成你自己的包目录即可。

参数规则：只接受**恰好一个**包目录位置参数，可选一个 `--assets`；其他 `--xxx`（例如拼错的 `--asset`）或多余的位置参数会打印用法并以退出码 `2` 结束，避免拼写错误被静默忽略。

输出约定：

- 通过：`[pack:check] PASS <id> states=<n> files=<n> digest=<前12位>`
- 失败：`[pack:check] FAIL`，随后逐条输出 `[错误码] <路径>: <原因>`
- 缺少构建产物、参数不合法：退出码 `2`；校验失败：退出码 `1`。

示例（输出为示例，文件数与 digest 随夹具内容变化）：

```bash
pnpm pack:check packs/test-pixel
# [pack:check] PASS test-pixel states=4 files=<n> digest=<前12位>

pnpm pack:check packs/test-pixel --assets
# [pack:check] PASS test-pixel states=4 files=<n> digest=<前12位>
```

小羯内置包由 legacy `config.json` 生成，并可用 `--check` 确认提交物无漂移：

```bash
pnpm pack:gen          # 重新生成 packs/capricorn/pack.json 与 persona/
pnpm pack:gen:check    # 先构建 dist，再只读比对包内容；不一致时 FAIL 并退出 1
```

## 7. 常见错误表

### 7.1 `pack:check` 可达

| 错误码 | 含义 | 常见修复 |
|---|---|---|
| `E_ID` | `id` 不匹配 `^[a-z0-9][a-z0-9-]{1,31}$` | 只用小写字母、数字、连字符，首字符为字母或数字，长度 2–32 |
| `E_STATE` | `animations` 或 sprite manifest 中出现了 `PET_STATES` 之外的状态名 | 只使用规范状态名；移动用 `walk`，不要自造 `move` |
| `E_REQUIRED` | 缺少必填状态 `idle`/`walk`/`drag`/`drop` 之一 | 补齐四个必填状态 |
| `E_ROLE` | 必填状态的 `role` 不对，或 `role` 不是 `idle`/`move`/`drag`/`drop`，或 sprite manifest `roles` 未指向存在状态 | 让 `idle→idle`、`walk→move`、`drag→drag`、`drop→drop`；sprite `roles` 与状态对应 |
| `E_NEXT` | `next` 指向不存在的状态 | 把 `next` 改成 `animations` 中已有的状态名，如 `idle` |
| `E_PATH` | 路径是绝对路径、含 `..`、越出包根，或 `sheet`/`persona.dir` 不是合法相对路径 | 改成包内相对路径 |
| `E_SYMLINK` | 包内存在符号链接或路径经过符号链接 | 用真实文件替换符号链接 |
| `E_SPRITES` | 需要 sprite manifest 时（加载/导入/`--assets`）缺少 `sprites/manifest.json` | 生成雪碧图清单与 PNG |
| `E_SHEET` | manifest 的 `sheets[*].file` 指向的 `sprites/<file>` 不存在 | 补齐对应 PNG，或修正 manifest 的 `file` 字段 |
| `E_FILE_SIZE` | 单个文件超过 8MB，或 `pack.json` 超过 8MB | 压缩 PNG（保持 256×256 RGBA）；拆分/精简 `pack.json` |
| `E_FILE_COUNT` | 文件数超过 5000 | 精简包内容 |
| `E_ROOT` | 包目录不存在或不可读 | 检查路径是否拼错、是否有读权限 |
| `E_IO` | 读取目录/文件失败 | 检查文件权限与磁盘状态 |
| `E_VERSION` | `specVersion` 不是 1，或 manifest `schemaVersion` 不是 2 | 改成规范要求的版本 |
| `E_JSON` | `pack.json` 或 `sprites/manifest.json` 无法读取或 JSON 解析失败 | 修正 JSON 语法 |
| `E_EXT` / `E_PACK_SIZE` | 文件扩展名不在白名单 / 整包超过 200MB | 只保留 JSON/PNG/TXT/MD；精简包内容 |
| `E_CANVAS` / `E_ANCHOR` | `canvas` 不是 256×256，或 `anchor` 不是 `feet-center` | 使用固定值 |
| `E_VIEWSETS` | `viewSets` 不是 `{ enabled: false }` | 改为 `enabled: false` |
| `E_FACING` / `E_NUMBER` / `E_BOOL` | `facing`、数值字段、布尔字段类型或取值不合法 | 按字段规则修正类型与范围 |
| `E_SWIM` / `E_PHASE` | `swim` 缺 `stridePx`/`strokesPerLoop`，或 `phase` 不是数字 `min <= max` | 修正对应字段 |
| `E_INT` / `E_STRING` / `E_TYPE` / `E_PERSONA` / `E_ANIMATIONS` / `E_ROLE_DUP` | pack.json 的整数/字符串/对象类型、persona 结构、animations 结构或重复 `role` 不合法 | 按 §3 字段表修正 |
| `E_PADDING` / `E_COLUMNS` / `E_FORMAT` / `E_FRAME_SIZE` / `E_RECT` / `E_SHA` / `E_COUNT` / `E_MISSING` / `E_FRAMES` / `E_ROLES` | 雪碧图清单的 padding、列数、格式、帧尺寸、帧 rect、sha256、帧数、缺失状态或 `roles` 对象不合法 | 按 §4 的 manifest v2 规则修正 |
| `E_SHEET_GEOMETRY` / `E_ROWS` / `E_INDEX` / `E_FRAME_COUNT` / `E_CAPACITY` | sheet 宽高不合法、`rows` 非正整数、帧 `index` 与下标不一致、单状态超过 320 帧、或帧数超过 `rows×columns` 容量 | 按 §4 的几何与容量规则修正 |
| `E_DIGEST` / `E_PNG` | `source.digest` 无法由帧摘要重算、sheet 的 PNG 头尺寸与 manifest 不符，或导入复制后整包 digest 不一致 | 用生成脚本重建 manifest/PNG，不要手改帧元数据或图片；导入失败时重新复制/重新导入 |
| `E_BEHAVIOR` | 已知 `behaviors` 键的顶层类型不合法 | 数字键用有限非负数，对象键用对象 |
| `E_DRIVE_TYPE` / `E_DRIVE_KEY` / `E_DRIVE_NUMBER` / `E_DRIVE_RANGE` | `behaviors.drives` 分组或整体不是对象、出现未知分组/字段、叶子不是有限非负数、比例字段超出 `0..1`（或 `hits`/`minHits` 小于 1） | 按 §3.2 的字段表与默认值修正 |
| `E_TRAITS` | `traits` 不是对象，或已知键不是 0–1 的有限数字 | 改对象；四个已知键用 0–1；未知键会被忽略 |
| `E_PERSONA` | `persona` 的 `name`/`language`/`address` 类型或取值不合法，`languages` 非数组/为空/含非法码/重复/不含默认语言 | 按 §3.1 修正字段；语言码用两位小写 |
| `E_PERSONA_MISSING` | 声明的语言 × 状态缺少台词文件（严格完整性） | 补齐 `persona/<state>.txt` 或 `<state>_<lang>.txt`；不想支持该语言就从 `languages` 移除 |

### 7.2 生成器 / 导入与卸载 / 情境 / 皮肤专用（当前 `pack:check` 不会触发）

| 分组 | 错误码 | 含义 |
|---|---|---|
| 导入/卸载 | `E_EXISTS` / `E_RESERVED` | 导入目标已存在 / 试图覆盖内置保留 id |
| 导入/卸载 | `E_NOT_FOUND` | 卸载时安装根路径不存在，或目标包未安装 |
| 情境（env） | `E_WHEN` / `E_TIME` / `E_DATE` / `E_OVERRIDE` / `E_ENV_STATE` / `E_ENV_BEHAVIOR` / `E_ENV_MUL` | 情境的条件、时间、日期、覆盖字段、状态、behaviors 覆盖键或倍率不合法 |
| 生成器（`pack:gen`） | `E_CONFIG` | 将小羯 legacy `config.json` 转换为 `pack.json` 时字段不合法；不在 `pack:check` 路径内 |
| 皮肤 | `E_SKIN_ID` / `E_SKIN_NOT_FOUND` / `E_SKIN_ROLE` / `E_SKIN_STATE` / `E_SKIN_META` | 皮肤 id 与目录不符、皮肤不存在、roles 与基础包不一致、状态不在包内、动画语义被修改；见 §5 |

## 8. 皮肤的生效方式（P0-B）

- 基础 manifest 在 `<pack>/sprites/manifest.json`；皮肤在 `<pack>/skins/<sid>/sprites/manifest.json`。
- 皮肤 manifest 的 `states` 必须是包状态的子集，`roles` 必须与基础 manifest 完全一致，`columns/frameSize/padding/sheetFormat` 必须一致。
- 运行时合并后，渲染器通过 `petpack://active/sprites/<state>/<file>` 取帧；协议按状态选择皮肤根或基础根，所以同名 `idle.png` 不冲突。
- 皮肤不可用（不存在、校验失败、跨包不兼容）时回退基础皮肤；由情境触发的失败会同时停用该情境，避免每秒重试。

## 9. 情境

- 内置：仓库 `envs/<id>/env.json`（打包时复制进 `.app/envs`）；用户：`userData/envs/<id>/env.json`。
- 目录名必须等于 `env.json` 的 `id`。
- `override.skin/pack` 是结构目标：`skinMode` 默认 `auto`，`packMode` 默认 `pinned`；pinned 时情境换包被忽略并记入 `ignoredPackEnvs`。
- `when` 可匹配天气、时段、日期与助理场景；`minActiveMs` 是**退出迟滞**：条件消失后再保持这么久才停用（不是进入延迟）。
- 环境加载失败只跳过该情境，不影响其他情境和宠物启动。
- `pnpm env:check` 会真实加载 `envs/`（以 capricorn 包为基准校验白名单与状态），`app:build` 打包前强制执行。

### 9.1 相对倍率 `override.mul`

- 只允许三条：`behaviors.roam.speedScale`、`behaviors.idleTimeoutSec`、`behaviors.idleBubbleSec`；值为有限正数。
- 先做绝对覆盖（按 priority 升序深合并），再应用倍率；**同一路径只取最高优先级情境的倍率，不连乘**。
- 基底为 0 时保持 0（如 `idleTimeoutSec: 0` 表示永不入睡）。
- 倍率在 traits 之后应用，因此对性格调整后的值生效。
- 非法键/非正数报 `E_ENV_MUL`。

### 9.2 内置内容

| env | 条件 | priority | 效果 |
|---|---|---|---|
| `work-focus` 专注 | 助理场景 `work` | 50 | 气泡关、微动作关、漫游 ×0.6 |
| `late-night` 深夜 | 23:00–06:00 | 40 | 漫游 ×0.8、入睡时间 ×0.65（180→117s）、气泡间隔 ×2（12→24s） |
| `rainy-day` 雨天 | 天气 `rain` | 30 | 漫游 ×0.85、气泡间隔 ×1.5（12→18s） |

三者同时命中时按 priority 决定同字段胜者：工作+深夜的速度取 ×0.6。托盘状态区显示当前生效的情境名；用户可在「情境」子菜单停用或强制。

### 9.3 互动规则（`interactions.json`）

包根目录可选文件，纯数据，不执行代码；按文件顺序取**第一条全部条件命中**的规则。

```json
{
  "specVersion": 1,
  "rules": [
    {
      "id": "rainy-click",
      "when": { "event": ["click"], "weather": ["rain"], "state": ["idle"] },
      "do": { "bubble": "外面在下雨，带把伞", "tone": "calm", "play": "greet",
              "task": { "title": "记得带伞", "dueMin": 30 } }
    }
  ]
}
```

- `when`：`event`（M3 只支持 `click`）、`weather`（`rain`/`snow`/`clear`）、`scene`、`time`（`HH:MM-HH:MM`，可跨午夜）、`state`（宠物状态名）。
- `do`：`bubble`（≤200）、`tone`（`calm`/`curious`/`warn`）、`play`（状态名）、`task`（`title` ≤80，`dueMin` 1–1440）。
- 1–50 条规则，`id` 唯一；非法文件会让包导入失败（错误码 `E_INT_*`）。
- 换包后规则随包重新加载；运行时上下文来自助理场景、天气快照与宠物当前状态。

## 10. 相关文档

- 分类与权限（唯一真源）：[`docs/architecture/taxonomy.md`](../architecture/taxonomy.md)
- 本指南是宠物包制作与作者入口。
- 包清单类型与校验：[`packages/pet-spec/src/types.ts`](../../packages/pet-spec/src/types.ts)、[`packages/pet-spec/src/validate-pack.ts`](../../packages/pet-spec/src/validate-pack.ts)
- 雪碧图清单 v2：[`packages/pet-spec/src/validate-manifest.ts`](../../packages/pet-spec/src/validate-manifest.ts)
- 皮肤校验与合并：[`packages/pet-spec/src/validate-skin.ts`](../../packages/pet-spec/src/validate-skin.ts)
- 加载与文件安全：[`packages/pet-core/src/loader.ts`](../../packages/pet-core/src/loader.ts)
- 可参考的最小包：[`packs/test-pixel/`](../../packs/test-pixel/)
