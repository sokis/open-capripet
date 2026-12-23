// Wiki 文档登记唯一真源：在线文档必须归入一个分组，check-wiki.mjs 会检查遗漏与重复。
// link 使用 VitePress 路径（不带 .md）；设计草案、计划、评审与实施记录不进入正式文档站点。
export const DOC_GROUPS = [
  {
    text: "使用与开发",
    status: "current",
    collapsed: false,
    items: [
      { text: "用户手册", link: "/USER_GUIDE" },
      { text: "插件作者指南", link: "/plugins/authoring" },
      { text: "插件开发实战", link: "/plugins/walkthrough" },
      { text: "宠物包作者指南", link: "/packs/authoring" },
      { text: "外部 Agent", link: "/agent/README" },
      { text: "Bot 能力地图", link: "/agent/bot-capability-map" },
    ],
  },
  {
    text: "现行架构",
    status: "current",
    collapsed: false,
    items: [
      { text: "内容与插件分类", link: "/architecture/taxonomy" },
      { text: "仓库目录约定", link: "/architecture/repo-layout" },
    ],
  },
  {
    text: "发布记录",
    status: "reference",
    collapsed: true,
    items: [
      { text: "v1.2.2 发布说明", link: "/releases/v1.2.2" },
      { text: "v1.2.0 发布说明", link: "/releases/v1.2.0" },
    ],
  },
  {
    text: "IP 品牌与世界观（版权参考）",
    status: "reference",
    collapsed: false,
    items: [
      { text: "IP 总览与版权说明", link: "/ip/README" },
      { text: "品牌与世界观设定", link: "/ip/brand-world" },
      { text: "视觉识别与特征分解", link: "/ip/character-reference" },
      { text: "品牌图库", link: "/ip/gallery" },
    ],
  },
];
