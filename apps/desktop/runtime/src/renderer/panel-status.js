// panel-status.js — 顶部状态条默认只露摘要；点右侧箭头展开来源、置信度与情境说明。
(function () {
  const chips = document.getElementById('chips');
  const toggle = document.getElementById('status-toggle');
  if (!chips || !toggle) return;

  function sync() {
    const open = chips.classList.contains('open');
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', open ? '收起场景、情绪与天气详情' : '展开场景、情绪与天气详情');
    toggle.title = open ? '收起状态详情' : '展开状态详情';
  }

  toggle.addEventListener('click', () => {
    chips.classList.toggle('open');
    sync();
  });
  sync();
})();
