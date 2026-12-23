# 参与贡献

感谢你愿意帮助小羯变得更好。无论是报告问题、改进文档、分享宠物包与插件，还是修改代码，都欢迎。

参与本项目即表示你同意遵守[行为准则](CODE_OF_CONDUCT.md)，并以 [MITNC-1.0](LICENSE) 许可你的贡献。

## 可以怎么参与

- **报告问题**：使用 [Bug report 表单](https://github.com/sokis/open-capripet/issues/new/choose)，附上版本、复现步骤和已脱敏的日志。
- **提出建议**：先开 Feature request，说明使用场景与期望结果，再讨论实现方式。
- **改进文档**：用户手册的正文在 `tools/docs/user-guide.template.md`，插件与宠物包指南分别在 `docs/plugins/`、`docs/packs/`。
- **写插件 / 做宠物包**：从[插件作者指南](docs/plugins/authoring.md)与[宠物包作者指南](docs/packs/authoring.md)开始；示例在 `plugins/examples/`。
- **修代码**：先看 [AGENTS.md](AGENTS.md)、[仓库目录约定](docs/architecture/repo-layout.md) 和 [质量门与脚本](README.md)。欢迎从小而明确的 Issue 开始。

## 开发环境

- macOS（桌宠运行时目前只对 macOS 做完整门禁；Windows / Linux 为便携构建）
- Node.js 22+
- pnpm 10.24.0（版本固定在根 `package.json` 的 `packageManager`）
- Python 3（素材与打包脚本需要 Pillow、numpy）

```bash
git clone https://github.com/sokis/open-capripet.git
cd open-capripet
pnpm install
pnpm runtime:electron

python3 -m venv .pet-venv
.pet-venv/bin/pip install -r tools/requirements.txt
```

`pnpm app:build` 会自动使用 `.pet-venv`，无需手工修改 `PATH`。

测试里的日期、提醒与静音时段用例按 `Asia/Shanghai` 本地时区编写，CI 也固定了这个时区。
如果你在别的时区开发，运行测试前请设置 `TZ=Asia/Shanghai`。

## 常用命令

| 目的 | 命令 |
| --- | --- |
| 启动素材台 | `pnpm studio` |
| 构建桌宠 | `pnpm app:build` |
| 启动桌宠 | `pnpm app:start` |
| 单元测试与结构检查 | `pnpm test` |
| 类型检查 | `pnpm typecheck` |
| 生成并检查 Wiki | `pnpm docs:build` |
| 运行时全量门禁（48 项） | `pnpm gate:all` |

完整脚本清单见根 `package.json` 与 README 的[质量门](README.md#质量门)。

## 提交之前

1. **让检查通过**：至少运行 `pnpm test` 与 `pnpm typecheck`；涉及文档时运行 `pnpm docs:build`。改动运行时行为时，先 `pnpm app:build`，再运行相关门禁（完整门禁约 14 分钟）。
2. **为行为变更补测试**：优先扩展现有测试或门禁；不要为了过关删除测试、放宽断言或降低权限边界。
3. **遵守文档治理**：`AGENTS.md` 是文档治理的唯一真源。`docs/**/*.md` 必须登记到 `docs/.vitepress/docs-manifest.mjs` 的一个分组；不要手改生成的 `docs/USER_GUIDE.md`，改模板后运行 `pnpm docs:guide`。
4. **遵守结构与隐私约束**：运行时代码不得依赖门禁或 `tools/`；单文件行数、目录边界、敏感文件与 `source map`（`.map`）由 `pnpm test` / `pnpm security:check` 守门。不要把 API Key、`.env`、私钥/证书、个人数据、带隐私信息的截图或 `work/` 下的过程产物提交进来。
5. **不要新增 Claude 专用文件**：仓库禁止 `CLAUDE.md`、`.claude/` 以及指向 Claude 专用配置的指引；同时请保留许可证的 NO CLAUDE EXCLUSION 条款。

## Pull Request

- 一个 PR 解决一件事，说明**改了什么、为什么改、怎么验证**；关联相关 Issue。
- 建议使用 Conventional Commits 前缀（`feat:`、`fix:`、`docs:`、`test:`、`refactor:`、`chore:`）；中文或英文描述均可，历史提交以中文为主。
- 涉及界面或交互改动时，附上前后截图或录屏（请使用隔离的测试数据）。
- 维护者可能会请你补充测试、文档或缩小改动范围；合并前需要至少一项验证记录。

## 许可

除另有说明外，提交到本仓库的贡献均以 **MIT + NO CLAUDE License（MITNC-1.0，SPDX：`LicenseRef-MITNC-1.0`）** 授权。该许可证是针对特定主体的源码可用许可证，不是 OSI/FSF 意义上的开源许可证；提交前请确认你接受这些条款，并保留第三方代码原有的许可证声明。

`docs/ip/` 与 `docs/public/ip/` 中的「小羯」IP 品牌素材版权归《四年级老大哥》所有，保留独立版权限制，不在上述贡献许可范围内；详见 [NOTICE.md](NOTICE.md)。
