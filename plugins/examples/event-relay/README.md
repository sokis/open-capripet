# 事件转发（event-relay）

演示 `kernel.events` 的订阅端：监听 `plugin.event-ping.ping`，收到后让宠物冒泡。

- 权限：`notify.bubble`、`kernel.events`
- 没有托盘项；在插件中心安装后点「启用」即可，再配合 [`event-ping`](../event-ping/) 点击广播
