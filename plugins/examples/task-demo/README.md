# 任务演示（task-demo）

演示 `assistant.task`：

- 点击托盘添加任务 `{ title, dueMin }`；
- 插件页「插件任务」区可以完成/失败；
- 状态变化会发出 `task.created` / `task.completed` / `task.failed` 宿主事件。

- 权限：`tray.contribution`、`notify.bubble`、`assistant.task`
- 存储：`<userData>/plugin-tasks.json`（与 `pet-state.json` 分离）
