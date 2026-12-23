## 变更摘要

<!-- 说明改了什么、为什么改、影响谁。关联 Issue：Closes # -->

## 验证

<!-- 贴出实际执行的命令与结果；没有验证的内容请写明。 -->

- [ ] `pnpm test`
- [ ] `pnpm typecheck`
- [ ] `pnpm docs:build`（涉及文档时）
- [ ] `pnpm gate:all`（涉及运行时；先执行 `pnpm app:build`）

## 改动类型

- [ ] 修复问题
- [ ] 新功能
- [ ] 文档 / 站点
- [ ] 重构 / 构建 / CI
- [ ] 宠物包 / 插件 / 示例

## 提交前检查

- [ ] 已阅读 [CONTRIBUTING.md](https://github.com/sokis/open-capripet/blob/main/CONTRIBUTING.md) 与 [AGENTS.md](https://github.com/sokis/open-capripet/blob/main/AGENTS.md)
- [ ] 新的 `docs/**/*.md` 已登记到 `docs/.vitepress/docs-manifest.mjs`；未直接手改生成的 `docs/USER_GUIDE.md`
- [ ] 行为变更带测试；没有删除测试或放宽安全边界
- [ ] 没有提交 API Key、用户数据、`work/` 过程产物或 Claude 专用文件
- [ ] 同意以 MITNC-1.0 许可本次贡献
