// quickask.js — 快捷输入覆盖层：回车发送后立即隐藏，回复走宠物气泡。
(() => {
  const api = window.petAPI;
  const $ = (s) => document.querySelector(s);
  const input = $('#q');

  function focus() {
    if (!input) return;
    input.value = '';
    input.focus();
  }

  async function syncName() {
    if (!api.getConfig) return;
    try {
      const cfg = await api.getConfig();
      const name = cfg && cfg.petName;
      if (input && name) input.placeholder = `和${name}说点什么…`;
    } catch { /* 配置未就绪时保留静态兜底 */ }
  }

  function hide() {
    if (api.quickaskHide) api.quickaskHide();
  }

  input.addEventListener('keydown', async (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      hide();
      return;
    }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const text = input.value.trim();
    hide();
    if (!text) return;
    const r = await api.chatSend(text);
    if (!r || !r.ok) console.error('[quickask] 发送失败', r && r.error);
  });

  $('#mask').addEventListener('click', hide);
  window.addEventListener('focus', focus);
  if (api.onQuickaskShow) api.onQuickaskShow(() => { focus(); void syncName(); });
  focus();
  void syncName();
})();
