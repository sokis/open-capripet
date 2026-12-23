// panel-views.js — 面板「设置 › 通用 / 宠物 / 设置 › 高级与开发者」三个视图。
// 经典脚本，在 assistant.js 之前加载；共享状态与工具由 createPanelViews 注入。
(function () {
  function createPanelViews({ S, $, esc, viewBusy, setView, render }) {
    let packsSig = '';
    let advancedSig = '';
    let settingsSig = '';
    let dataOpen = false; // 「数据与恢复」低频工具组默认折叠；重绘时沿用上次展开态
    // 折叠区在每 2s 重绘时保留展开状态。
    const foldOpen = { location: false, protocol: false };
    let pendingLocationOpen = false; // 从顶部「天气」直达高级页时，展开天气位置

    // 功能地图的点击跳转要复用面板的 setView/render，不另开导航通道。
    if (window.PanelFeatureMap) window.PanelFeatureMap.init({ S, setView, render });

    const SET_GROUPS = [
      ['提醒', [
        ['reminders', '主动提醒', '按时间、日程、场景与天气触发'],
        ['weather', '天气与场景化提示', 'Open-Meteo 公开接口，30 分钟缓存'],
        ['notifications', '入站通知总开关', '关闭后 webhook / 文件投递 / Mail 都不接收；单项开关在高级页'],
        ['systemNotify', '系统通知', '窗口在后台时走 macOS 通知中心；点击通知打开面板'],
        ['autoPanel', '卡片到达时自动打开面板', '提醒卡片到点时自动展开助理面板', 'pet-toggle'],
      ]],
      ['感知', [
        ['autoScene', '自动场景切换', '关闭后保持手动选定的场景'],
        ['frontmostApp', '前台应用感知', 'lsappinfo 读取前台 App，无需授权'],
      ]],
    ];

    // ---------- 宠物：包 / 皮肤 / 基础互动 ----------
    function renderPacks() {
      const el = $('#packs-inner');
      if (!el || viewBusy(el)) return;
      const info = S.packInfo;
      if (!info || info.ok === false) {
        el.innerHTML = `<div class="note">宠物包信息不可用${info && info.error ? '：' + esc(info.error) : ''}</div>`;
        return;
      }
      // 宠物包用两列卡片网格：当前宠物置顶高亮，激活时整张卡就是切换按钮。
      const initialOf = (name) => {
        const chars = Array.from(String(name || '?').trim() || '?');
        if (/^[A-Za-z]$/.test(chars[0])) {
          return (chars[0] + (chars[1] && /[A-Za-z]/.test(chars[1]) ? chars[1] : '')).toUpperCase();
        }
        return chars[0];
      };
      const toneOf = (id) => {
        // FNV-1a 取高位：简单 *31 取模会让大多数 id 落在同一色（实测 11 个包 8 个撞色）。
        let h = 2166136261;
        for (const ch of String(id || '')) {
          h ^= ch.codePointAt(0);
          h = Math.imul(h, 16777619);
        }
        return ((h >>> 0) >>> 16) % 4;
      };
      const packs = [...(info.packs || [])].sort((a, b) => Number(!!b.active) - Number(!!a.active));
      const activePack = packs.find((p) => p.active);
      let html = `<div class="section pack-head">宠物包
        <span class="pack-count">${packs.length} 个${activePack ? ` · 当前 ${esc(activePack.name || activePack.id)}` : ''}</span></div>
        <div class="pack-grid">`;
      const portraitOf = (id) => (
        window.PanelPortraits && typeof window.PanelPortraits.get === 'function'
          ? window.PanelPortraits.get(id) : null);
      for (const p of packs) {
        const name = p.name || p.id;
        const active = !!p.active;
        const portrait = portraitOf(p.id);
        // 头像：拿到真实肖像就铺图（主色走 --tint 给底色），没拿到继续显示首字色块。
        const ava = portrait
          ? `<span class="pack-ava has-art" data-tone="${toneOf(p.id)}" style="--tint:${portrait.tint}" aria-hidden="true"><img src="${esc(portrait.src)}" alt="" draggable="false"></span>`
          : `<span class="pack-ava" data-tone="${toneOf(p.id)}" aria-hidden="true">${esc(initialOf(name))}</span>`;
        html += `<button type="button" class="pack-card ${active ? 'is-active' : ''}" data-cmd="pack-switch" data-id="${esc(p.id)}"
          aria-pressed="${active}" aria-label="${esc(name)}${active ? '（使用中）' : '，点击切换'}" title="${esc(name)}">
          ${ava}
          <span class="pack-info">
            <span class="pack-title"><span class="pack-name">${esc(name)}</span>${active ? '<span class="pack-on">使用中</span>' : ''}</span>
            <span class="pack-meta">${p.builtin ? '内置' : '已安装'} · v${esc(p.version || '-')}</span>
          </span>
        </button>`;
      }
      html += `<button type="button" class="pack-card pack-add" data-cmd="pack-import" aria-label="导入宠物包或外部宠物">
        <span class="pack-ava add" aria-hidden="true">＋</span>
        <span class="pack-info">
          <span class="pack-title"><span class="pack-name">导入宠物包</span></span>
          <span class="pack-meta">宠物包 / 外部宠物</span>
        </span>
      </button></div>`;
      html += `<div class="section" style="margin-top:12px">皮肤</div><div class="pills">
        <button class="pill ${!info.skinId ? 'on' : ''}" data-cmd="skin-switch" data-id="">默认</button>
        ${(info.skins || []).map((s) => `<button class="pill ${info.skinId === s.id ? 'on' : ''}" data-cmd="skin-switch" data-id="${esc(s.id)}">${esc(s.name || s.id)}</button>`).join('')}</div>`;
      const langs = info.languages || [];
      if (langs.length) {
        const LANG = { zh: '中文', en: 'English' };
        html += `<div class="section" style="margin-top:12px">语言</div><div class="pills">
          ${langs.map((c) => `<button class="pill ${info.language === c ? 'on' : ''}" data-cmd="pack-language" data-id="${esc(c)}">${esc(LANG[c] || c.toUpperCase())}</button>`).join('')}</div>`;
      }
      const envs = info.envs || [];
      if (envs.length) {
        html += `<div class="section" style="margin-top:12px">情境</div><div class="desc">情境只调速度 / 气泡 / 微动作倍率，不改变场景判定</div>
          <div class="pills" style="margin:6px 0">
            <button class="pill ${!info.manualEnv ? 'on' : ''}" data-cmd="env-manual" data-id="">自动</button>
            ${envs.map((e) => `<button class="pill ${info.manualEnv === e.id ? 'on' : ''}" data-cmd="env-manual" data-id="${esc(e.id)}">${esc(e.name || e.id)}</button>`).join('')}
          </div><div class="rows">${envs.map((e) => {
            const on = !e.disabled;
            return `<div class="row"><div class="lab">启用 ${esc(e.name || e.id)}</div>
              <button class="sw ${on ? 'on' : ''}" role="switch" aria-checked="${on}" data-cmd="env-toggle" data-id="${esc(e.id)}" aria-label="启用 ${esc(e.name || e.id)}"></button></div>`;
          }).join('')}</div>`;
      }
      const ps = S.petSettings || {};
      const rows = [
        ['alwaysOnTop', '窗口置顶'], ['clickThrough', '鼠标穿透（空白处）'],
        ['roam', '自主溜达'], ['aware', '感知全局鼠标'],
      ];
      html += `<div class="section" style="margin-top:12px">基础互动</div><div class="rows">`;
      for (const [key, label] of rows) {
        html += `<div class="row"><div class="lab">${esc(label)}</div>
          <button class="sw ${ps[key] === true ? 'on' : ''}" role="switch" aria-checked="${ps[key] === true}" data-cmd="pet-toggle" data-id="${esc(key)}" aria-label="${esc(label)}"></button></div>`;
      }
      const lookRows = [
        ['ringOnDoubleClick', '双击 / 右键打开星环'],
        ['threeD', '3D 立体光照 / 视差'],
        ['micro', '灵动小动作（微表情 / 粒子）'],
        ['tech', '科技流光 / 昼夜色温'],
        ['monitor', '系统状态联动（CPU / 内存 / 磁盘）'],
        ['hud', '显示状态数值（HUD）'],
      ];
      html += `</div><div class="section" style="margin-top:12px">外观与行为</div><div class="rows">`;
      for (const [key, label] of lookRows) {
        html += `<div class="row"><div class="lab">${esc(label)}</div>
          <button class="sw ${ps[key] === true ? 'on' : ''}" role="switch" aria-checked="${ps[key] === true}" data-cmd="pet-toggle" data-id="${esc(key)}" aria-label="${esc(label)}"></button></div>`;
      }
      const unlimited = !!(S.petSettings && S.petSettings['petSizeUnlimited']);
      const curW = Math.max(96, unlimited
        ? Math.round(S.petWidth || 128)
        : Math.min(600, Math.round(S.petWidth || 128)));
      html += `</div><div class="section size-head" style="margin-top:12px">尺寸${unlimited ? '<span class="size-unlock-badge">无限尺寸已解锁</span>' : ''}<output id="pet-size-value" for="pet-size-range" class="size-value">${curW} px</output></div>
        <input type="range" id="pet-size-range" class="size-range" data-pet-size="1" data-unlimited="${unlimited ? '1' : '0'}" min="96" max="${unlimited ? 4096 : 600}" step="1" value="${curW}" aria-label="宠物大小" aria-valuetext="${curW} 像素">
        <div class="size-ends" aria-hidden="true"><span>96</span><span>${unlimited ? '无上限' : '600'}</span></div>
        <div class="pills size-presets">
        ${[[96, '小 96'], [128, '中 128'], [160, '大 160'], [600, '超大 600']].map(([pt, label]) =>
          `<button class="pill ${curW === pt ? 'on' : ''}" data-cmd="pet-size" data-id="${pt}" aria-pressed="${curW === pt}">${label}</button>`).join('')}</div>
        ${unlimited ? `<div class="size-any-row"><label for="pet-size-any">无上限尺寸</label>
          <input id="pet-size-any" class="size-any" type="number" min="96" step="1" inputmode="numeric" value="${curW}" aria-label="自定义尺寸（无上限）">
          <span class="size-any-unit">px</span>
          <button class="pill" data-cmd="pet-size-apply">应用</button>
          <button class="btn quiet" data-cmd="pet-size-lock">恢复 600 上限</button></div>` : ''}
        <button hidden data-cmd="pet-size-unlock" tabindex="-1" aria-hidden="true"></button>`;
      html += `<div class="section" style="margin-top:12px">插件</div>
        <button class="btn" data-cmd="open-plugins" style="width:100%">打开插件管理与开发</button>`;
      // 内容扩展包（DLC）：渲染交给独立模块，避免把视图撑大。
      if (window.panelExtensions) html += window.panelExtensions.render(S.extensions || [], esc);
      if (html !== packsSig) { packsSig = html; el.innerHTML = html; }
      // 懒加载：只有真正停在「宠物 › 宠物包」页才解码头像。render() 里本函数先于 .view.on
      // 切换执行，所以以 S 的目标视图为准（S 缺 view 字段时再用 DOM 态兜底）；否则切到宠物页
      // 要等下一次刷新才开始取图，而在待办/聊天等其他页时会白解码大图集造成卡顿。
      const hasView = S && typeof S.view === 'string';
      const targetPacks = S.view === 'pet' && S.subs && S.subs.pet === 'packs';
      const viewVisible = hasView
        ? targetPacks
        : !!($('#view-packs') && $('#view-packs').classList.contains('on'));
      // 真实头像异步就绪后只重绘宠物页；用户在其他页时不打断（切回宠物页会用缓存直接铺图）。
      if (viewVisible && window.PanelPortraits && typeof window.PanelPortraits.ensure === 'function') {
        window.PanelPortraits.ensure(packs, () => {
          const view = $('#view-packs');
          if (view && view.classList.contains('on')) renderPacks();
        });
      }
    }

    // ---------- 设置：称呼 / 通用项 ----------
    function renderSettings() {
      if (viewBusy($('#view-settings'))) return;   // 正在切开关时不重绘
      const b = S.brief;
      if (!b) return;
      // 先读旧 DOM 的展开态：点内部按钮/开关会触发整页重绘，已展开的数据区不应被收起。
      const prevDataFold = /** @type {HTMLDetailsElement | null} */ ($('#settings-inner details[data-fold="settings-data"]'));
      if (prevDataFold) dataOpen = prevDataFold.open;
      const id = (S.packInfo && S.packInfo.identity) || {};
      const defName = id.packPetName || (S.packInfo && S.packInfo.packName) || '当前宠物';
      const defAddr = id.packAddress || '你';
      let html = `<div class="setgroup"><div class="ghead">称呼</div><div class="rows">
        <div class="row"><div style="flex:1;min-width:0"><div class="lab">宠物名字（我叫它）</div>
        <div class="desc">留空用宠物包默认名：${esc(defName)}</div></div>
        <input id="ident-pet" maxlength="20" autocomplete="off" spellcheck="false" value="${esc(id.petNameOverride || '')}" placeholder="${esc(defName)}" aria-label="宠物名字" style="width:130px"></div>
        <div class="row"><div style="flex:1;min-width:0"><div class="lab">它怎么叫我</div>
        <div class="desc">台词里的 {address} 和 AI 对话会用它；留空用包默认（${esc(defAddr)}）</div></div>
        <input id="ident-addr" maxlength="20" autocomplete="off" spellcheck="false" value="${esc(id.addressOverride || '')}" placeholder="${esc(defAddr)}" aria-label="它对我的称呼" style="width:130px"></div>
      </div>
      <div class="field" style="margin-top:8px"><button class="btn primary" data-cmd="identity-save">保存称呼</button>
      <button class="btn quiet" data-cmd="identity-reset">恢复默认</button></div>
      <div class="desc">只影响气泡台词、AI 对话和托盘里指代这只宠物的文案；产品名「小羯桌宠」不变。</div></div>`;
      const aiOn = (S.plugins || []).some((p) => p && p.id === "ai-companion" && p.enabled === true);
      if (aiOn) html += `<div id="ai-models-inner"></div>`;
      for (const [title, rows] of SET_GROUPS) {
        html += `<div class="setgroup"><div class="ghead">${title}</div><div class="rows">`;
        for (const [key, label, desc, toggle] of rows) {
          const isPet = toggle === 'pet-toggle';
          const on = isPet ? !!(S.petSettings && S.petSettings[key] === true) : b.settings[key] !== false;
          html += `<div class="row"><div style="flex:1;min-width:0"><div class="lab">${esc(label)}</div><div class="desc">${esc(desc)}</div></div>
            <button class="sw ${on ? 'on' : ''}" role="switch" aria-checked="${on}" data-cmd="${isPet ? 'pet-toggle' : 'toggle'}" data-id="${esc(key)}" aria-label="${esc(label)}"></button></div>`;
        }
        html += `</div></div>`;
      }
      const scenes = b.scenes || [];
      html += `<div class="setgroup"><div class="ghead">场景</div><div class="rows">
        <div class="row stack"><div style="flex:1;min-width:0"><div class="lab">手动场景</div>
        <div class="desc">当前：${esc(b.sceneLabel || '-')}${b.manual ? '（手动覆盖）' : '（自动判定）'}；手动覆盖 120 分钟后回到自动</div></div>
        <div class="pills"><button class="pill ${!b.manual ? 'on' : ''}" data-cmd="auto-scene" aria-label="自动判定">自动</button>${scenes.map((s) =>
          `<button class="pill ${b.manual && b.scene === s.id ? 'on' : ''}" data-cmd="scene" data-id="${esc(s.id)}" aria-label="${esc(s.label)}">${esc(s.label)}</button>`).join('')}</div></div>
      </div></div>`;
      const quiet = !!(S.petSettings && S.petSettings.quiet === true);
      html += `<div class="setgroup"><div class="ghead">免打扰</div><div class="rows">
        <div class="row"><div style="flex:1;min-width:0"><div class="lab">安静模式（少冒泡）</div>
        <div class="desc">只保留必要提醒；主动闲聊气泡暂停</div></div>
        <button class="sw ${quiet ? 'on' : ''}" role="switch" aria-checked="${quiet}" data-cmd="pet-toggle" data-id="quiet" aria-label="安静模式"></button></div></div></div>`;
      // 节奏档位：只改「停顿与呼吸」的时长，不改移动速度（速度由质量门禁守着）。
      const tempo = (S.petSettings && S.petSettings.tempoPreset) || 'normal';
      const tempos = [['calm', '慢一点'], ['normal', '正常'], ['lively', '活泼一点']];
      html += `<div class="setgroup"><div class="ghead">节奏</div><div class="rows">
        <div class="row stack"><div style="flex:1;min-width:0"><div class="lab">动作之间的停顿</div>
        <div class="desc">只改停多久，不改怎么走；换档立刻生效</div></div>
        <div class="pills">${tempos.map(([k, label]) =>
          `<button class="pill ${tempo === k ? 'on' : ''}" data-cmd="pet-tempo" data-id="${k}" aria-label="${label}">${label}</button>`).join('')}</div></div></div></div>`;
      const loginOn = !!S.loginItem;
      html += `<div class="setgroup"><div class="ghead">系统</div><div class="rows">
        <div class="row"><div style="flex:1;min-width:0"><div class="lab">开机自启</div>
        <div class="desc">登录 macOS 后自动启动桌宠</div></div>
        <button class="sw ${loginOn ? 'on' : ''}" role="switch" aria-checked="${loginOn}" data-cmd="login-toggle" data-id="loginItem" aria-label="开机自启"></button></div></div></div>`;
      html += `<details class="fold settings-data" data-fold="settings-data"${dataOpen ? ' open' : ''}>
        <summary><span class="fold-title">数据与恢复</span><span class="fold-hint">备份 / 导入 / 按域清理</span></summary>
        <div class="setgroup">
        <div class="desc">设置与记录保存在本机；备份 / 导入 / 按域清理都需先确认，不会静默删除。</div>
        <div class="field" style="margin-top:8px"><button class="btn" data-cmd="save-capture" style="flex:1">保存当前画面</button>
        <button class="btn" data-cmd="open-data-dir" style="flex:1">打开数据目录</button></div>
        <div id="data-inner"></div></div></details>`;
      const ab = S.about || {};
      html += `<div class="setgroup"><div class="ghead">关于小羯</div>
        <div class="about-brand">
          <img class="about-logo" src="./assets/brand.png" alt="" width="176" height="116" draggable="false">
          <div class="desc">${esc(ab.tagline || '摩羯座科技小羊 · macOS 菜单栏桌宠')}<br>${esc(ab.intro || '')}<br>${esc(ab.privacy || '')}</div>
        </div>
        <div class="rows" style="margin-top:6px"><div class="row"><div style="flex:1;min-width:0"><div class="lab">版本</div>
        <div class="desc">${esc(ab.version ? `v${ab.version}` : '—')}${ab.electron ? ` · Electron ${esc(ab.electron)}` : ''}${ab.packName ? ` · 当前包：${esc(ab.packName)}` : ''}</div></div>
        <button class="btn quiet" data-cmd="about">打开</button></div></div></div>`;
      html += `<button class="nav-row" data-cmd="open-advanced"><span class="cap-main"><span class="cap-title">高级与开发者</span><span class="desc">远程情绪、外部 Agent、本地通知、天气位置、诊断</span></span><span class="cap-chev" aria-hidden="true">›</span></button>`;
      if (html !== settingsSig) { settingsSig = html; $('#settings-inner').innerHTML = html; }
      const dataEl = $('#data-inner');
      if (dataEl && window.PanelData) window.PanelData.render(dataEl);
      // AI 模型设置懒加载：只有用户真的停在「设置 › 通用」时才读 ai.json/凭据。
      // 面板启动时会预先渲染所有隐藏页，不能因为 renderSettings() 被调用就去碰钥匙串。
      if (aiOn && window.PanelModels && S.view === "settings" && (S.subs.settings || "general") === "general") {
        window.PanelModels.ensure();
      }
    }

    // ---------- 设置 › 高级与开发者 ----------
    function renderAdvanced() {
      if (viewBusy($('#view-advanced'))) return;
      const b = S.brief, s = S.mood;
      if (!b) return;
      const aiOn = (S.plugins || []).some((p) => p && p.id === "ai-companion" && p.enabled === true);
      if (pendingLocationOpen) { foldOpen.location = true; pendingLocationOpen = false; }
      else for (const d of /** @type {NodeListOf<HTMLDetailsElement>} */ (document.querySelectorAll('#advanced-inner details[data-fold]'))) foldOpen[d.dataset.fold] = d.open;
      const renderOn = b.settings && b.settings.moodRender === true;
      const ap = (s && s.applied && s.applied.params) || null;
      const num = (x) => (Number.isFinite(Number(x)) ? Number(x).toFixed(2) : '—');
      let html = `<button class="back-link" data-cmd="open-settings">← 返回通用设置</button>`;
      html += `<div class="setgroup"><div class="ghead">远程情绪服务<span class="ghint">可选 · 默认不联网</span></div>
        <div class="rows"><div class="row"><div style="flex:1"><div class="lab">启用远程情绪 provider</div>
        <div class="desc">POST 结构化上下文，返回 { valence, arousal, confidence, reason }</div></div>
        <button class="sw ${s && s.ai && s.ai.enabled ? 'on' : ''}" role="switch" aria-checked="${!!(s && s.ai && s.ai.enabled)}" data-cmd="mood-ai" aria-label="远程情绪服务"></button></div>
        <div class="field"><input id="m-endpoint" placeholder="https://…/mood" aria-label="远程情绪接口地址" value="${esc(s && s.ai ? s.ai.endpoint : '')}" style="flex:1">
        <button class="btn" data-cmd="mood-endpoint">保存地址</button></div>
        <div class="desc">${esc(s && s.ai ? s.ai.note : '')} 未启用时不联网、不编造情绪数据。</div></div></div>`;

      html += `<div class="setgroup"><div class="ghead">情绪表现层<span class="ghint">实验</span></div><div class="rows">
        <div class="row"><div style="flex:1"><div class="lab">根据情绪改变动作 / 色温</div>
        <div class="desc">美术复核期默认关闭；开启后由连续情绪插值驱动</div></div>
        <button class="sw ${renderOn ? 'on' : ''}" role="switch" aria-checked="${renderOn}" data-cmd="mood-render" aria-label="情绪表现层"></button></div>
        <div class="mgrid">${[['速度', 'speed'], ['划水脉冲', 'pulse'], ['起伏', 'bob'], ['呼吸', 'breathAmp'], ['色温', 'warm'], ['能量', 'energy']]
          .map(([lab, k]) => `<div class="kv"><span class="k">${lab}</span><span class="v ${renderOn ? 'on' : ''}">${ap ? num(ap[k]) : '—'}</span></div>`).join('')}</div>
        </div></div>`;

      html += `<div class="setgroup"><div class="ghead">接入权限</div>
        <div class="desc">外部 Agent 经 socket 驱动宠物；权限默认拒绝，逐项授权在下方。</div></div>`;

      const as = b.settings || {};
      html += `<div class="setgroup"><div class="ghead">本机通知接入</div><div class="rows">
        <div class="row"><div style="flex:1"><div class="lab">本地通知接口（webhook）</div>
        <div class="desc">127.0.0.1 监听；默认关闭，开启时自动生成 token</div></div>
        <button class="sw ${as.webhook === true ? 'on' : ''}" role="switch" aria-checked="${as.webhook === true}" data-cmd="toggle" data-id="webhook" aria-label="本地通知接口"></button></div>
        <div class="row"><div style="flex:1"><div class="lab">Mail.app 未读轮询</div>
        <div class="desc">需要 macOS 自动化权限，默认关闭</div></div>
        <button class="sw ${as.mail === true ? 'on' : ''}" role="switch" aria-checked="${as.mail === true}" data-cmd="toggle" data-id="mail" aria-label="Mail.app 未读轮询"></button></div>
        </div></div>`;

      html += `<details class="fold" data-fold="protocol" ${foldOpen.protocol ? 'open' : ''}>
        <summary>本机通知接口与投递目录</summary>
        <div class="code">POST http://127.0.0.1:${esc(b.settings.webhookPort || 8731)}/notify
X-Pet-Token: ${esc(b.settings.webhookToken || "（开启后自动生成）")}
{ "title":"项目周报", "body":"请查收", "sender":"boss",
  "url":"https://…", "priority":"high",
  "actions":["open_url","snooze","done"] }</div>
        <div class="desc">浏览器跨域调用时，来源需在 webhookOrigins 里显式列出；默认拒绝任意 Origin。</div>
        <div class="code">也可把同样的 JSON 丢进：
~/Library/Application Support/小羯桌宠/assistant/inbox/</div>
        <div class="field" style="margin-top:10px"><button class="btn" data-cmd="test-notify" style="flex:1">发一条测试通知</button></div>
        </details>
        <details class="fold" data-fold="location" ${foldOpen.location ? 'open' : ''}>
        <summary>天气位置</summary>
        <div class="desc">数据源：Open-Meteo（本机直连，无密钥）${b.weather
          ? ` · 最近更新 ${b.weather.fetchedAt ? new Date(b.weather.fetchedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : '未知'}${b.weather.stale ? '（离线缓存）' : ''} · 当前 ${esc(b.weather.city)}`
          : ' · 还没有取到数据'}</div>
        <div class="field" style="margin-top:8px"><input id="loc-name" placeholder="城市" aria-label="城市" value="${esc(b.location ? b.location.name : '')}" style="flex:1">
        <input id="loc-lat" placeholder="纬度" aria-label="纬度" value="${esc(b.location ? b.location.latitude : '')}" style="width:62px">
        <input id="loc-lon" placeholder="经度" aria-label="经度" value="${esc(b.location ? b.location.longitude : '')}" style="width:62px"></div>
        <div class="field"><button class="btn" data-cmd="location" style="flex:1">保存位置</button>
        <button class="btn" data-cmd="refresh-weather" style="flex:1">刷新天气</button></div>
        </details>`;

      if (aiOn) {
        html += `<div id="routines-inner"></div>`;
        html += `<div id="skills-inner"></div>`;
        html += `<div id="activity-inner"></div>`;
      }
      html += `<div class="setgroup"><div class="ghead">诊断与开发者</div>
        <div class="btnrow"><button class="btn" data-cmd="open-scene">场景判定依据</button>
        <button class="btn" data-cmd="open-plugins">插件开发</button></div>
        <div class="desc">情绪曲线在下方；遥测档位由 telemetry/config.json 控制。</div></div>`;
      if (html !== advancedSig) { advancedSig = html; $('#advanced-inner').innerHTML = html; }
      const routinesEl = $('#routines-inner');
      if (routinesEl && window.PanelRoutines) window.PanelRoutines.render(routinesEl);
      const skillsEl = $('#skills-inner');
      if (skillsEl && window.PanelSkills) window.PanelSkills.render(skillsEl);
      const activityEl = $('#activity-inner');
      if (activityEl && window.PanelActivity) window.PanelActivity.render(activityEl);
    }

    // ---------- 设置 › 能做什么（功能地图） ----------
    function renderMap() {
      const discover = $('#discover-inner');
      if (discover && window.PanelDiscover) {
        window.PanelDiscover.render(discover, { catalog: S.catalog, esc });
      }
      const el = $('#feature-map');
      if (el && window.PanelFeatureMap) window.PanelFeatureMap.render(el, { esc });
    }

    // ---------- 设置 › 提醒规则（数据与交互都由 panel-rules.js 自己管） ----------
    function renderRules() {
      const el = $('#rules-inner');
      if (el && window.PanelRules) window.PanelRules.render(el);
    }

    // ---------- 宠物 › 记忆（数据与交互都由 panel-memory.js 自己管） ----------
    function renderMemory() {
      const el = $('#memory-inner');
      if (el && window.PanelMemory) window.PanelMemory.render(el);
    }

    // ---------- 宠物 › 剧情（数据与交互都由 panel-stories.js 自己管） ----------
    function renderStories() {
      const el = $('#stories-inner');
      if (el && window.PanelStories) void window.PanelStories.render(el, esc);
    }

    function openWeather() { pendingLocationOpen = true; S.view = 'settings'; S.subs.settings = 'advanced'; render(); }

    return { renderSettings, renderPacks, renderAdvanced, renderMap, renderMemory, renderStories, renderRules, openWeather };
  }

  window.createPanelViews = createPanelViews;
})();
