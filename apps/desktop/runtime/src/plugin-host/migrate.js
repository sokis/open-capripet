// plugins/migrate.js — 启动时执行的一次性设置迁移；失败不阻断启动。
"use strict";
const fs = require("fs");
const path = require("path");

/** 旧版 settings.weatherFx=false 的用户，首次启动把「关」种进内置插件存储。 */
function migrateLegacyWeatherFx({ userData, settings }) {
  try {
    const file = path.join(userData, "plugin-data", "weather-fx.json");
    if (!fs.existsSync(file) && settings && settings.weatherFx === false) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ enabled: "off" }), "utf8");
    }
  } catch { /* 迁移失败不阻断启动 */ }
}

module.exports = { migrateLegacyWeatherFx };
