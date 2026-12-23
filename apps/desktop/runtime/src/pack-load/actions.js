// pack/actions.js — 动作目录查询。未知 id 返回 null，由调用方拒绝。
// 渲染器侧同名文件是 runtime/actions.js（负责播放仲裁），别把两处职责混在一起。
// 目录本身由 pet-core 校验，这里只读已加载的纯数据，不再做第二套规则。
module.exports = {
  actions() {
    return this.bundle && this.bundle.pack.actions ? this.bundle.pack.actions.actions : [];
  },

  findAction(id) {
    // B0.3：优先查有效动作目录（config.actions = 基础包 + 已启用资料片），DLC 动作才能被 pet_play_action 播；
    // 配置未就绪时回退基础包目录（旧路径行为不变）。
    const effective = this.config && Array.isArray(this.config.actions) ? this.config.actions : null;
    return (effective || this.actions()).find((a) => a.id === id) || null;
  },
};
