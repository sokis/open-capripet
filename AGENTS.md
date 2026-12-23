# AGENTS.md

本文件适用于整个仓库。**文档与 Wiki 治理以本文件为唯一真源**；代码、运行时和发布约束见 `README.md` 与 `docs/`（契约在 `docs/architecture/`，作者指南在 `docs/plugins/authoring.md` 等）。

## 0. 禁用 Claude 专用文件/配置

- 本仓库**禁止 Claude Code / CLAUDE**：不得新增 `CLAUDE.md`、`.claude/` 目录、Claude Code skill/配置，也不得在提示词、UI 或文档里指向它们。
- 许可证为 **MIT + NO CLAUDE License（MITNC-1.0，`LICENSE`）**：保留版权/许可声明与 Section 2（NO CLAUDE EXCLUSION）；不要改回普通 MIT、删除 `LICENSE` 的排除条款或移除 `docs/public/robots.txt` 的 Anthropic 爬虫限制。
- 开发代理统一遵循 `AGENTS.md`、`README.md` 与 `docs/`；插件作者相关提示词只用「AI 编程助手 / 外部 Agent」这类通用称呼，不绑定具体产品。
- `apps/desktop/scripts/check-repo.mjs` 会拦截重新出现在仓库根的 `CLAUDE.md` 或 `.claude/`。
- `docs/ip/**` 与 `docs/public/ip/**` 属于《四年级老大哥》的独立版权 IP 素材（见 `NOTICE.md`）：不适用 MITNC-1.0；收录时必须保留版权归属与独立版权限制，不得改写成开源许可。

## 1. 一个事实一个真源

- 文档只记录长期有效的事实；不为了会话总结、完成任务或显得齐全而重复抄写同一事项。
- 不在 README、Release Notes、架构文档或新文件中重复抄写完整功能清单、工具数量、插件数量、默认开关和操作步骤；链接到唯一真源。
- 当前功能与数量来自结构化源：能力目录、Bot 工具注册表、插件清单、宠物包、资料片、情境和外部 Agent 清单。
- 用户操作正文只维护在 `tools/docs/user-guide.template.md`；`docs/USER_GUIDE.md` 是生成物。
- 插件开发以 `docs/plugins/authoring.md` 为主，宠物包制作以 `docs/packs/authoring.md` 为主，其他文档引用它们，不另写一套教程。

## 2. 文档收录

- `docs/` 只收录面向使用者和开发者的正式文档：当前用户与开发指南、现行架构契约、Release Notes 和 IP 规范。
- `docs/**/*.md` 必须登记到 `docs/.vitepress/docs-manifest.mjs`，Wiki 首页 `docs/index.md` 除外。新增页面还必须加入 `tools/security/public-boundary.json` 的精确白名单；`docs:check` 会拒绝未登记或未获许可的路径。
- 登记时选择且只选择一个分组：`current`（现行）、`reference`（参考）。未登记、重复登记或登记不存在的文件都会使检查失败。
- 不在仓库根目录新增 `SUMMARY.md`、`FEATURES.md`、`GUIDE.md` 等替代入口。
- 设计草案、计划、评审、检查清单、验证记录和实施日志不放进 `docs/`。确需公开时，先把其中描述当前行为的部分整理成正式文档，再登记。

## 3. 当前与参考不能混写

- 当前功能以用户手册和结构化清单为准；参考文档用于保留版本背景，不代表当前行为。
- Release Notes 只记录该版本变化、升级影响与验证结果，不复制整份用户手册。
- 不编造功能、入口、数量、测试结论、日期或验证状态；代码没有证明的能力不得写成已可用。

## 4. 生成物与路径

- 禁止手改 `docs/USER_GUIDE.md`。修改模板或结构化源后运行 `pnpm docs:guide`。
- 正式文档保持稳定路径。确需移动在线文档时，同一次修改中更新导航清单和所有内部引用，并运行完整文档检查；不得留下双份正文充当兼容方案。
- 在线文档不得链接仓库外的本地文件或个人目录；需要的事实应写入正式文档或链接公开源码。
- Wiki 配置、主题、缓存和构建产物放在 `docs/.vitepress/`；缓存与 `dist` 不入库。

## 5. AI 修改文档的完成条件

涉及功能、入口或文档结构时，按实际影响执行：

```bash
pnpm docs:guide        # 结构化清单或手册正文变化后生成
pnpm docs:check        # 检查手册漂移、文档登记、重复与漏项
pnpm docs:build        # 完整构建 Wiki，并检查内部死链
pnpm test              # 常规工程测试；包含 docs:check
```

- 新增或移动 Markdown、修改导航后必须跑 `pnpm docs:build`，不能只凭肉眼声称链接正常。
- 修改 Wiki 页面、样式或交互后，需要在浏览器实际打开验证；没有验证就明确说明。
- 交付时只报告实际执行并通过的检查，不把“应该能构建”写成“构建通过”。

## 6. 内容边界与防泄漏

- 本仓库只包含可公开的内容，路径边界由 `tools/security/public-boundary.json` 维护；未列入白名单的路径不得进入当前树或提交历史。
- 不得提交凭据、个人数据、带隐私信息的截图、本机绝对路径、内部流程记录或与公开项目无关的内部系统名称。
- 文本内容由 `tools/security/check-disclosure.mjs` 守门；路径、历史与敏感凭据分别由 `check-public-boundary.mjs` 和 `check-sensitive.mjs` 检查。
- `pnpm install` 会安装 `.githooks/pre-push`（也可手动 `pnpm hooks:install`）。不要绕过 hook 或使用 force push 把未通过门禁的内容写入历史；需要清理历史时，从通过检查的干净快照重建。
