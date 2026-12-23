# Agent 接口：工具清单与只读 CLI

给 AI Agent（MCP 客户端、自建脚本、外部 AI 编程助手）用的入口。两份东西：

- `docs/agent/tools.json` — 机器可读清单（生成物，**不要手改**）
- `pnpm pet:tool <工具>` — 只读 CLI，直接执行，不启动应用

单一真源是 `packages/contracts/src/tools.ts`；改完源文件跑 `pnpm tools:gen`，`pnpm test` 会用 `tools:check` 拦住漂移。

> 内嵌 Bot 的当前工具、审批、记忆上下文与数据恢复入口另见 [`bot-capability-map.md`](bot-capability-map.md)（与外部 Agent 的 24 项不是同一信任域）。

## 清单结构

```json
{
  "version": 1,
  "tools": [ToolSpec],
  "pluginApi": [PluginApiSpec],
  "agentPermissions": [{ "id": "agent.plugin.write", "description": "…" }]
}
```

- `tools` — Agent 可调用的宿主工具。`mode: read|write`，`status: active|planned`。
- `pluginApi` — 插件侧 `ctx` 的方法级目录，与 `CAPABILITY_CATALOG` 的 10 项能力对应；`telemetry.sink` 标 `builtinOnly`。
- `agentPermissions` — 写入工具的作用域，**本期只定义、不签发**。

`active` 分两类：

- **本地只读**（不启动应用）：`app.info`、`telemetry.tail`、`logs.tail`、`state.get`、`packs.list`、`plugins.list`、`plugin.logs`；
- **应用内执行**（需要应用运行 + 授权）：`pet.query` 与 `pet.say/move/follow/wander/pose/interact`。

9 个配置写入工具（`settings.set`、`pack.switch` 等）仍是 `status: planned`，CLI 返回 `E_TOOL_PLANNED`。

## 命令

```bash
pnpm pet:tool                      # 列出全部工具（人类可读）
pnpm pet:tool list --json          # 机器可读工具列表
pnpm pet:tool app.info --json
pnpm pet:tool telemetry.tail --lines 100 --kind event --json
pnpm pet:tool telemetry.config --json
pnpm pet:tool logs.tail --lines 80 --filter ERROR --json   # 默认脱敏
pnpm pet:tool logs.tail --raw --json                       # 保留绝对路径
pnpm pet:tool state.get --json
pnpm pet:tool packs.list --json
pnpm pet:tool plugins.list --json
pnpm pet:tool plugin.logs --id weather-fx --lines 50 --json

# AI 驱动：需要应用正在运行，并在面板「系统 › AI」页打开「驱动宠物」
pnpm pet:tool pet.query --json
pnpm pet:tool pet.say --text "该喝水了" --json
pnpm pet:tool pet.move --x 900 --y 300 --json
pnpm pet:tool pet.follow --target cursor --json
pnpm pet:tool pet.follow --off --json
pnpm pet:tool pet.wander --intensity 0.6 --json
pnpm pet:tool pet.pose --state idle --json
pnpm pet:tool pet.interact --type click --json
```

数据目录默认 `~/Library/Application Support/小羯桌宠`；用 `--user-data <dir>` 或环境变量 `XPET_USER_DATA` 覆盖（测试与临时夹具用）。

## 授权与执行（pet.*）

- 授权文件：`<userData>/agent/permissions.json`，默认全拒绝；面板「系统 › AI」页打开「驱动宠物」即时生效（300ms 热加载）。
- 通道：本机 Unix socket `<userData>/agent.sock`（Windows named pipe），0600、单请求 64KB、65s 超时；不开 TCP、不联网。
- 所有动作由宿主执行：校验、10 条/秒限流、跟随节奏、边界夹取都在主进程；用户点击/拖拽立即打断 AI 驱动。
- 每次调用都写 `agent.tool` 遥测事件（只记工具名/结果/耗时，不记参数与文本）。

### 输出

成功：

```json
{ "ok": true, "tool": "state.get", "at": "2026-11-30T05:00:00.000Z", "data": { } }
```

失败（退出码 2）：

```json
{ "ok": false, "code": "E_DATA_MISSING", "message": "…" }
```

| 错误码 | 含义 |
|---|---|
| `E_TOOL_UNKNOWN` | 工具 id 不在清单里 |
| `E_TOOL_PLANNED` | 配置写入工具，未到 M5 前只定义、不执行 |
| `E_APP_NOT_RUNNING` | 需要应用运行的 pet.* 工具，但 socket 连不上 |
| `E_PERMISSION_DENIED` | 对应 `agent.*` 作用域未授权 |
| `E_PET_RATE` | 行为指令超过 10 条/秒，宿主丢弃 |
| `E_AGENT_TIMEOUT` | 宿主处理超时（含确认等待） |
| `E_DATA_MISSING` | 目标文件不存在（应用没跑过或未启用对应功能） |
| `E_ARGS` | 参数非法（越界、id 格式不对、`--kind` 取值错） |
| `E_INTERNAL` | JSON 解析失败或清单不可读 |

## 安全边界（只读铁律）

- 不写文件、不启动应用、不联网、不 `eval`；唯一副作用是读磁盘。
- 单次读取上限 1 MB，从文件尾部截取；首行可能被字节截断，直接丢弃。
- `logs.tail` 默认把数据目录替换为 `<userData>`、home 替换为 `~`；`--raw` 是唯一关闭脱敏的开关。
- `state.get` 只返回 `settings` 与 `rev`，不含窗口坐标（`x/y/width/height`）。
- `--id` 走 `^[a-z0-9][a-z0-9-]{1,31}$` 校验，防止路径穿越。

## L3 本机 AI 伴聊（M2.6：单会话 + pi agent）

面板「陪伴 › 聊天」是**唯一会话**：没有会话列表，也没有「新建会话」。一只宠物只有一段对话，重启后接着聊；「重置」会清空 transcript 与展示历史。

- 会话保存在 `<userData>/agent/session.json`（v2 canonical；≤200 条 / 2MB）。只落 user / assistant / toolResult，去掉 system 与 provider 专属的 thinking / signature；旧 v1 自动迁移。切换 provider / 模型重建时从 canonical 重新 hydrate，工具调用与结果语义保留。
- 长对话按所选模型的 `contextWindow` / `maxTokens` 裁剪，按 assistant(toolCall)+toolResult 整组丢弃，保留最近消息；摘要单独存 `<userData>/agent/session-summary.json`，经 leading system 的 `history` section 注入（确定性本地压缩，不额外呼叫模型）。
- system 分两层：稳定身份/人设/性格进 `system`；记忆与场景/情绪/天气走 `sections`。场景/情绪变化只替换 sections，不重建 Agent；只有稳定 `system`、provider、模型、Key、能力配置或超时变化才重建。`sessionId` 固定为 `pet-main`。
- 超时：`timeoutMs` 只管单次模型请求；一次 run 另有 `runTimeoutMs` 总预算。面板聊天页「停止」走 `chat:abort`，取消/超时回滚整轮 transcript，不落 partial、不把宠物留在 thinking；运行中再次发送会进宿主 Agent 串行队列，当前 run 结束后处理。
- 工具、图片、thinking 能力来自模型目录或 `features`；未启用的能力不假装可用（图片未启用时返回 `E_AI_UNSUPPORTED`，工具关闭时在 system 明示）。
- 对话循环由宿主内嵌的 pi agent（`packages/pet-agent` → `vendor/pi-agent.mjs`）承担，工具由宿主执行；
- 插件 `ai-companion` 只负责人设、语音与把消息推回面板。

### 记忆、约定与工作日志（P2）

- `<userData>/companion/memory.json` 是 v2：facts 记录 `source` / `at` / `verifiedAt`；`agreements` 是用户约定的边界；`proposals` 是模型提出、等待用户确认的建议队列（≤5 条）。v1 自动迁移。
- 用户说「记住：…」直接写入 facts（source=`user`，带核实时间）；模型只能调用 `bot_remember` / `bot_add_rule` 调 `memory.propose` 生成待确认提议——确认前不写事实、不写约定。聊天页与「宠物 › 记忆」的确认卡才会让用户通过 `companion:memory` IPC 的 `resolveProposal` 落盘。
- 用户约定（≤30 条、单条 ≤160 字）只能由用户经面板/IPC 增删，作为稳定 system 前缀由 `ai-companion` 注入（优先级高于记忆与现场信息）；约定变更会重建 Agent，记忆摘要是 `sections.memory`，变化不重建。AI 对话只发送摘要，不发送整份记忆文件；云端 provider 启用时会发送摘要、约定和当前轮上下文。
- `<userData>/agent/worklog.jsonl` 是「它做过什么」：宿主从 pi-agent `tool_execution_end` 记工具名、成败、耗时，用户确认/忽略提议再记一条决定。只存白名单字段和固定标签，不写工具参数、聊天原文、文件内容或密钥；可查看/清空，不注入 prompt，不进遥测。清空全部记忆会连同约定和待确认提议一起清掉，工作日志单独清空。

### Bot 工具与审批（P3）

- 首批 Bot 工具在宿主 `src/bot/tools.js` 注册：`workspace_list/read/write`（只读/写 `<userData>/agent/bot/workspace` 内相对路径；越界、`..`、绝对路径、符号链接逃逸都返回 `E_WORKSPACE_PATH`；单文件读/写 128KB、总量 5MB、200 个文件）、`reminder_create`（复用 `assistant.quickAdd`）与 `open_url`（只接受 http/https）。它们只在宿主内执行，不加入 `agent.sock`/第三方插件权限，`run_command` 等未开放。
- 策略：低风险工具自动允许；`open_url` 是中风险 ask，每次在聊天页的审批卡里选择「允许一次 / 本会话允许 / 拒绝」。本会话允许写 `<userData>/agent/tool-policy.json`（绑定进程 sessionId，重启失效；只保留当前会话规则），面板可撤销；默认 10 分钟未选自动拒绝，按停止可取消等待。等待审批时 `runTimeoutMs` 暂停，不计入模型超时；宠物会收到 `waiting`。
- 审批卡由 `beforeToolCall` 驱动（pi-agent hook 经 `packages/pet-agent` 透传），显示人话说明、风险、来源与摘要，不显示工具参数原文。`bot:approval` IPC（`state` / `resolve` / `revoke` / `openWorkspace`）只给面板；模型、插件、外部 Agent 都没有写 `tool-policy.json` 的入口。面板隐藏时宿主另发系统通知 + 一行气泡。
- 工具结果经 `tool_execution_end` 仍只写固定标签、风险、决定（`allowed/denied/expired`）和耗时的 `worklog.jsonl`；不写 URL、文件内容或完整参数，也不进遥测。`--gate-bot` 覆盖这条全链路。

### 例程与后台任务（P4）

- `<userData>/agent/routines.json` 存例程（名称、任务说明、daily / interval / manual 触发、开关、预算、上次运行），`agent/jobs.json` 存任务（queued / running / waiting_approval / done / failed / cancelled / expired）。新例程默认关闭；单例程到点只入队一次，错过超过 grace（默认 30 分钟）不补跑，安静时段不触发，每日最多 24 次。
- 任务单并发、有预算（默认 120s、最多 8 次工具调用），`cancelJob` 会 abort 当前 session；重启恢复时 running/waiting_approval 记 `E_RESTARTED`、同例程排队只留最新、过期排队记 expired。任务用独立的 `agent/routines/<jobId>.session.json` 运行，结束即删，不写主对话 transcript；完成结果经聊天展示镜像回一条消息（不进主 Agent 上下文），摘要写工作日志。
- 入口在「设置 › 高级 › AI 例程」：列表、启停、立即运行、取消、删除、模板、新建。`bot:routines` 与 `bot:routines-changed` 是面板 IPC。模型可经高风险 ask 工具 `routine_create` 提议新建例程；必须用户在授权卡里「允许一次」才创建，不能本会话允许。
- `--gate-bot` 扩展覆盖假时钟触发、主 transcript 不变、结果交付/工作日志、budget 超时、取消、审批等待/超时自动拒绝，以及模型提议例程确认前不落盘。首批触发器只含 daily / interval / manual；场景/天气/收件箱/webhook 触发器留后续。

### 截图、自动朗读与技能模板（P5）

- `agent/voice.json` 可写 `autoRead: true`；默认 false。设置入口是聊天页「自动朗读」按钮（`voice:auto-read` IPC），`voice:status` 返回当前值。只朗读最终 assistant 回复，不改变手动朗读和 whisper 语音输入。
- 模型工具 `screen_capture` 截主屏发给当前模型：`src/bot/screen.js` 用 Electron `desktopCapturer`，长边 ≤1280、JPEG 72，拿不到权限/画面会报明确错误。**高风险，policy ask，不能本会话允许**；用户每次确认，summary 明示云端模型会把图片发到云端。
- 只有模型声明支持图片且 `features.images=true` 才允许：`beforeToolCall` 在能力关闭时直接 block，不截屏、不弹审批；开启后工具结果是 `text + image` 内容块（`session.js` 会把图片 base64 从 JSON 文本里剥离）。截图随工具结果留在当前主会话 transcript，不进 worklog、遥测或普通日志。
- 技能模板存 `<userData>/agent/skills.json`（`src/bot/skills.js`，≤20 条，纯数据不执行代码）：名称、说明、允许工具数组；空数组 = 不允许任何工具。设置 › 高级的「技能模板」可新建/删除/用一次（`bot:skills` IPC）。「用一次」调用 `routines.runAdHoc` 建一个 `source:"skill"` 的独立任务，`allowedTools` 在 `beforeToolCall` 里只缩小范围（未授权工具直接 block），结果回聊天，工作日志记「技能「名字」完成」。
- 模型只能通过高风险 ask 的 `skill_create` 提议保存技能，用户必须确认一次才能落盘，且不可本会话允许。`--gate-bot` 覆盖确认前不保存、确认后创建、`allowedTools` 拦截未授权工具与允许工具可用；并覆盖图片关闭 block、开启后审批/截图/图片进请求、默认关闭的自动朗读开关与真正的 voiceSpeak 调用，检查截图 base64 不进 worklog/遥测。用户手工选择本地图片上传仍未做。

### 配置

`<userData>/agent/ai.json`（v2；缺失用默认值；v1 的 `ollamaBaseUrl` 自动迁移）：

```json
{
  "version": 2,
  "provider": "ollama",
  "baseUrl": "http://127.0.0.1:11434",
  "model": "",
  "thinkingLevel": "off",
  "agentEndpoint": "",
  "timeoutMs": 60000,
  "runTimeoutMs": 600000,
  "cloudConsent": {},
  "features": { "tools": true, "images": false }
}
```

- `provider`：`ollama`、`custom`（OpenAI 兼容端点，含设置页内置的 Qwen/GLM/豆包/硅基流动预设）、`deepseek`、`moonshotai-cn` / `moonshotai`（Kimi）、`minimax-cn` / `minimax`（MiniMax）、`openai`。未知值回落 `ollama`。
- 本机 `ollama` 与 `custom` 的 `baseUrl` 只允许 loopback（`http`/`https`）；远程地址必须是 `https`。云端内置 provider 的端点由 pi-ai 目录决定，配置里的 `baseUrl` 会被忽略。
- 云端 provider 与远程 `custom` 需要用户先在「设置 › 通用 › AI 模型」勾选允许联网（`cloudConsent` 时间戳）；未同意返回 `E_AI_CONSENT`，不发请求。本机失败不会自动切云端。
- `model`：Ollama 为空时自动取 `/api/tags` 第一个；云端/自定义必须显式选择或填写，避免意外费用。
- `agentEndpoint` 指向外部 pi agent 服务（`POST {messages, tools} → {text, steps}`）；配置后优先转发，否则用内嵌 Agent。
- `timeoutMs` 是单次模型请求超时（1–300 秒）；`runTimeoutMs` 是一次 run 的总预算（1 秒–1 小时）；审批等待（P3）不占模型超时。
- `features.tools` / `features.images` 在「设置 › 通用 › AI 模型」可开关；本机 / 自定义模型还可通过 `features.contextWindow` / `features.maxTokens` 覆盖上下文估算（默认 128000 / 8192，当前不在面板展示）。
- API Key 不写进 `ai.json`：优先由 Electron `safeStorage` 加密存 `<userData>/agent/credentials.json`；`safeStorage` 不可用（未签名开发版）时，macOS 回退到 `/usr/bin/security` 写登录钥匙串；再不可用才只在本次进程内存保存。**门禁模式连 `safeStorage` 与系统钥匙串都禁用**（Key 只存本次进程内存），避免自动测试弹出 macOS 授权窗口。**AI 模型设置页是懒加载的**：启动和面板隐藏页渲染不会读取凭据；只有用户真的进入「设置 › 通用」时才会载入 AI 配置。渲染器只能写入新 Key，读取接口只返回 `hasKey` / 末四位。健康检查与模型目录查询都不回传明文。
- 聊天、记忆摘要、场景/情绪/天气、工具定义与结果在云端模型启用后会发送给所选 provider；API Key 只用于鉴权。聊天与模型文本不进遥测。

### 插件原语（`ai.chat` / `ui.push` / `voice`，内置专用）

| 方法 | 说明 |
|---|---|
| `ctx.ai.agent({system, sections, text}, cb)` | 单会话 Agent：`system` 是稳定前缀，`sections` 是每轮动态上下文（`memory` / `presence` 等，变化不重建）；`cb({ok, text})`；工具（`pet_*`）由宿主执行 |
| `ctx.ai.chat({messages, tools?, model?}, cb)` | 走当前配置模型服务的无状态单轮（只回 `{text, toolCalls}`，不执行工具；保留给自管循环的插件） |
| `ctx.ai.status(cb)` | `{ok, provider, label, cloud, configured, online, model, hasKey, consent, error, agent, capabilities, thinkingLevel, requestedThinkingLevel, runTimeoutMs}`（`ollama` 仍保留为兼容字段） |
| `ctx.ui.push({channel:'chat', payload:{id, role, text}})` | 推消息到面板；宿主写入展示镜像（≤40 条） |
| `ctx.voice.speak(text)` | 用系统 `say` 朗读（≤500 字，新的会打断旧的） |
| `ctx.voice.status(cb)` | `{tts, whisper, whisperBin, modelPath}` |

### 语音

- **输出**：默认不自动朗读；聊天页每条助手消息旁有 🔊，点击才读。音色/语速在 `<userData>/agent/voice.json`（`{voice:"Tingting", rate:180}`）。
- **输入**：聊天页麦克风按钮录音（16kHz WAV）→ 本机 whisper 转写。未安装时按钮禁用，安装方式：

```bash
brew install whisper-cpp
# 模型放到任意路径，然后写进 agent/voice.json：
# { "whisperBin": "whisper-cli", "modelPath": "/path/to/ggml-base.bin" }
```

也支持 `whisper` 与 `mlx_whisper`（检测顺序：配置的 `whisperBin` → `whisper-cli` → `whisper` → `mlx_whisper`）。

### 错误码

| 错误码 | 含义 |
|---|---|
| `E_AI_ENDPOINT` | 地址不符合出网策略（本机只 loopback；远程必须 https）或未知 provider |
| `E_AI_CONSENT` | 云端 / 远程自定义服务尚未同意联网 |
| `E_AI_NO_KEY` | 缺少 API Key |
| `E_AI_AUTH` | 401/403，Key 无效或无权限 |
| `E_AI_QUOTA` | 429 / 余额、配额不足 |
| `E_AI_DOWN` | 模型 / agent 服务不可用 |
| `E_AI_TIMEOUT` | 请求超时 |
| `E_AI_ABORTED` | 用户取消了这一轮（或外部宿主主动 abort） |
| `E_AI_NO_MODEL` | 没有模型或模型不存在；Ollama 需先 pull |
| `E_AI_BLOCKED` | 内容被 provider 拒绝 |
| `E_AI_UNSUPPORTED` | 当前模型不支持所需能力 |
| `E_AI_LARGE` | 响应体超过 8MB |
| `E_VOICE_NO_STT` | 本机未安装 whisper |
| `E_VOICE_NO_MODEL` | 未配置 whisper 模型路径 |
| `E_VOICE_STT` | 转写失败 |

默认聊天只在本机流转；启用并同意云端模型后，模型上下文会发送到用户选择的 provider。聊天与模型文本不写遥测（只记 `chat.turn` 的耗时/工具数/成败）。

## 映射到 MCP

清单字段与 MCP 工具定义一一对应，无需额外转换层：

| 本清单 | MCP |
|---|---|
| `tools[].id` | `name` |
| `tools[].title` | `description` 的标题部分 |
| `tools[].params` | `inputSchema`（已是 JSON Schema 形状） |
| `tools[].status` | `active` 才注册；`planned` 不暴露 |
| `tools[].permission` | 写入工具在 `tools/call` 前校验 |

`tools/call` 的实现只需按 id 分派到 `pet-tool` 同名命令；写入工具等执行层就绪后再接。

## 配置写入（M5）

`settings.set · telemetry.config.set · pack.switch · skin.swap · plugin.install/enable/disable/uninstall · tray.command`

已定义 `permission`（`agent.*.write`）、`confirmation: required`、`auditEvent: agent.tool`，但执行层未接通。按总纲 M5 实施：危险操作（卸载插件、退出应用）逐次确认，其余复用本文件描述的授权与审计。

## 维护

```bash
pnpm tools:gen     # 由 src/tools.ts 重新生成 tools.json
pnpm tools:check   # 字节级对比（pnpm test 已包含）
```

清单结构与权限覆盖由 `packages/contracts/src/tools.test.ts` 断言；CLI 行为由 `apps/desktop/tests/pet-tool.test.cjs` 用临时 userData 夹具验证。
