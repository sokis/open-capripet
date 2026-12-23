# 天气问候（weather-greeter）

演示 `weather.read`：点击托盘读取宿主天气快照 `{ desc, temp, rain, snow }`，让宠物冒泡。

- 权限：`tray.contribution`、`notify.bubble`、`weather.read`
- 天气未就绪时 `ctx.weather.current()` 返回 `null`，插件需自行处理
- 不暴露位置、网络与原始天气码
