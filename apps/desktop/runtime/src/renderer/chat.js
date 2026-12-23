// chat.js — 面板聊天页：单会话消息流、发送、语音输入与朗读。
// 由 assistant.js 创建一次；没有会话列表，也没有“新建会话”。
(() => {
  function createChatUI({ api, S, $, esc, say, openSettings }) {
    let chatForm = null;
    const awaiting = new Set();
    let thinking = false;
    let stopping = false;
    let proposals = [];
    let approvals = [];
    let policyRules = [];
    let routineState = null;
    let clearArmed = 0, clearTimer = null;
    function setClearState(armed) {
      clearTimeout(clearTimer);
      clearArmed = armed ? Date.now() : 0;
      const b = $('#chat-clear');
      if (!b) return;
      const label = b.querySelector('.chat-menu-label');
      if (label) label.textContent = armed ? '确认清空' : '清空对话';
      b.classList.toggle('primary', armed);
      b.title = armed ? '再点一次确认清空对话' : '清空对话（再点一次确认）';
      b.setAttribute('aria-label', armed ? '再点一次确认清空对话' : '清空对话');
    }
    function disarmClear() { setClearState(false); }
    function setMenu(open) {
      const menu = $('#chat-menu'), more = $('#chat-more');
      if (!menu || !more) return;
      menu.hidden = !open;
      more.setAttribute('aria-expanded', String(open));
      more.classList.toggle('on', open);
      if (!open && clearArmed) disarmClear();
    }
    function cancelConfirm() {
      if (!clearArmed) return false;
      disarmClear();
      say('已取消清空');
      return true;
    }

    function paintProposals() {
      const el = $('#chat-proposals');
      if (!el) return;
      const on = !S.features || S.features['pet.memory'] !== false;
      if (!on || !proposals.length) {
        el.hidden = true; el.innerHTML = ''; el.dataset.sig = '';
        return;
      }
      const sig = JSON.stringify(proposals.map((p) => [p.id, p.type, p.text]));
      if (el.dataset.sig === sig) return;
      el.dataset.sig = sig;
      el.hidden = false;
      el.innerHTML = proposals.map((p) => {
        const rule = p.type === 'agreement';
        return `<div class="proposal-card" data-proposal-id="${esc(p.id)}">
          <div class="proposal-head">${rule ? '它想和你定一条约定' : '它想记住这件事'} <span class="ghint">待你确认</span></div>
          <div class="proposal-text">${esc(p.text)}</div>
          <div class="proposal-actions">
            <button class="btn primary" data-proposal="accept" data-id="${esc(p.id)}">${rule ? '确认约定' : '确认记住'}</button>
            <button class="btn ghost" data-proposal="dismiss" data-id="${esc(p.id)}">不用</button>
          </div></div>`;
      }).join('');
    }

    async function loadProposals() {
      if (!api.companionMemory) return;
      try {
        const r = await api.companionMemory('state');
        if (r && r.ok && r.state) proposals = Array.isArray(r.state.proposals) ? r.state.proposals : [];
        else if (r && r.error === 'E_FEATURE_OFF') proposals = [];
        paintProposals();
      } catch { /* 非聊天页或助理还没就绪时不阻塞聊天 */ }
    }

    function paintApprovals() {
      const el = $('#chat-approvals');
      if (!el) return;
      if (!approvals.length && !policyRules.length) {
        el.hidden = true; el.innerHTML = ''; el.dataset.sig = '';
        return;
      }
      const sig = JSON.stringify([approvals, policyRules]);
      if (el.dataset.sig === sig) return;
      el.dataset.sig = sig;
      el.hidden = false;
      const originText = (k) => k === 'chat' ? '对话' : String(k || '').startsWith('routine:') ? '例程' : String(k || '').startsWith('skill:') ? '技能' : (k || '对话');
      let html = approvals.map((p) => {
        const risk = p.risk === 'high' ? '高风险' : p.risk === 'medium' ? '中风险' : '低风险';
        const pluginTag = p.pluginId ? `插件「${p.pluginName || p.pluginId}」` : '';
        const baseSource = p.sourceLabel || originText(p.source);
        const source = pluginTag && !baseSource.includes(pluginTag) ? `${baseSource} · ${pluginTag}` : baseSource;
        const scope = p.scope && p.scope.value ? `仅 ${p.scope.label || p.scope.value}` : '';
        const scopeHint = scope ? `（${scope}）` : '';
        return `<div class="proposal-card approval-card" data-approval-id="${esc(p.id)}">
        <div class="proposal-head">需要你确认 <span class="ghint">来源：${esc(source)}</span></div>
          <div class="proposal-text"><strong>${esc(p.label)}</strong> · ${risk}${scope ? ` · ${esc(scope)}` : ''}</div>
          <div class="proposal-text">${esc(p.summary)}</div>
          <div class="proposal-actions">
            <button class="btn primary" data-approval="once" data-id="${esc(p.id)}">允许一次</button>
            ${p.canSession ? `<button class="btn ghost" data-approval="session" data-id="${esc(p.id)}">本会话允许${scopeHint}</button>` : ''}
            <button class="btn ghost" data-approval="deny" data-id="${esc(p.id)}">拒绝</button>
          </div>
          <div class="desc">不选会自动拒绝；等待时不算模型超时。本会话允许只在「${esc(source)}」这一来源内有效${scope ? `，并且只限 ${esc(scope)}` : ''}。</div></div>`;
      }).join('');
      if (policyRules.length) {
        html += '<div class="approval-rules"><span class="desc">本会话已允许：</span>'
          + policyRules.map((r) => {
            const scope = r.match && r.match.value ? ` · 仅 ${r.match.label || r.match.value}` : '';
            return `<span class="approval-rule">${esc(r.label || r.tool)} · ${esc(originText(r.originKey))}${esc(scope)}
            <button class="btn quiet" data-policy-revoke="${esc(r.id)}">撤销</button></span>`;
          }).join('')
          + '</div>';
      }
      el.innerHTML = html;
    }

    async function loadApprovals() {
      if (!api.botApproval) return;
      try {
        const r = await api.botApproval('state');
        if (r && r.ok) {
          approvals = Array.isArray(r.pending) ? r.pending : [];
          policyRules = Array.isArray(r.rules) ? r.rules : [];
        }
        paintApprovals();
      } catch { /* 审批服务还没就绪时下次刷新再拉 */ }
    }

    async function loadRoutines() {
      if (!api.botRoutines) return;
      try {
        const r = await api.botRoutines('state');
        routineState = r && r.ok ? r : null;
      } catch { routineState = null; }
    }

    function render() {
      const log = $('#chat-log');
      if (!log) return;
      const petName = (S.packInfo && S.packInfo.identity && S.packInfo.identity.petName)
      || (S.packInfo && S.packInfo.packName) || '小羯';
      const showPending = awaiting.size > 0 && !S.chat.some((m) => m.partial);
      const stopBtn = $('#chat-stop');
      const sendBtn = $('#chat-send');
      if (stopBtn) {
        const showStop = awaiting.size > 0 && !(S.chatStatus && S.chatStatus.agent);
        stopBtn.hidden = !showStop;
        stopBtn.disabled = stopping;
        if (sendBtn) {
          sendBtn.hidden = showStop;   // 主流 Sender：静止发送键，生成中同位变停止键
          const inp = $('#chat-input');
          sendBtn.disabled = !(inp && inp.value.trim());   // 空输入禁用发送（ChatGPT/Gemini 等一致）
        }
      }
      const sig = JSON.stringify([S.chat, showPending, thinking, awaiting.size, stopping]);
      if (sig !== S.chatSig) {
        S.chatSig = sig;
        const rows = S.chat.map((m, i) => `<div class="chat-msg ${m.role === 'user' ? 'user' : 'assistant'}${m.partial ? ' streaming' : ''}"${m.id ? ` data-message-id="${esc(m.id)}"` : ''}>${esc(m.text)}${m.role === 'assistant' && !m.partial ? `<button type="button" class="chat-speak" data-speak="${i}" title="朗读">🔊</button>` : ''}</div>`).join('');
        log.innerHTML = (S.chat.length || showPending)
          ? rows + (showPending ? `<div class="chat-msg assistant pending">${esc(petName)}${thinking ? '正在思考…' : '正在想…'}</div>` : '')
          : '<div class="chat-msg warn">还没有对话。试试「到屏幕右边去」。</div>';
        log.scrollTop = log.scrollHeight;
      }
      paintProposals();
      paintApprovals();
      const st = $('#chat-status');
      if (st && S.chatStatus) {
        const cs = S.chatStatus;
        let text;
        if (cs.provider) {
          const where = cs.cloud ? '云端' : '本机';
          if (cs.configured) {
            text = `${where}模型 · ${cs.label || cs.provider}${cs.model ? ' · ' + cs.model : ''}（只有一段对话，重启后接着聊）`;
          } else if (cs.error === 'E_AI_CONSENT') {
            text = `${cs.label || cs.provider} 还没同意联网：去「设置 › 通用 › AI 模型」勾选允许并保存`;
          } else if (cs.error === 'E_AI_NO_KEY') {
            text = `${cs.label || cs.provider} 还没有 API Key：去「设置 › 通用 › AI 模型」填写`;
          } else if (cs.error === 'E_AI_NO_MODEL') {
            text = `${cs.label || cs.provider} 还没选模型：去「设置 › 通用 › AI 模型」选择`;
          } else if (cs.error === 'E_AI_ENDPOINT') {
            text = '模型地址不符合安全策略：去「设置 › 通用 › AI 模型」检查地址';
          } else if (cs.kind === 'local' && cs.error === 'E_AI_DOWN') {
            text = '本机模型服务未运行：先启动 Ollama 再试（brew install ollama）；不装也能用提醒和宠物互动';
          } else {
            text = `${cs.label || cs.provider} 暂时不可用${cs.error ? '（' + cs.error + '）' : ''}：去设置检查模型配置`;
          }
        } else {
          text = cs.ollama
            ? `本机模型在线 · Beta · ${cs.model || ''}（只有一段对话，重启后接着聊）`
            : '本机模型服务未运行：先启动 Ollama 再试（brew install ollama）；不装也能用提醒和宠物互动';
        }
        if (cs.capabilities && cs.capabilities.tools === false) text += ' · 未启用工具调用';
        if (cs.capabilities && cs.capabilities.thinking === false
          && cs.requestedThinkingLevel && cs.requestedThinkingLevel !== 'off') {
          text += ' · 该模型不支持推理档位，已按 off 发送';
        }
        if (routineState && routineState.running) {
          const rj = routineState.running;
          text += ` · 正在执行例程「${rj.routineName || '未命名'}」`;
          if (rj.status === 'waiting_approval') text += '（等你确认）';
        }
        if (openSettings) {
          st.style.cursor = 'pointer';
          st.title = '配置模型';
        }

        if (st.textContent !== text) st.textContent = text;   // aria-live：内容没变就不要重复播报
      }
      // 陪伴页只留聊天 + 4–5 个心情胶囊；完整情绪仪表收在高级诊断。
      const strip = $('#mood-strip');
      if (strip && S.mood) {
        const manual = S.mood.manual ? S.mood.manual.key : null;
        const moods = (S.mood.moods || []).slice(0, 5);
        if (manual && !moods.includes(manual)) moods.push(manual);   // 第 6 个手动心情也要有选中态
        const sig = JSON.stringify([moods, manual]);
        if (strip.dataset.sig !== sig) {
          strip.dataset.sig = sig;
          strip.innerHTML = moods.map((m) =>
            `<button class="pill ${manual === m ? 'on' : ''}" data-cmd="mood" data-id="${esc(m)}">${esc(m)}</button>`).join('')
            + '<button class="pill" data-cmd="mood-auto">自动</button>';
        }
      }
      const mic = $('#chat-mic');
      if (mic) {
        const ready = !!(S.voice && S.voice.whisper);
        mic.disabled = !ready;
        mic.title = ready
          ? '点击开始录音，再点一次结束'
          : '未检测到 whisper：brew install whisper-cpp，并在 agent/voice.json 填 modelPath';
      }
      const autoRead = $('#chat-auto-read');
      if (autoRead) {
        const on = !!(S.voice && S.voice.autoRead);
        autoRead.setAttribute('aria-pressed', String(on));
        autoRead.setAttribute('aria-checked', String(on));
        autoRead.setAttribute('aria-label', on ? '关闭自动朗读' : '开启自动朗读');
        autoRead.classList.toggle('on', on);
        const state = autoRead.querySelector('.chat-menu-state');
        if (state) state.textContent = on ? '开' : '关';
        autoRead.title = on ? '自动朗读已开，点一下关闭' : '自动朗读回复（默认关）';
      }
    }

    async function refresh() {
      const [h, s, v] = await Promise.all([
        api.chatHistory ? api.chatHistory() : Promise.resolve(null),
        api.chatStatus ? api.chatStatus() : Promise.resolve(null),
        api.voiceStatus ? api.voiceStatus() : Promise.resolve(null),
      ]);
      if (h && h.ok) { S.chat = h.messages || []; S.chatSig = ''; }
      if (s && s.ok) S.chatStatus = s;
      if (v && v.ok) S.voice = v;
      await loadProposals();
      await loadApprovals();
      await loadRoutines();
      render();
    }

    function applyIntent(intent) {
      let found = !intent.messageId;
      if (!found) {
        // 用户消息与回复共用同一个 chatMessageId；定位的是回复，必须只找 assistant 行。
        const target = [...document.querySelectorAll('#chat-log .chat-msg.assistant[data-message-id]')]
          .find((el) => /** @type {HTMLElement} */ (el).dataset.messageId === intent.messageId);
        if (target) { target.scrollIntoView({ block: 'center' }); found = true; }
      }
      if (intent.focusInput) {
        const input = $('#chat-input');
        if (input) input.focus();
      }
      return found;
    }

    function navigate(raw) {
      const intent = raw && typeof raw === 'object' ? raw : { view: raw };
      const normalized = {
        messageId: typeof intent.messageId === 'string' ? intent.messageId : '',
        focusInput: intent.focusInput === true,
      };
      // 首次渲染可能尚未拉到历史；等待真实 refresh，不用固定毫秒数猜布局完成。
      if (!applyIntent(normalized) && normalized.messageId) void refresh().then(() => applyIntent(normalized));
    }

    function encodeWav(samples, sampleRate) {
      const buffer = new ArrayBuffer(44 + samples.length * 2);
      const view = new DataView(buffer);
      const writeStr = (offset, s) => { for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i)); };
      writeStr(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); writeStr(8, 'WAVE');
      writeStr(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
      view.setUint16(22, 1, true); view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
      view.setUint16(32, 2, true); view.setUint16(34, 16, true);
      writeStr(36, 'data'); view.setUint32(40, samples.length * 2, true);
      let o = 44;
      for (let i = 0; i < samples.length; i++, o += 2) {
        const s = Math.max(-1, Math.min(1, samples[i]));
        view.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      }
      return buffer;
    }

    function downsample(input, from, to) {
      if (from === to) return input;
      const ratio = from / to;
      const out = new Float32Array(Math.max(1, Math.round(input.length / ratio)));
      for (let i = 0; i < out.length; i++) out[i] = input[Math.floor(i * ratio)] || 0;
      return out;
    }

    function blobToBase64(blob) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
    }

    async function toggleRecord() {
      if (S.recording) { await stopRecord(); return; }
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { say('当前环境不支持录音'); return; }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const ctx = new AudioContext();
        const source = ctx.createMediaStreamSource(stream);
        const proc = ctx.createScriptProcessor(4096, 1, 1);
        const chunks = [];
        proc.onaudioprocess = (e) => chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
        source.connect(proc); proc.connect(ctx.destination);
        S.recording = { stream, ctx, source, proc, chunks };
        $('#chat-mic').classList.add('on');
        say('正在录音，再点一次结束');
      } catch (e) {
        say('无法使用麦克风：' + e.message);
      }
    }

    async function stopRecord() {
      const rec = S.recording;
      S.recording = null;
      if (!rec) return;
      rec.proc.disconnect(); rec.source.disconnect();
      rec.stream.getTracks().forEach((t) => t.stop());
      const rate = rec.ctx.sampleRate;
      void rec.ctx.close();
      $('#chat-mic').classList.remove('on');
      const total = rec.chunks.reduce((n, c) => n + c.length, 0);
      if (total < rate * 0.3) { say('录音太短'); return; }
      const all = new Float32Array(total);
      let o = 0;
      for (const c of rec.chunks) { all.set(c, o); o += c.length; }
      const wav = encodeWav(downsample(all, rate, 16000), 16000);
      let base64 = '';
      try { base64 = await blobToBase64(new Blob([wav], { type: 'audio/wav' })); } catch { say('录音读取失败'); return; }
      const r = await api.voiceTranscribe(base64);
      if (r && r.ok && r.text) {
        const input = $('#chat-input');
        input.value = r.text;
        if (chatForm) chatForm.requestSubmit();
      } else if (r && (r.code === 'E_VOICE_NO_STT' || r.code === 'E_VOICE_NO_MODEL')) {
        say('语音识别未就绪：装 whisper 并在 agent/voice.json 填 modelPath');
      } else {
        say('转写失败' + (r && r.code ? '：' + r.code : ''));
      }
    }

    function bind() {
      chatForm = $('#chat-form');
      const statusEl = $('#chat-status');
      if (statusEl) statusEl.addEventListener('click', () => {
        if (typeof openSettings === 'function') openSettings();
      });
      window.addEventListener('ai-model-config-changed', () => {
        S.chatStatus = null;
        void refresh();
      });
      if (chatForm) {
        chatForm.addEventListener('submit', async (e) => {
          e.preventDefault();
          setMenu(false);
          const input = $('#chat-input');
          const text = input.value.trim();
          if (!text) return;
          input.value = '';
          render();
          const r = await api.chatSend(text);
          if (!r || !r.ok) {
            render();
            say('发送失败：' + ((r && r.error) || '未知错误'));
          } else if (r.steered) {
            say('已插话：这句话会在当前这一轮的下一个回合一起处理');
          }
        });
      }
      const chatClear = $('#chat-clear');
      if (chatClear) {
        chatClear.addEventListener('click', async () => {
          if (!clearArmed) {
            setClearState(true);
            say('再点一次确认清空对话');
            clearTimer = setTimeout(disarmClear, 4000);
            return;
          }
          clearArmed = 0;
          await api.chatClear();
          awaiting.clear(); thinking = false; stopping = false;
          S.chat = []; S.chatSig = '';
          render();
          disarmClear();
          setMenu(false);
          say('对话已清空');
        });
      }
      const moreBtn = $('#chat-more');
      if (moreBtn) moreBtn.addEventListener('click', () => {
        const menu = $('#chat-menu');
        setMenu(!!(menu && menu.hidden));
      });
      const chatInput = $('#chat-input');
      if (chatInput) chatInput.addEventListener('input', () => {
        const s = $('#chat-send');
        if (s) s.disabled = !chatInput.value.trim();
      });
      document.addEventListener('click', (e) => {
        const menu = $('#chat-menu');
        if (!menu || menu.hidden) return;
        const target = /** @type {Element} */ (e.target);
        if (target.closest('#chat-menu') || target.closest('#chat-more')) return;
        setMenu(false);
      });
      document.addEventListener('keydown', (e) => {
        const menu = $('#chat-menu');
        if (e.key === 'Escape' && menu && !menu.hidden) { e.stopPropagation(); setMenu(false); }
      }, true);
      const micBtn = $('#chat-mic');
      if (micBtn) micBtn.addEventListener('click', () => { void toggleRecord(); });
      const stopBtn = $('#chat-stop');
      if (stopBtn) stopBtn.addEventListener('click', async () => {
        if (!awaiting.size || stopping) return;
        stopping = true;
        render();
        try {
          const r = api.chatAbort ? await api.chatAbort() : { ok: false, error: '不支持停止' };
          if (!r || !r.ok) {
            stopping = false;
            render();
            say('停止失败：' + ((r && (r.error || r.code)) || '未知错误'));
            return;
          }
          if (!r.aborted) {
            stopping = false; awaiting.clear(); thinking = false;
            render();
            say('当前没有进行中的回合');
            return;
          }
          say('正在停止…');
        } catch (e) {
          stopping = false;
          render();
          say('停止失败：' + ((e && e.message) || '未知错误'));
        }
      });
      document.addEventListener('click', (e) => {
        const ar = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('#chat-auto-read'));
        if (ar) {
          if (!api.voiceAutoRead) return;
          const want = !(S.voice && S.voice.autoRead);
          api.voiceAutoRead(want).then((r) => {
            if (r && r.ok) {
              S.voice = { ...(S.voice || {}), autoRead: r.autoRead === true };
              render();
              say(r.autoRead ? '自动朗读已开' : '自动朗读已关');
            } else say('设置失败');
          }).catch(() => say('设置失败'));
          return;
        }
        const sp = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('.chat-speak'));
        if (!sp) return;
        const m = S.chat[Number(sp.dataset.speak)];
        if (m && api.voiceSpeak) {
          api.voiceSpeak(m.text).then((r) => { if (r && !r.ok) say('朗读失败'); }).catch(() => say('朗读失败'));
        }
      });
      // 聊天流：只追加，不重绘输入框。
      if (api.onChatDelta) api.onChatDelta((m) => {
        if (!m || !m.id || !m.text) return;
        thinking = false;
        // 同一 id 的就地增长；partial 不进历史，最终消息到达后替换。
        const i = S.chat.findIndex((x) => x.id === m.id && x.role === 'assistant');
        if (i >= 0) S.chat[i] = { ...S.chat[i], text: m.text, partial: true };
        else S.chat.push({ id: m.id, role: 'assistant', text: m.text, at: m.at, partial: true });
        S.chatSig = '';
        render();
      });
      if (api.onChatStream) api.onChatStream((m) => {
        if (!m || !m.text) return;
        if (m.role === 'assistant') {
          if (m.id) awaiting.delete(m.id); else awaiting.clear();
          thinking = false; stopping = false;
          const i = S.chat.findIndex((x) => x.id === m.id && x.role === 'assistant');
          if (i >= 0) S.chat[i] = { id: m.id, role: 'assistant', text: m.text, at: m.at };
          else {
            const last = S.chat[S.chat.length - 1];
            // 刷新历史与最终推送竞态时，不重复同一条回复。
            if (!(last && last.role === 'assistant' && (last.text === m.text || m.id && last.id === m.id))) {
              S.chat.push({ id: m.id, role: m.role, text: m.text, at: m.at });
            }
          }
        } else {
          if (m.id) awaiting.add(m.id);
          S.chat.push({ role: m.role, text: m.text, at: m.at });
        }
        S.chatSig = '';
        render();
        if (m.role === 'assistant') void loadProposals();
        if (m.role === 'assistant' && S.voice && S.voice.autoRead && api.voiceSpeak) {
          api.voiceSpeak(m.text).then((r) => { if (r && !r.ok) say('朗读失败'); }).catch(() => say('朗读失败'));
        }
      });
      window.addEventListener('companion-memory-changed', () => { void loadProposals(); });
      if (api.onBotApproval) api.onBotApproval(() => { void loadApprovals(); });
      if (api.onBotRoutines) api.onBotRoutines(() => { void loadRoutines().then(() => render()); });
      document.addEventListener('click', async (e) => {
        const b = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('[data-proposal]'));
        if (!b) return;
        e.preventDefault();
        const accept = b.dataset.proposal === 'accept';
        const p = proposals.find((x) => x.id === b.dataset.id);
        const r = await api.companionMemory('resolveProposal', { id: b.dataset.id, accept });
        if (r && r.ok) {
          proposals = (r.state && r.state.proposals) || [];
          say(accept ? (p && p.type === 'agreement' ? '约定已生效' : '已记住') : '好，不用记');
          window.dispatchEvent(new CustomEvent('companion-memory-changed'));
        } else {
          say('操作失败：' + ((r && r.error) || '未知错误'));
        }
        paintProposals();
        render();
      });
      document.addEventListener('click', async (e) => {
        const rev = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('[data-policy-revoke]'));
        if (rev) {
          e.preventDefault();
          const r = await api.botApproval('revoke', { id: rev.dataset.policyRevoke });
          if (r && r.ok) { policyRules = r.rules || []; approvals = r.pending || []; paintApprovals(); say('已撤销'); }
          return;
        }
        const b = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('[data-approval]'));
        if (!b) return;
        e.preventDefault();
        const decision = b.dataset.approval;
        const r = await api.botApproval('resolve', { id: b.dataset.id, decision });
        if (r && r.ok) {
          approvals = r.pending || []; policyRules = r.rules || [];
          paintApprovals();
          say(decision === 'deny' ? '已拒绝' : '已允许');
        } else {
          say('操作失败：' + ((r && r.error) || '未知错误'));
          void loadApprovals();
        }
      });
      if (api.onChatReset) api.onChatReset(() => {
        awaiting.clear(); thinking = false; stopping = false;
        S.chat = []; S.chatSig = ''; render();
      });
      if (api.onChatThinking) api.onChatThinking((m) => {
        if (!m || !m.id || !awaiting.has(m.id) || thinking) return;
        thinking = true;
        render();
      });
    }

    return { render, refresh, bind, cancelConfirm, navigate };
  }

  window.createChatUI = createChatUI;
})();
