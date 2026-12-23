// card-ledger.js — 卡片动作 → 统一 ActionResult 账本的唯一入口。
//
// 为什么单独一个文件：记账点必须在 AssistantService.act()（单一来源，宿主内部/门禁
// 直接调 act() 也记），但 index.js 已经贴着 800 行上限，所以把「状态映射 + 字段形状」
// 搬到这儿；act() 只留一行调用。
'use strict';

// done → completed；dismiss/snooze → skipped；其它（open/link 之类）→ acted。
function statusOf(action) {
  if (action === 'done') return 'completed';
  if (action === 'dismiss' || action === 'snooze') return 'skipped';
  return 'acted';
}

/**
 * 把一次卡片动作记进账本（scope:"card"）。undo 是回退不是动作，不记。
 * 返回 true 表示确实上报了一条；没有 onActionResult（纯单测/无宿主）时返回 false。
 */
function noteCardAction(service, id, action) {
  if (!service || action === 'undo' || typeof service.onActionResult !== 'function') return false;
  service.onActionResult({
    intentId: `card-${id}-${action}`,
    source: 'assistant',
    kind: 'card',
    actionId: `card:${id}`,
    status: statusOf(action),
    scope: 'card',
    explicit: true,
    at: service.now().getTime(),
  });
  return true;
}

module.exports = { noteCardAction, statusOf };
