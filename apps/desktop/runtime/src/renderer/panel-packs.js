// panel-packs.js — 面板「宠物 › 宠物包」的切换/导入动作。
// 单独成文件，避免 assistant.js 超过 800 行体量上限。
(() => {
  window.PanelPackActions = {
    async command(cmd, id, { api, say, refresh, S }) {
      if (cmd === 'pack-switch') {
        const r = await api.packSwitch({ pack: id });
        say(r.ok ? '已切换宠物包' : ('失败：' + (r.error || '未知错误')));
        await refresh();
        return true;
      }
      if (cmd === 'skin-switch') {
        const r = await api.packSwitch({ skin: id || null });
        say(r.ok ? '皮肤已切换' : ('失败：' + (r.error || '未知错误')));
        await refresh();
        return true;
      }
      if (cmd === 'pack-import') {
        const r = await api.packImport();
        if (!r.ok) {
          if (r.error !== 'canceled') say('导入失败：' + (r.error || '未知错误'));
          return true;
        }
        const switched = await api.packSwitch({ pack: r.id });
        say(switched.ok ? `已导入并切换：${r.id}` : `已导入 ${r.id}，切换失败：${switched.error || '未知错误'}`);
        await refresh();
        return true;
      }
      if (cmd === 'pack-language') {
        const r = await api.packSetLanguage(id);
        say(r.ok ? '语言已切换' : ('失败：' + (r.error || '未知错误')));
        await refresh();
        return true;
      }
      if (cmd === 'env-manual') {
        const r = await api.envSetManual(id || null);
        say(r.ok ? (id ? '已强制使用这个情境' : '情境已回到自动') : ('失败：' + (r.error || '未知错误')));
        await refresh();
        return true;
      }
      if (cmd === 'env-toggle') {
        const info = (S && S.packInfo) || await api.getActivePackInfo();
        const disabled = new Set((info && info.disabledEnvs) || []);
        if (disabled.has(id)) disabled.delete(id); else disabled.add(id);
        const r = await api.envSetDisabled([...disabled]);
        say(r.ok ? '情境已更新' : ('失败：' + (r.error || '未知错误')));
        await refresh();
        return true;
      }
      if (cmd === 'pet-size') {
        api.setSize(Number(id));
        await new Promise((r) => setTimeout(r, 180));
        say('已切换宠物尺寸');
        await refresh();
        return true;
      }
      if (cmd === 'pet-size-unlock') {
        const r = await api.setSetting('petSizeUnlimited', true);
        say(r.ok ? '已解锁隐藏设置：无限尺寸' : (r.error || '解锁失败'));
        await refresh();
        return true;
      }
      if (cmd === 'pet-size-apply') {
        const n = Math.round(Number(/** @type {HTMLInputElement | null} */ (document.getElementById('pet-size-any'))?.value));
        if (!Number.isFinite(n) || n < 96) { say('尺寸至少 96 px'); return true; }
        if (n > 4096) { say('太大了，最高 4096 px'); return true; }
        api.setSize(n);
        await new Promise((r) => setTimeout(r, 180));
        say(`已设为 ${n} px`);
        await refresh();
        return true;
      }
      if (cmd === 'pet-size-lock') {
        const r = await api.setSetting('petSizeUnlimited', false);
        if (r.ok) {
          api.setSize(600);
          await new Promise((r) => setTimeout(r, 180));
          say('已恢复 600 上限');
        } else say(r.error || '保存失败');
        await refresh();
        return true;
      }
      if (cmd === 'save-capture') {
        const p = await api.saveCapture({ desktop: true, reveal: true });
        say(p ? `已保存到桌面：${String(p).split('/').pop()}` : '保存失败');
        return true;
      }
      if (cmd === 'open-data-dir') {
        const r = await api.openDataDir();
        say(r && r.ok ? '已打开数据目录' : ('打开失败：' + ((r && r.error) || '未知错误')));
        return true;
      }
      if (cmd === 'about') {
        await api.about();
        return true;
      }
      if (cmd === 'login-toggle') {
        const on = !(S && S.loginItem);
        const r = await api.setLoginItem(on);
        if (S) S.loginItem = !!(r && r.ok && r.enabled);
        say(r && r.ok ? (r.enabled ? '已开启开机自启' : '已关闭开机自启') : ('失败：' + ((r && r.error) || '未知错误')));
        await refresh();
        return true;
      }
      return false;
    },
  };

  // 尺寸滑块：拖动时先更新读数（不等重绘，避免打断拖动），窗口缩放按 60ms 节流；
  // change 一定补发最终值，所以停在一个非预设尺寸上也能落盘。
  let lastSizeSent = 0;
  function applySizeRange(ev, force) {
    const el = ev.target;
    if (!el || !el.classList || !el.classList.contains('size-range')) return;
    const raw = Math.round(Number(el.value) || 128);
    const unlimited = !!(el.dataset && el.dataset.unlimited === '1');
    const value = Math.max(96, Math.min(unlimited ? 4096 : 600, raw));
    const out = document.getElementById('pet-size-value');
    if (out) out.textContent = `${value} px`;
    el.setAttribute('aria-valuetext', `${value} 像素`);
    for (const b of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('[data-cmd="pet-size"]'))) {
      const on = Number(b.dataset.id) === value;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    }
    const now = Date.now();
    if (!force && now - lastSizeSent < 60) return;
    lastSizeSent = now;
    if (window.petAPI && typeof window.petAPI.setSize === 'function') window.petAPI.setSize(value);
  }
  document.addEventListener('input', (ev) => applySizeRange(ev, false));
  document.addEventListener('change', (ev) => applySizeRange(ev, true));

  // 隐藏入口：连续点尺寸滑块 10 次（相邻两次间隔不超过 1.5s）解锁「无限尺寸」。
  // 解锁后设置页出现数字输入框；600 不再是上限。
  let sizeClicks = 0;
  let sizeClickAt = 0;
  document.addEventListener('pointerdown', (ev) => {
    const el = ev.target && /** @type {HTMLElement | null} */ (/** @type {Element} */ (ev.target).closest('#pet-size-range'));
    if (!el) return;
    const now = Date.now();
    if (now - sizeClickAt > 1500) sizeClicks = 0;
    sizeClickAt = now;
    if (el.dataset.unlimited === '1') { sizeClicks = 0; return; }
    sizeClicks += 1;
    if (sizeClicks < 10) return;
    sizeClicks = 0;
    const unlock = /** @type {HTMLElement | null} */ (document.querySelector('[data-cmd="pet-size-unlock"]'));
    if (unlock) unlock.click();
  });
})();
