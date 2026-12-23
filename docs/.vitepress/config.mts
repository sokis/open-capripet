import { defineConfig } from "vitepress";
import { DOC_GROUPS } from "./docs-manifest.mjs";

// GitHub Pages 项目站点部署在 /<repo>/ 下；本地与默认构建保持根路径。
const base = (process.env.VITEPRESS_BASE || "/").replace(/\/?$/, "/");

// 这些链接指向仓库里的源码，不是 Wiki 页面；仓库外文件与其它死链仍然 FAIL。
const REPOSITORY_RESOURCE_LINK = /^\.\/(?:\.\.\/)+(?:apps\/|packages\/|plugins\/|packs\/|extensions\/|envs\/|tools\/|release\/|README(?:\.md)?(?:\/|$)|PRODUCT(?:\.md)?(?:\/|$)|AGENTS(?:\.md)?(?:\/|$))/;

export default defineConfig({
  base,
  lang: "zh-CN",
  title: "小羯 Wiki",
  titleTemplate: ":title · 小羯 Wiki",
  description: "小羯桌宠的当前用户手册、开发指南、架构契约、发布记录与 IP 规范。",
  cleanUrls: true,
  lastUpdated: true,
  ignoreDeadLinks: [REPOSITORY_RESOURCE_LINK],
  head: [
    ["link", { rel: "icon", type: "image/png", href: "/brand.png" }],
    ["meta", { name: "theme-color", content: "#176f75" }],
  ],
  // 项目文档包含大量 <userData>、<id> 等伪标签；统一按纯文本处理，避免被 Vue 当成组件。
  markdown: { lineNumbers: true, html: false },
  themeConfig: {
    logo: "/brand.png",
    siteTitle: "小羯 Wiki",
    nav: [
      { text: "用户手册", link: "/USER_GUIDE" },
      { text: "开发指南", link: "/plugins/authoring" },
      { text: "现行架构", link: "/architecture/taxonomy" },
      { text: "IP 设定", link: "/ip/README" },
      { text: "发布记录", link: "/releases/v1.2.2" },
    ],
    sidebar: DOC_GROUPS.map(({ text, collapsed, items }) => ({ text, collapsed, items })),
    search: { provider: "local" },
    outline: { level: [2, 3], label: "本页目录" },
    docFooter: { prev: "上一页", next: "下一页" },
    lastUpdated: { text: "最后更新" },
    socialLinks: [
      { icon: "github", link: "https://github.com/sokis/open-capripet" },
    ],
    editLink: {
      pattern: "https://github.com/sokis/open-capripet/edit/main/docs/:path",
      text: "在 GitHub 上编辑此页",
    },
    footer: {
      message: "一个事实一个真源；只收录当前正式文档，过去式材料不代表当前功能。",
      copyright: "小羯桌宠 · 本机项目 Wiki",
    },
  },
});
