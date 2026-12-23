// body/providers/platform.js — host platform provider：外部链接、设置 / 插件 / 语音的边界，以及明确 not-applicable 的壳能力。
//
// 矩阵 §4.3–§4.4：NA 不是「还没写」，而是有理由的最终边界（notApplicable 必填 reason）。
// B1 第三波：voice / setting.ai 改 agent 并挂语音 / ai_status 工具（STT / API Key 仍保持 NA）。
"use strict";

const { defineProvider, tool } = require("./define.js");

module.exports = defineProvider({ id: "host.platform", kind: "host", group: "platform" }, [
  {
    id: "external.url",
    label: "打开链接",
    summary: "在默认浏览器打开一个 http / https 链接（ask 中风险；每次需用户确认，可本会话允许同 hostname）。",
    keywords: ["链接", "网页", "打开", "url", "open_url", "浏览器"],
    kind: "agent",
    tools: [tool("open_url", "act", null)],
  },
  {
    id: "setting.pet",
    label: "宠物设置",
    summary: "用 pet_setting 修改白名单内的宠物设置：安静模式、漫游、感知、自动面板、3D / 微表情 / 科技流光 / 显示器 / HUD / 星环双击等 boolean 开关与 calm / normal / lively 节奏（高风险，每次需用户确认，不可本会话允许）；窗口置顶 / 穿透 / 尺寸无上限只能用户自己设置。",
    keywords: ["宠物设置", "节奏", "安静模式", "quiet", "tempoPreset", "pet_setting", "setting"],
    kind: "agent",
    read: { digest: ["settings"] },
    tools: [tool("pet_setting", "act", "pet")],
    notApplicable: [
      { action: "设置 alwaysOnTop / clickThrough / petSizeUnlimited", reason: "窗口置顶 / 穿透 / 尺寸无上限属于窗口壳，只能用户自己设置，永远不给 Bot" },
    ],
  },
  {
    id: "setting.assistant",
    label: "助理设置",
    summary: "用 assistant_setting 修改白名单内的助理 boolean 开关：reminders、weather、notifications、systemNotify、autoScene、frontmostApp（高风险，每次需用户确认，不可本会话允许）。",
    keywords: ["助理设置", "通知总开关", "自动场景", "前台感知", "assistant_setting", "setting"],
    kind: "agent",
    read: { digest: ["settings"] },
    tools: [tool("assistant_setting", "act", "assistant")],
  },
  {
    id: "setting.ai",
    label: "AI 模型设置",
    summary: "用 ai_status 只读查看 AI 模型状态：provider / 模型 / 是否云端 / 是否配置 Key / 同意状态 / 在线与错误 / 工具与图片能力 / 思考档位与超时；不返回 Key 提示、baseUrl 或任何凭据，也不写配置（配置由用户在「设置 › 通用 › AI 模型」里管理）。",
    keywords: ["AI 设置", "AI 模型", "AI 状态", "ai_status", "模型", "provider", "model", "consent"],
    kind: "agent",
    tools: [tool("ai_status", "read", null)],
    notApplicable: [
      { action: "读写 API Key", reason: "密钥永不给 Bot，只能在设置页由用户填写（只写不读）" },
    ],
  },
  {
    id: "plugin",
    label: "插件管理",
    summary: "用 plugin_list 查看插件清单与启用状态、plugin_logs 读取指定插件的日志尾部，plugin_set_enabled 启用 / 停用插件（高风险，每次需用户确认，不可本会话允许；同值幂等）；安装 / 卸载只能由用户在「设置 › 宠物 › 插件」与发现页操作。",
    keywords: ["插件", "插件管理", "插件清单", "插件日志", "plugin", "plugin_list", "plugin_logs", "plugin_set_enabled", "启停"],
    kind: "agent",
    tools: [
      tool("plugin_list", "read", null),
      tool("plugin_logs", "read", null),
      tool("plugin_set_enabled", "act", null),
    ],
    notApplicable: [
      { action: "install / uninstall 插件", reason: "安装 / 卸载插件是用户 UI 专属，Bot 不提供" },
    ],
  },
  {
    id: "voice",
    label: "语音",
    summary: "用 voice_status 只读查看语音状态（TTS 是否可用、是否装了转写、自动朗读开关），用 voice_speak 让宠物朗读一段文字（中风险，需确认），用 voice_auto_read 打开 / 关闭自动朗读（高风险，每次需用户确认）；转写（STT）不开放。",
    keywords: ["语音", "朗读", "语音状态", "自动朗读", "voice", "voice_status", "voice_speak", "voice_auto_read", "tts", "autoRead", "speak"],
    kind: "agent",
    tools: [
      tool("voice_status", "read", null),
      tool("voice_speak", "act", null),
      tool("voice_auto_read", "act", null),
    ],
    notApplicable: [
      { action: "语音转写（STT）", reason: "隐私边界：转写只走面板 IPC，不暴露给 Bot" },
    ],
  },
  {
    id: "window",
    label: "窗口壳",
    summary: "显示 / 隐藏 / 退出 / 穿透 / 焦点是窗口壳能力，归宿主与用户，不给 Bot。",
    keywords: ["窗口", "显示", "隐藏", "退出", "穿透", "焦点", "window"],
    kind: "not-applicable",
    notApplicable: [
      { action: "显示 / 隐藏 / 退出 / 穿透 / 焦点", reason: "窗口壳交互归宿主与用户，不给 Bot（§3.6）" },
    ],
  },
  {
    id: "tray",
    label: "托盘菜单",
    summary: "托盘菜单、召回与退出归宿主壳；`tray.command` 只是规划中的外部 Agent 工具，不对 Bot 开放。",
    keywords: ["托盘", "菜单", "tray", "召回"],
    kind: "not-applicable",
    notApplicable: [
      { action: "触发托盘命令 / 召回 / 退出", reason: "托盘是宿主壳；不给 Bot 窗口 / 托盘 / 焦点能力" },
    ],
  },
  {
    id: "external.agent",
    label: "外部 Agent 通道",
    summary: "外部本地 Agent（agent.sock）是另一信任域，不共享 Bot 工具与审批。",
    keywords: ["外部 Agent", "agent.sock", "external", "桥"],
    kind: "not-applicable",
    notApplicable: [
      { action: "调用外部 Agent / 共享工具与授权", reason: "外部 Agent 是另一信任域，不共享工具与审批" },
    ],
  },
  {
    id: "data.backup",
    label: "数据备份与恢复",
    summary: "数据导出 / 导入 / 按域清理只由用户在「设置 › 通用 › 数据与恢复」操作（bot:data）。",
    keywords: ["备份", "导出", "导入", "数据", "backup"],
    kind: "not-applicable",
    notApplicable: [
      { action: "导出 / 导入 / 按域清理数据", reason: "仅用户 UI（bot:data）可做，Bot 不挂工具" },
    ],
  },
  {
    id: "telemetry",
    label: "遥测",
    summary: "遥测配置只由用户 UI 修改；Bot 不读写遥测数据。",
    keywords: ["遥测", "telemetry", "隐私"],
    kind: "not-applicable",
    notApplicable: [
      { action: "读取遥测 / 修改遥测配置", reason: "遥测配置只由用户 UI 修改，Bot 不读写遥测" },
    ],
  },
  {
    id: "app.capture",
    label: "保存当前画面",
    summary: "保存当前画面（app:save-capture）是用户 UI 能力，不给 Bot。",
    keywords: ["保存画面", "截图存档", "capture"],
    kind: "not-applicable",
    notApplicable: [{ action: "保存当前画面", reason: "用户 UI 能力（app:save-capture），Bot 不暴露" }],
  },
  {
    id: "app.about",
    label: "关于小羯",
    summary: "查看版本与产品信息（app:about）是用户 UI 能力，不给 Bot。",
    keywords: ["关于", "版本", "about"],
    kind: "not-applicable",
    notApplicable: [{ action: "查看关于 / 版本", reason: "用户 UI 能力（app:about），Bot 不暴露" }],
  },
  {
    id: "app.dataDir",
    label: "打开数据目录",
    summary: "打开数据目录（app:open-data-dir）是用户 UI 能力，不给 Bot。",
    keywords: ["数据目录", "data dir"],
    kind: "not-applicable",
    notApplicable: [{ action: "打开数据目录", reason: "用户 UI 能力（app:open-data-dir），Bot 不暴露" }],
  },
  {
    id: "app.loginItem",
    label: "开机自启",
    summary: "开机自启（app:login-item）是用户 UI 能力，不给 Bot。",
    keywords: ["开机自启", "login item"],
    kind: "not-applicable",
    notApplicable: [{ action: "设置开机自启", reason: "用户 UI 能力（app:login-item），Bot 不暴露" }],
  },
  {
    id: "app.onboarded",
    label: "新手引导",
    summary: "新手引导与完成状态是用户 UI 能力，不给 Bot。",
    keywords: ["引导", "新手", "onboarding"],
    kind: "not-applicable",
    notApplicable: [{ action: "重放 / 修改新手引导", reason: "用户 UI 能力（onboarded 状态），Bot 不暴露" }],
  },
  {
    id: "chat",
    label: "聊天会话管理",
    summary: "聊天历史、清空与中止由面板与宿主管理，不属于身体能力。",
    keywords: ["聊天", "历史", "清空", "中止", "chat"],
    kind: "not-applicable",
    notApplicable: [{ action: "读取 / 清空 / 中止聊天历史", reason: "会话由面板与宿主管理，不属于身体能力" }],
  },
]);
