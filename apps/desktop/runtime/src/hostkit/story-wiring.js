// story-wiring.js — 剧情相关的宿主装配（把几行胶水从 main.js 挪出来，保持 800 行上限）。
"use strict";

/** PackHost 的剧情选项：进度落 userData，渲染器上报的状态转发给面板。 */
function storyWiring({ app, path, getPanelWin }) {
  return {
    storyProgressFile: path.join(app.getPath("userData"), "stories", "progress.json"),
    onStoryState: (payload) => {
      const panel = getPanelWin && getPanelWin();
      if (panel && !panel.isDestroyed()) panel.webContents.send("story:state", payload);
    },
  };
}

module.exports = { storyWiring };
