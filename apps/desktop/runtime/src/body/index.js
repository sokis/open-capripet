// body/index.js — Body Contract 公共出口：B0.0 注册表/provider 快照 + B0.1 感知 + B0.2 检索/能力面 + B0.3 动作 ack。
// 不接 guide（B0-β+）；调用方可以先把 registry 当只读快照用。
"use strict";

const { HOST_PROVIDERS } = require("./providers/index.js");

module.exports = {
  ...require("./registry.js"),
  ...require("./snapshot.js"),
  ...require("./percept.js"),
  ...require("./search.js"),
  ...require("./surface.js"),
  ...require("./actuator.js"),
  HOST_PROVIDERS,
};
