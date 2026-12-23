# body — 能力注册、身体感知与执行

`body/` 连接宠物状态、宿主服务与内嵌 Bot。类型和字段真源是 `packages/contracts/src/body.ts`；工具名称、参数、风险与审批策略以 `bot/tool-contracts.js` 为准；用户向能力说明见 `docs/agent/bot-capability-map.md`。

## 模块

| 文件 | 作用 |
|---|---|
| `registry.js` | `CapabilityRegistry`：provider 注册、注销、校验、快照与代际管理 |
| `providers/` | pet / assistant / memory / workspace / platform 五类宿主能力声明 |
| `snapshot.js` | 从宿主 provider 构建初始 Registry 与能力快照 |
| `contracts.js` | 运行时加载 Body 类型、字段与共享常量 |
| `percept.js` | 聚合 renderer、宠物驱动、助理、宠物包和记忆状态，生成 digest、detail 与 prompt section |
| `search.js` | 对能力和动态资源建立中文 bigram、英文词项索引 |
| `surface.js` | 计算 CORE、路由预取和搜索激活的工具面，处理功能开关与失效 |
| `actuator.js` | 执行动作、剧情、资料片、宠物包与情境操作，并等待真实回执或事务结果 |
| `families.js` | 从能力声明派生 Harness 工具族 |
| `guide.js` | 用户导览会话：受控导航、控件高亮、真实完成观察与超时清理 |
| `contributions.js` | 将插件贡献注册为可发现、可失效的 Bot 能力 |
| `contribution-wiring.js` | 连接插件生命周期、能力注册表与工具授权清理 |
| `index.js` | 对外导出 Registry、快照、感知、搜索与工具面接口 |

renderer 侧由 `renderer/runtime/body-report.js` 与 `body-report-model.js` 上报白名单状态；动作即时回执由 `renderer/runtime/action-ack.js` 和 `intent.js` 返回。

## 核心约束

- 能力由 host、内容和插件 provider 动态注册；不要在路由或工具执行层另建能力清单。
- 每个宿主 body 工具必须恰好归属一条能力。`capability_search` 与 `guide_start` 是 meta 工具，不计入 body 工具覆盖。
- `group` 是能力搜索域，`family` 是 Harness 工具族，两者独立。
- `read.digest` 只能引用 digest 字段，`read.detail` 只能引用 detail 字段；internal 字段不进入 prompt 或工具详情。
- 功能开关、provider 停用、换包或内容指纹变化会更新工具面；已失效能力不能继续执行。
- 搜索只负责发现，不改变风险、审批或 `allowedTools` 权限。
- 身体感知只包含白名单字段。待办和记忆只注入计数或规定摘要，不带标题、原文、路径、密钥或截图。
- `sections.body` 上限为 1024 字节；超限时按优先级丢弃可选段，最后按 UTF-8 边界截断。
- renderer 快照超过 5 秒视为 stale；`bootId` 变化或 renderer-ready 会清除旧快照。
- 动作执行保留仲裁、冷却与中断约束；即时回执超时时返回未知状态，不把已下发当成已播放。

当前快照包含 5 个 host provider、58 条能力、30 个感知字段和 74 个 body 工具；这些不变量由 `apps/desktop/runtime/tests/body/` 覆盖。

## 验证

```bash
node --test 'apps/desktop/runtime/tests/body/*.test.js'
pnpm gate:body
pnpm gate:bot
pnpm test
pnpm typecheck
```
