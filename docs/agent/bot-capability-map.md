# Bot 能力地图

> 范围：应用内嵌 Bot（主聊天、例程、技能）的当前入口、工具、授权、记忆上下文与数据边界。外部 Agent 的 24 项工具见 [`README.md`](README.md) 与 `docs/agent/tools.json`；两者属于不同信任域。
>
> 工具契约、参数与风险以 `apps/desktop/runtime/src/bot/tool-contracts.js` 为真源，能力发现以运行时 `CapabilityRegistry` 为真源。本页解释使用方式，不记录阶段计划或实施流水账。

## 1. 用户入口

| 你在哪 | 能做什么 |
|---|---|
| 陪伴聊天页（启用 `ai-companion` 后出现） | 对话、工具、审批卡、停止/清空、运行中插话、语音朗读；审批卡显示来源与授权范围 |
| 待办页 | 待办卡片、日程与已安排、插件任务；AI 的待办工具读写同一份助理数据 |
| 宠物 › 记忆 | 事实、约定、后续事项、临时免打扰与工作日志；删除或修改后下一轮不再注入对应内容 |
| 设置 › 通用 › AI 模型 | provider、模型、超时与图片输入；云端出网需显式同意 |
| 设置 › 高级 › AI 例程 | 新建、编辑、复制、启停、立即运行、取消、重试与产物；配置触发、工具白名单、预算和事件冷却 |
| 设置 › 高级 › 技能模板 | 说明与允许工具集；「用一次」创建独立任务，白名单只缩小权限 |
| 设置 › 高级 › 运行与授权 | 工具清单、生效授权与撤销、可读文件夹、最近运行、工作日志、待确认提示与插件贡献 |
| 设置 › 通用 › 数据与恢复 | 导出或导入备份、按域清理、打开数据目录、保存当前画面 |

## 2. 宿主工具

当前共有 76 个宿主工具：74 个 body 工具与 2 个 meta 工具。功能开关、模型能力和授权会缩小每轮实际可用的工具集。

默认聊天只常驻 `capability_search`、`pet_query`、`todo_list`。其余能力通过 `capability_search` 搜索后装载，或由路由提示预取；搜索不会绕过审批与工具白名单。

| 类别 | 工具 | 风险 / 默认策略 | 行为与边界 |
|---|---|---|---|
| 能力发现与带路 | `capability_search` `guide_start` | low / allow | 搜索当前可用能力；命中导览后由宿主导航、高亮并观察真实完成状态，模型和插件不能操作 DOM |
| 宠物控制 | `pet_move` `pet_follow` `pet_wander` `pet_pose` `pet_interact` `pet_say` `pet_query` `pet_play_action` `pet_story` `pet_extensions` | low / allow | 动作经真实仲裁与即时回执；剧情可查询、开始和停止；资料片可查询清单与已启用项详情；无匹配互动规则时返回 `no-rule` |
| 设置与状态写操作 | `pet_setting` `assistant_setting` `pet_scene` `pet_mood` `pet_extension_toggle` | high / ask | 每次确认，不可本会话允许；只开放白名单设置，资料片启停走事务并在失败时回滚 |
| 记忆与后续 | `bot_remember` `bot_add_rule` `bot_thread` `bot_attention` | low / allow | 记忆与约定只生成待确认提议；后续与免打扰写操作要求本轮用户明确提出，例程和技能不能调用 |
| 小桌子 | `workspace_list` `workspace_read` `workspace_write` | low / allow | 只读写 `<userData>/agent/bot/workspace`；拒绝路径逃逸，限制单文件与总容量 |
| 快速提醒 | `reminder_create` | low / allow | 从一句自然语言创建提醒，复用助理 quickAdd |
| 待办 | `todo_list` `todo_update` `todo_complete` `todo_delete` `todo_create` | low / allow | 读写同一份助理卡片；创建按内容幂等，完成走统一账本，删除才移除条目 |
| 提醒日程 | `reminder_list` `reminder_update` `reminder_delete` | low / allow | 读写同一份助理日程；修改时间或标题会清理当天触发去重状态 |
| 随手记 | `note_list` `note_update` `note_complete` `note_delete` `note_create` | low / allow | 保存无时间的一句话记录；创建时去除首尾空白并限制长度 |
| 插件任务 | `plugin_task_list` `plugin_task_complete` `plugin_task_fail` | low / allow | 只管理非 `pack:` 的插件任务记录，不执行插件代码 |
| 用户文件夹 | `user_folder_list` `user_folder_read` | medium / ask | 只读用户明确授权的文件夹；授权按 folder id 隔离，拒绝路径逃逸、二进制和超限文件 |
| 用户选图 | `user_pick_image` | medium / ask | 先确认，再由用户亲自选图；限制格式、尺寸与编码大小，图片只进入当轮模型请求 |
| 屏幕 | `screen_capture` | high / ask | 每次确认且不可本会话允许；要求模型与用户都开启图片能力 |
| 例程管理 | `routine_create` `routine_list` `routine_update` `routine_run` `routine_cancel` | create / update / run 为 high / ask；cancel 为 medium / ask；list 为 low / allow | 管理例程与任务；新建和关键写操作不可本会话允许，运行采用独立任务会话 |
| 技能模板 | `skill_create` `skill_list` `skill_update` `skill_use` `skill_remove` | create / update / use / remove 为 high / ask；list 为 low / allow | 模板是纯数据；「用一次」启动独立任务，允许工具只能缩小权限 |
| 插件管理 | `plugin_list` `plugin_logs` `plugin_set_enabled` | set_enabled 为 high / ask；list / logs 为 low / allow | 只返回白名单信息；可启停非核心插件，不安装、卸载、修改权限、配置或源码 |
| 工作日志 | `worklog_list` | low / allow | 只读白名单字段，不含工具参数、聊天原文或正文 |
| 运行回执 | `run_list` | low / allow | 只读运行元数据，不含 prompt、参数、正文或截图 |
| 自动化 | `automation_list` | low / allow | 只读事件类型、事件例程和去重计数，不返回去重键或原文，不修改配置 |
| 提醒规则 | `assistant_rule_list` `assistant_rule_update` | update 为 high / ask；list 为 low / allow | 只读规则摘要；更新只改明确给出的字段，失败不修改原规则 |
| 语音 | `voice_status` `voice_speak` `voice_auto_read` | speak 为 medium / ask；auto_read 为 high / ask；status 为 low / allow | 使用系统语音合成；状态不返回 whisper 或模型路径，语音转写只走面板 IPC |
| 入站 | `inbound_status` | low / allow | 只读入站配置；webhook token 只返回是否已配置，不返回原文 |
| 位置 | `location_get` `location_set` | set 为 high / ask；get 为 low / allow | 手动读取或设置位置并刷新天气；不自动定位、不改变天气来源 |
| 卡片 | `card_action` | low / allow | 支持稍后、忽略和撤销，统一走助理账本，不直接写卡片文件 |
| AI 状态 | `ai_status` | low / allow | 只读 provider、模型、配置与能力状态，不返回 Key、baseUrl 或凭据提示 |
| 宠物包 | `pet_pack_info` `pet_pack_switch` | switch 为 high / ask；info 为 low / allow | 查询或切换宠物包、皮肤与语言；不提供导入和删除，失败保留原状态 |
| 情境 | `pet_env_info` `pet_env_set` | set 为 high / ask；info 为 low / allow | 查询或设置手动、自动与停用情境；不修改情境内容、不伪造事件 |
| 外部链接 | `open_url` | medium / ask | 只允许 http/https；本会话授权精确限定 hostname |

高风险工具不能本会话允许。授权身份由会话来源、工具和精确范围组成；拒绝、超时或取消不会留下授权规则。第三方插件工具不能本会话允许，插件停用、卸载、重载或致命失败时会撤销对应授权。

## 3. 第三方插件工具

启用带 `contributions.botTools` 的插件后，宿主会动态生成 `plugin_*` 工具。它们不包含在上述 76 个宿主工具中，也不会进入外部 Agent 的工具清单。

- 模型通过 `capability_search` 发现并装载插件工具；例程或技能必须显式列出工具名。
- 宿主统一覆盖为中风险、每次确认、不可本会话允许；插件清单不能自行降低策略。
- 插件作者提供的名称、描述和 schema 会清洗并标为不可信说明；结果带来源标记，顶层图片结果不开放。
- 工具结果与工作日志记录插件来源，但不记录参数原文、正文或密钥。
- 插件停用或卸载后，工具立即从搜索和工具面消失；待审批终止，相关授权撤销，同名宿主工具不会被替代。

插件清单与作者接口见 [`../plugins/authoring.md`](../plugins/authoring.md)。

## 4. 上下文与记忆

- 稳定 system 包含人设、称呼与用户约定；约定变更会重建 Agent。
- 每轮 sections 按场景包含记忆、身体状态、例程与回忆信息；`recall` 根据当前输入现算，不使用远程向量库。
- 回忆结果包含相关事实、约定、近期话题、后续事项、已结束任务与工作日志，并有数量和长度上限。
- 删除或修改记忆后，下一轮读取当前状态，不继续使用缓存检索结果。
- 每次运行记录上下文清单，只存 id、长度和路径等元数据，不存 prompt、回复正文、记忆正文、文件内容或图片。

## 5. 运行、用量与调度

- `agent/runs.json` 保存有界运行回执：来源、状态、耗时、工具计数、等待、用量、上下文概要与插件来源；不保存原文、参数、结果、截图或 Key。
- 用量来自模型提供商；估算费用会明确标记，缺少用量时不填零。
- 主聊天运行中再次发送会在当前 Agent 的回合边界插话；外部 `agentEndpoint` 桥不支持该能力。
- 内嵌会话共享模型调度器：聊天优先于手动任务、技能、例程和事件，同级 FIFO；正在运行的任务不被中途抢占，等待中的任务可以取消。
- 停止、取消或超时不会撤销已经发生的工具副作用；已经产生的用量、工具计数和产物仍保留在回执中。

## 6. 数据与恢复

`bot/data-backup.js` 负责导出、校验、导入与按域清理，`bot:data` IPC 是面板入口。

- 备份只包含白名单域，不包含凭据、主会话、会话摘要、任务会话、聊天展示历史或任务原文。
- 导入先完成全量校验，再备份当前同域文件并原子写入；成功后需要重启，校验失败不写数据。
- 按域清理需要用户确认；运行中的任务与当前高风险授权不在清理范围内。
- API Key、webhook token、whisper 路径、聊天与工具原文不会经备份或只读状态工具暴露。

## 7. 验证

```bash
pnpm test
pnpm typecheck
pnpm gate:body
pnpm gate:bot
pnpm gate:bot-contrib
pnpm gate:b1
pnpm gate:b1-admin
pnpm gate:b1-tail
pnpm gate:w3
pnpm gate:all
```

`pnpm ai:eval --bot` 是可选的真模型场景评测，需要本机 Ollama 模型，不属于常规 CI。
