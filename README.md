<div align="center">

<img src="docs/public/pet-idle.webp" alt="小羯 idle 循环动画" width="200" />

# 小羯桌宠 · Xiaojie

**一只住在桌面上、会陪你、会记事、偶尔也有点小脾气的小羯羊。**

[![CI](https://github.com/sokis/open-capripet/actions/workflows/governance.yml/badge.svg?branch=main)](https://github.com/sokis/open-capripet/actions/workflows/governance.yml)
[![CodeQL](https://github.com/sokis/open-capripet/actions/workflows/codeql.yml/badge.svg?branch=main)](https://github.com/sokis/open-capripet/actions/workflows/codeql.yml)
[![Release](https://img.shields.io/github/v/release/sokis/open-capripet?sort=semver&display_name=tag)](https://github.com/sokis/open-capripet/releases/latest)
[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A5%2022-339933?logo=node.js&logoColor=white)](package.json)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)
[![Stars](https://img.shields.io/github/stars/sokis/open-capripet?style=social)](https://github.com/sokis/open-capripet/stargazers)

[用户手册](docs/USER_GUIDE.md) · [Wiki](docs/index.md) · [插件开发](docs/plugins/authoring.md) · [宠物包制作](docs/packs/authoring.md) · [IP 设定](docs/ip/README.md) · [参与贡献](CONTRIBUTING.md) · [更新日志](CHANGELOG.md)

</div>

小羯桌宠是一只常驻 macOS 菜单栏的 Electron 桌面宠物。角色由**宠物包**定义，皮肤、情境、资料片按权限叠加；代码插件经**微内核 + QuickJS-WASM 沙箱**接入。换一个宠物包，就能换一只宠物。

> 设计口号：**体验分内容和插件，内核握边界**。

## 动作预览

小羯是只会动的桌宠。下面的循环动图都由内置宠物包的原画图集帧生成：

| 走路 · walk | 打招呼 · greet | 欢呼 · cheer |
| --- | --- | --- |
| <img src="docs/public/animations/pet-walk.webp" width="150" alt="小羯走路循环动画"> | <img src="docs/public/animations/pet-greet.webp" width="150" alt="小羯打招呼循环动画"> | <img src="docs/public/animations/pet-cheer.webp" width="150" alt="小羯欢呼循环动画"> |
| 互动 · interact | 睡觉 · sleep | |
| <img src="docs/public/animations/pet-interact.webp" width="150" alt="小羯互动循环动画"> | <img src="docs/public/animations/pet-sleep.webp" width="150" alt="小羯睡觉循环动画"> | |

<sub>动图为 README 预览，统一循环播放；应用内是否循环由宠物包的 `states[].loop` 决定。素材版权说明见 [NOTICE.md](NOTICE.md)。重生成：`python3 tools/assets/make_readme_animations.py`。</sub>

## 界面预览

| 待办与快速提醒 | 能力发现 |
| --- | --- |
| <img src="docs/public/screenshots/todo-quick-add.png" width="320" alt="待办与快速提醒"> | <img src="docs/public/screenshots/discover.png" width="320" alt="能力发现"> |
| 插件中心 | AI 陪伴（可选能力） |
| <img src="docs/public/screenshots/plugin-center.png" width="320" alt="插件中心"> | <img src="docs/public/screenshots/companion-chat.png" width="320" alt="AI 陪伴"> |

<sub>截图来自隔离的测试 profile，界面与内容以当前版本为准。</sub>

## 它能做什么

- **桌面互动**：点击、拖拽、抛掷、双击 / 右键星环；会自己溜达、睡觉、看你的光标，也有自己的情绪边界。
- **记事与提醒**：一句「15 分钟后提醒我喝水」就能快速排程；待办、规则、例程与后台任务到点用气泡或系统通知提醒。
- **AI 陪伴（可选，默认关闭）**：接本机 Ollama 或你配置的模型，能聊天、记事、操作宠物、使用小桌子沙箱；高风险动作走审批。启用入口在「设置 › 发现」。
- **内容可替换**：宠物包、皮肤、情境、资料片；支持导入 Codex 风格的外部宠物。
- **有边界的插件平台**：权限白名单、沙箱、声明式设置与面板；第三方插件还能向 Bot 贡献带审批的工具。
- **本机优先**：没有账号和云同步；设置、聊天与记忆默认留在本机；模型与密钥由你自己配置。

完整的当前功能、入口与数量以[用户手册](docs/USER_GUIDE.md)和结构化清单为唯一真源。

## 下载与运行

### 使用发布包

前往 [GitHub Releases](https://github.com/sokis/open-capripet/releases/latest) 下载 macOS / Windows / Linux 包。当前桌面构建使用 ad-hoc 签名（未公证），macOS 首次打开若被拦截，请按对应发布说明中的方式放行。

### 从源码运行

要求：macOS、Node.js 22+、pnpm 10.24 与 Python 3。素材与打包脚本需要 Pillow、numpy，用工程虚拟环境安装即可：

```bash
git clone https://github.com/sokis/open-capripet.git
cd open-capripet
pnpm install
pnpm runtime:electron

python3 -m venv .pet-venv
.pet-venv/bin/pip install -r tools/requirements.txt

pnpm app:build   # 打包 小羯桌宠.app（含打包硬闸门）
pnpm app:start   # 启动
```

`pnpm app:build` 会自动使用 `.pet-venv`。想改素材、做宠物包，可以打开素材台：

```bash
pnpm studio      # http://localhost:5273
```

### 常用脚本

| 目的 | 命令 |
| --- | --- |
| 单元测试 + 结构检查 | `pnpm test` |
| 全仓类型检查 | `pnpm typecheck` |
| 本地阅读 Wiki | `pnpm docs:dev` |
| 生成并检查 Wiki | `pnpm docs:build` |
| 运行时全量门禁 | `pnpm gate:all` |
| 三平台打包 | `pnpm release` |
| 静态校验一个插件目录 | `pnpm plugin:check <dir>` |

`pnpm gate:all` 跑在真实 Electron 与已打包的 `小羯桌宠.app` 上；改动运行时后先 `pnpm app:build`。更多命令与参数见 `package.json` 和 [`docs/index.md`](docs/index.md)。

## 架构

```text
packs/ · extensions/ · envs/        纯数据内容：宠物包 / 资料片 / 情境
              │  pet-spec 校验 + pet-core 合并
              ▼
     petpack://active/ ──▶ Electron 运行时（main / preload / renderer）
              ▲
   pet-kernel 能力注册表 / 事件总线 ── QuickJS-WASM 沙箱 ── 插件
```

- **包是纯数据**：只允许 `.json/.png/.txt/.md`，没有代码、没有符号链接；运行时只经 `petpack://active/` 读包。
- **插件有边界**：QuickJS-WASM 沙箱 + 权限白名单；默认不启用，安装不等于执行。
- **能力按需装载**：数据、情境、资料片与插件贡献统一进能力目录；治理与当前分类见[分类与权限](docs/architecture/taxonomy.md)。
- **AI 只是可选层**：模型出网、工具调用、审批与审计由宿主控制；默认关闭。

更深入的契约：[分类与权限](docs/architecture/taxonomy.md) · [仓库目录约定](docs/architecture/repo-layout.md) · [Bot 能力地图](docs/agent/bot-capability-map.md) · [全部在线文档](docs/index.md)。

## 仓库结构

| 路径 | 内容 |
| --- | --- |
| `apps/desktop/` | Electron 运行时、门禁与构建脚本 |
| `apps/pet-studio/` | Vite + React 素材台 |
| `packages/` | 契约、内核、插件 SDK、纯函数与遥测等 workspace 包 |
| `packs/` · `extensions/` · `envs/` | 宠物包、资料片、情境等纯数据内容 |
| `plugins/` | 内置插件与示例插件 |
| `tools/` | 构建、素材、文档与开发脚本 |
| `docs/` | Wiki 活文档，入口是 [`docs/index.md`](docs/index.md) |

目录边界的完整约定见 [`docs/architecture/repo-layout.md`](docs/architecture/repo-layout.md)。

## 质量门

- 没有独立 lint 框架。`pnpm test` 包含 Vitest / node:test 单元测试，以及文件行数、仓库结构、渲染器边界、工具契约、敏感信息、文档漂移等检查。
- `pnpm security:check` 拒绝入库的 `*.map` source map、`.env` 环境文件、私钥/证书与高置信度 token；不要把 API Key、个人数据或带隐私信息的截图提交进来。
- `pnpm security:disclosure` 扫描已跟踪文本中的内部系统名称、本机路径和协作过程用语；本仓库的 `pnpm test`、pre-push 与 `public-boundary` CI 会执行对应检查。
- `pnpm gate:all` 在打包后的应用上运行真实 Electron 门禁，覆盖包、情境、插件、聊天、审批、气泡与交互等闭环；任一 FAIL 即非零退出。全量运行约 14 分钟。
- CI 见 [`.github/workflows/governance.yml`](.github/workflows/governance.yml)：普通提交跑静态检查、依赖审计、真实构建与运行时门禁；`v*` tag 触发三平台打包并发布 GitHub Release（正式 tag 用 `docs/releases/` 的说明作为 Release Notes）。
- 仓库转为公开后，CodeQL、Dependency Review、OpenSSF Scorecard 与 Wiki GitHub Pages 工作流会自动生效；Pages 需要在仓库 Settings 里把 Source 设为 GitHub Actions。

## 参与贡献

欢迎各种形式的贡献：报 Bug、改进文档、做宠物包 / 插件、修代码。

- 先读 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)；
- Issue 使用 [Bug / Feature 表单](https://github.com/sokis/open-capripet/issues/new/choose)；
- 使用问题或想法也可以到 [GitHub Discussions](https://github.com/sokis/open-capripet/discussions) 讨论；
- 安全问题请按 [SECURITY.md](SECURITY.md) 私密报告，不要公开披露；
- 开发代理与自动化的仓库约定见 [AGENTS.md](AGENTS.md)。

## 支持小羯

如果小羯对你有帮助，最直接的支持是：

- ⭐ 给仓库点一个 Star；
- 🐛 用 Issue 表单反馈问题、分享使用场景；
- 📣 把项目分享给需要的朋友；
- 🧩 做一个插件或宠物包，或者一起来写文档。

## 许可证

本项目采用 **MIT + NO CLAUDE License（MITNC-1.0，SPDX：`LicenseRef-MITNC-1.0`）**：除 **Anthropic, PBC 及其关联方**外，其余使用者可按 MIT 风格条款自由使用、修改、分发与商用；不得向 Excluded Party 再许可、转让或提供本项目或其衍生作品。完整条款见 [`LICENSE`](LICENSE)（源自 [the-shop/mitnc](https://github.com/the-shop/mitnc)）。

**小羯 IP 品牌素材不属于上述许可范围**：[`docs/ip/`](docs/ip/README.md) 与 [`docs/public/ip/`](docs/public/ip/) 中的设定文字、原画、LOGO、海报与规范图版权归《四年级老大哥》所有，保留独立版权限制；未经版权方许可不得再使用。详见 [NOTICE.md](NOTICE.md)。

> MITNC-1.0 是**针对特定主体的源码可用（source-available）许可证**，不是 OSI 开源或 FSF 自由软件许可证。第三方依赖与上游代码保留各自许可证。文档站点附带 Anthropic 爬虫的 [`robots.txt`](docs/public/robots.txt) 限制；`robots.txt` 不约束 GitHub 仓库页。
>
