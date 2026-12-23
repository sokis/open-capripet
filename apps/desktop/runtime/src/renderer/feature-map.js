// feature-map.js — 应用内「能做什么」：功能地图的唯一用户视角数据源。
//
// 只改这个文件，面板里的地图与《功能地图》文档就能对上；入口 `to` 用面板页名，
// 由 assistant.js 的 LEGACY_VIEW/LEGACY_SUB 解析。门禁 --gate-onboard 会读 debug()
// 校验条目数、id 唯一、跳转目标合法，并真实点一次跳转。
(function () {
  // [分组名, [{ id, title, desc, to?, note?, where? }]]
  /** @type {Array<[string, Array<{ id: string, title: string, desc: string, to?: string, note?: string, where?: string }>]>} */
  const GROUPS = [
    ["宠物互动", [
      { id: "pet-click", title: "点一下", desc: "它会回应你：转头、冒一句、换个动作", where: "宠物身上" },
      { id: "pet-drag", title: "拖拽 / 抛掷", desc: "提到任意角落，松手有惯性和落地", where: "宠物身上" },
      { id: "pet-ring", title: "双击 / 右键", desc: "打开星环，点光点选动作，再双击收起", where: "宠物身上" },
      { id: "pet-wheel", title: "滚轮 / 长按", desc: "滚轮能摸头，长按蓄力后跳一下", where: "宠物身上" },
      { id: "pet-tempo", title: "节奏快慢", desc: "慢一点 / 正常 / 活泼一点：只改动作之间的停顿", to: "settings" },
      { id: "pet-mood", title: "换心情", desc: "陪伴页的心情胶囊：手动指定，或回到自动", to: "chat" },
    ]],
    ["助理与提醒", [
      { id: "remind-quick", title: "一句话提醒", desc: "待办页输入「15 分钟后提醒我喝水」，到点头顶弹卡片", to: "todo" },
      { id: "remind-card", title: "到点卡片", desc: "完成 / 稍后 / 忽略，误点了还能撤销", to: "todo" },
      { id: "remind-rules", title: "主动提醒规则", desc: "久坐起身、CPU 过高、夜里收尾、出门带伞", to: "settings", note: "规则暂不可自定义" },
      { id: "remind-events", title: "日程事件", desc: "按日期时间记一条，到点提醒", to: "todo" },
      { id: "notify-in", title: "通知接入", desc: "webhook / 文件投递 / 邮件（默认关闭）", to: "advanced" },
      { id: "scene-auto", title: "场景与情绪", desc: "自动判定工作 / 在家 / 外出，也能在通用设置里手动改", to: "settings" },
    ]],
    ["内容与外观", [
      { id: "dlc", title: "资料片（DLC）", desc: "3 个内置内容包，启用后叠加新动作", to: "packs", note: "默认关闭" },
      { id: "dlc-story", title: "剧情播放", desc: "资料片详情里按步骤播一段小剧情", to: "packs" },
      { id: "packs-skins", title: "宠物包 / 皮肤", desc: "切换宠物包与皮肤，热切换失败会回退", to: "packs" },
      { id: "envs", title: "情境包", desc: "专注 / 深夜 / 雨天，调漫游与台词倍率", to: "advanced" },
      { id: "identity", title: "称呼与语言", desc: "给它起名、设定它怎么叫你；中英台词", to: "settings" },
    ]],
    ["插件", [
      { id: "plugins-center", title: "插件管理", desc: "安装 / 启用 / 停用 / 卸载 / 查看日志", to: "plugins" },
      { id: "plugins-examples", title: "随包示例", desc: "10 个示例插件，一键安装直接能跑", to: "plugins" },
      { id: "plugins-dev", title: "开发模式", desc: "目录热重载 + AI 收件箱，不写 store", to: "plugins" },
      { id: "plugins-contrib", title: "插件贡献", desc: "插件可以加托盘项、面板卡片、定时任务", to: "plugins" },
    ]],
    ["AI 与 Agent", [
      { id: "chat", title: "聊天陪伴", desc: "单会话对话，工具能真实驱动宠物", to: "chat", note: "可配置本机或云端模型" },
      { id: "voice-tts", title: "语音朗读", desc: "点回复旁的喇叭才读，不自动出声", to: "chat" },
      { id: "voice-stt", title: "语音输入", desc: "录音转文字，走面板 IPC", to: "chat", note: "需要 whisper" },
      { id: "agent", title: "外部 Agent", desc: "本机 socket + 默认全拒绝的 pet.* 授权", to: "advanced" },
      { id: "ai-config", title: "AI 模型", desc: "本机或云端模型、Key 存系统钥匙串、聊天不进遥测", to: "settings", note: "云端需显式同意" },
    ]],
    ["设置与数据", [
      { id: "pet-settings", title: "宠物设置", desc: "宠物包 / 皮肤 / 语言 / 情境 / 外观开关 / 尺寸", to: "packs" },
      { id: "advanced", title: "高级与开发者", desc: "远程情绪、天气位置、诊断与开发", to: "advanced" },
      { id: "data", title: "数据与恢复", desc: "设置与记录都在本机，不静默删除", to: "settings" },
      { id: "about", title: "关于小羯", desc: "版本、运行环境、当前宠物包与数据目录", to: "settings" },
      { id: "capture", title: "截图", desc: "设置 › 通用或菜单栏「系统与数据」保存当前画面", to: "settings" },
      { id: "tray", title: "隐藏 / 退出", desc: "菜单栏里控制显隐、尺寸、分组设置和退出", where: "菜单栏" },
    ]],
  ];
  const ALLOWED = new Set(["todo", "chat", "packs", "plugins", "advanced", "settings", "general", "map", "memory", "rules", "stories"]);
  const FEATURE_TARGETS = { memory: "pet.memory", rules: "assistant.rules", stories: "pet.stories" };
  let NAV = null;

  function entries() {
    return GROUPS.flatMap(([group, items]) => items.map((it) => ({ ...it, group })));
  }

  function init(nav) {
    NAV = nav || null;
    document.addEventListener("click", (e) => {
      const btn = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest("[data-map-jump]"));
      if (!btn) return;
      e.preventDefault();
      const to = btn.dataset.mapJump;
      if (!ALLOWED.has(to) || !NAV) return;
      if (typeof NAV.setView === "function") NAV.setView(to);
      if (typeof NAV.render === "function") NAV.render();
    });
  }

  // 旧地图的「去看看」不能通向已停用的可选能力：AI 伙伴默认关闭时 chat 页根本不存在；
  // 更别安静地退回待办页冒充跳转成功。目标不可用时只留行和「未启用」，由发现页负责开启。
  function targetUnavailable(to) {
    if (!to || !NAV || !NAV.S) return false;
    const S = NAV.S;
    if (to === "chat") {
      return !(S.plugins || []).some((p) => p && p.enabled !== false && p.builtin
        && (p.panel || []).some((c) => c && c.zone === "main" && c.kind === "chat"));
    }
    const featureId = FEATURE_TARGETS[to];
    return !!(featureId && S.features && S.features[featureId] === false);
  }

  function render(el, opts) {
    if (!el) return;
    const esc = (opts && opts.esc) || ((s) => String(s == null ? "" : s));
    const rows = (items) => items.map((it) => `<div class="row" data-map-id="${esc(it.id)}">
      <div style="flex:1;min-width:0"><div class="lab">${esc(it.title)}${it.note ? `<span class="ghint">${esc(it.note)}</span>` : ""}</div>
      <div class="desc">${esc(it.desc)}</div></div>
      ${it.to
        ? (targetUnavailable(it.to)
          ? `<span class="desc" data-map-unavailable="${esc(it.to)}" title="先在设置 › 发现中启用">未启用</span>`
          : `<button class="btn" data-map-jump="${esc(it.to)}">去看看</button>`)
        : `<span class="desc" style="white-space:nowrap">${esc(it.where || "宠物 / 菜单栏")}</span>`}
    </div>`).join("");
    el.innerHTML = `<div class="setgroup"><div class="ghead">全部玩法</div>
      <div class="desc">点「去看看」直接跳到对应入口；显示「未启用」的，去上方发现页开启；没有按钮的，在宠物身上或菜单栏里做。</div></div>`
      + GROUPS.map(([group, items]) => `<div class="setgroup"><div class="ghead">${esc(group)}<span class="ghint">${items.length} 项</span></div>
        <div class="rows">${rows(items)}</div></div>`).join("");
  }

  /** 门禁读取的快照：条目数、分组数、id 与跳转目标（不碰 DOM）。 */
  function debug() {
    const list = entries();
    return {
      count: list.length,
      groups: GROUPS.length,
      ids: list.map((x) => x.id),
      jumps: list.map((x) => ({ id: x.id, to: x.to || null })),
      allowed: [...ALLOWED],
    };
  }

  window.PanelFeatureMap = { GROUPS, entries, init, render, debug };
})();
