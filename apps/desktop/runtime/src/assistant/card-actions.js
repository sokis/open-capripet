// card-actions.js — 卡片动作（AssistantService.act 的方法组，mixin）。
//
// 从 index.js 拆出来：那段是「执行 + 落盘 + 广播 + 进账本」的完整一条链，
// 单独放一个文件比在 800 行上限里挤注释更清楚。记账本身在 card-ledger.js。
'use strict';
const actionMod = require('./actions');
const { noteCardAction } = require('./card-ledger');

module.exports = {
  /** 执行一次卡片动作（幂等：终态动作不能重复应用）。 */
  act(id, action, value) {
    const idx = this.items.findIndex((x) => x.id === id);
    if (idx < 0) return { ok: false, error: 'not-found' };
    // 卡片动作必须幂等：面板双击/重复 IPC 不能第二次再写一条情绪反馈。
    // undo 是「撤销上一步」：对 done/dismissed 终态卡也要能回到 pending（runAction 负责回滚历史）。
    if (action !== 'undo' && actionMod.isTerminal(this.items[idx])) return { ok: false, error: 'terminal' };
    const r = actionMod.runAction(this.items[idx], { type: action, value }, {
      open: (u) => this.ctx.open?.(u),
      openPath: (p) => this.ctx.openPath?.(p),
      openPanel: () => this.ctx.openPanel?.(),
      addEvent: (item) => this.addEvent({ title: item.title, at: '09:00', repeat: 'weekdays', scene: 'work' }),
      log: (s) => this.log(s),
    }, this.cfg, this.now());
    if (!r.ok) return r;
    this.items[idx] = r.item;
    this.stats.actions++;
    this.store.write('cards.json', this.items);
    if (r.signal) this.signal(r.signal);
    // 卡片动作进统一账本（scope=card）：单一来源在 service（见 card-ledger.js）
    noteCardAction(this, id, action);
    // Thread 联动：done → completed；dismiss → dismissed；undo → reopen（snooze 不动 Thread）。
    if (this.threadCards) this.threadCards.afterAction(r.item);
    this.store.append('action-history.json', { at: this.now().getTime(), id, action, status: r.item.status }, 300);
    this.emit('items', this.items.map((x) => this.publicItem(x)));
    this.emitBrief(true);
    return { ok: true, message: r.message, item: this.publicItem(r.item) };
  },
};
