"use strict";
// S1 可发现性的结构守门。
//
// 这里证明「入口和地图确实存在、数据合法、没有死链」，不证明用户真的看懂了
// （行为归 --gate-onboard 与人工验收）。价值：特征地图只有一份数据源，
// 谁新增功能忘了加条目、或写了不存在的跳转目标，测试会红。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const SRC = path.join(__dirname, "../../src");
const RENDERER = path.join(SRC, "renderer");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");

const ALLOWED_TARGETS = new Set(["todo", "chat", "packs", "plugins", "advanced", "settings", "map"]);

function featureMapEntries() {
  const src = fs.readFileSync(path.join(RENDERER, "feature-map.js"), "utf8");
  const entries = [];
  for (const line of src.split("\n")) {
    const m = line.match(/\{\s*id:\s*"([^"]+)",\s*title:\s*"([^"]+)",\s*desc:\s*"([^"]+)"/);
    if (!m) continue;
    const to = line.match(/\bto:\s*"([^"]+)"/);
    entries.push({ id: m[1], title: m[2], desc: m[3], to: to ? to[1] : null });
  }
  return entries;
}

describe("可发现性：功能地图", () => {
  it("条目 ≥ 25、id 唯一、跳转目标合法", () => {
    const entries = featureMapEntries();
    assert.ok(entries.length >= 25, `功能地图条目只有 ${entries.length} 条，目标 ≥ 25`);
    assert.equal(new Set(entries.map((e) => e.id)).size, entries.length, "功能地图有重复 id");
    for (const e of entries) {
      assert.ok(e.title && e.desc, `条目 ${e.id} 缺 title/desc`);
      if (e.to) assert.ok(ALLOWED_TARGETS.has(e.to), `条目 ${e.id} 的跳转目标 ${e.to} 不合法`);
    }
    // 至少一半条目能真的跳过去，否则地图就是一张只读清单。
    const jumps = entries.filter((e) => e.to).length;
    assert.ok(jumps >= entries.length / 2, `可跳转条目只有 ${jumps} 条，目标 ≥ 一半`);
  });

  it("面板有「设置 › 发现」入口，且渲染进独立视图", () => {
    const html = fs.readFileSync(path.join(RENDERER, "assistant.html"), "utf8");
    assert.match(html, /id="view-map"/, "缺少 view-map 容器");
    assert.match(html, /<script src="\.\/feature-map\.js"><\/script>/, "缺少 feature-map.js 脚本");
    assert.match(html, /id="discover-inner"/, "缺少能力发现容器");
    assert.match(html, /<script src="\.\/panel-discover\.js"><\/script>/, "缺少 panel-discover.js 脚本");
    const panel = fs.readFileSync(path.join(RENDERER, "assistant.js"), "utf8");
    assert.match(panel, /\['map', '发现'\]/, "设置二级导航缺少「发现」");
    assert.match(panel, /capabilitiesList/, "面板没有读取统一能力目录");
    const views = fs.readFileSync(path.join(RENDERER, "panel-views.js"), "utf8");
    assert.match(views, /renderMap\(\)/, "panel-views 未渲染功能地图");
    assert.match(views, /PanelFeatureMap\.init/, "功能地图未接入面板导航");
    assert.match(views, /PanelDiscover\.render/, "发现页没有接能力目录");
  });

  it("托盘有「能做什么？」入口", () => {
    const tray = read("tray/index.js");
    assert.match(tray, /label: "能做什么？"/, "托盘缺少功能地图入口");
    assert.match(tray, /assistant:view", "map"/, "托盘入口没有定位到地图页");
  });
});

describe("可发现性：首次引导", () => {
  const runtime = fs.readFileSync(path.join(RENDERER, "runtime/onboarding.js"), "utf8");

  it("引导是 ≥6 步的可跳过巡游，不是 3 句话", () => {
    const steps = (runtime.match(/\{ text: "[^"]+"/g) || []).length;
    assert.ok(steps >= 6, `引导步骤只有 ${steps} 步，目标 ≥ 6`);
    assert.match(runtime, /export function skipOnboarding\(\)/, "缺少 skipOnboarding 跳过入口");
    assert.match(runtime, /addEventListener\("pointerdown", skip, true\)/, "点屏幕跳过没接上");
    assert.match(runtime, /markOnboarded\(\)/, "引导结束没有写 onboarded");
    assert.match(runtime, /ring: true/, "引导里没有真开一次星环");
  });

  it("引导只跑一次：runOnboarding 有并发/重复保护", () => {
    assert.match(runtime, /if \(running\) return false;/, "缺少重复运行保护");
    assert.match(runtime, /if \(marked\) return;/, "完成写入缺少幂等保护");
    assert.match(runtime, /if \(!running\) return false;\s*finish\(\);/, "跳过没有立即写完成状态");
    const boot = fs.readFileSync(path.join(RENDERER, "runtime/index.js"), "utf8");
    assert.match(boot, /if \(!done\) return runOnboarding\(\)/, "启动路径没有按 onboarded 判断");
    assert.match(boot, /onboardSteps = ONBOARD_STEPS/, "门禁读不到引导步骤");
  });
});

describe("可发现性：待办空态的快速提醒反馈与发现入口", () => {
  const panel = fs.readFileSync(path.join(RENDERER, "assistant.js"), "utf8");

  it("空态「去设置 › 发现」是真实可点的 open-discover 入口，落到 设置 › 发现", () => {
    assert.match(panel, /class="cap-link" data-cmd="open-discover"/, "空态缺少可点击的发现入口");
    assert.match(panel, /case ['"]open-discover['"]: S\.view = ['"]settings['"]; S\.subs\.settings = ['"]map['"]; render\(\); break;/,
      "open-discover 没有路由到 设置 › 发现");
    assert.match(panel, /暂时没有要处理的事项|暂时没有待处理事项/, "空态引导文案被删掉");
    assert.match(panel, /已安排 \$\{sched\} 条提醒，见下方/, "有待办为空但已安排提醒时，空态没有「已安排 N 条」提示");
    assert.match(panel, /想让小羯陪你聊聊？/, "无 AI 伙伴时缺少引导开启的文案");
    assert.match(panel, /开启 AI 伙伴/, "空态入口没有提到 AI 伙伴");
  });

  it("快速提醒新增日程后自动展开并高亮新项，2s 推送/手动开合不打架", () => {
    // 只有真实新增了 event（含 fallback note 带 event）才展开；note 无 event 不触发。
    assert.match(panel, /if \(r\.event\) \{ eventsFlash = r\.event\.id; renderEvents\(true\); \}/,
      "快速提醒成功后没有按新增 event 展开日程");
    assert.match(panel, /function renderEvents\(force = false\)/, "renderEvents 缺少 forceOpen 入参");
    assert.match(panel, /if \(force\) \{ eventsOpen = true; eventsSig = ''; \}/, "forceOpen 没有跳过 sig 早退/旧 open 覆盖");
    assert.match(panel, /eventsOpen, eventsFlash\]/, "events 签名没带 open/flash，2s 推送或手动开合会失步");
    assert.match(panel, /eventsFlash === e\.id \? ' flash' : ''/, "新日程没有高亮 class");
    assert.match(panel, /data-event-id="\$\{esc\(e\.id\)\}"/, "新日程没有稳定 DOM 钩子");
    assert.match(panel, /\.scrollIntoView\(\{ block: 'nearest' \}\)/, "新日程没有滚到主视区");
    assert.match(panel, /const sched = S\.items\.filter\(\(x\) => x\.status === 'snoozed' && x\.wakeAt\)\.length \+ \(\(b && b\.events\) \|\| \[\]\)\.length/,
      "已安排计数没有包含稍后提醒 + 日程");
    assert.match(panel, /const sig = JSON\.stringify\(\[todoItems, S\.tasks, S\.flashId \|\| '', sched, chatOn\]\)/,
      "待办签名没带已安排计数/陪伴状态，空态提示不会随日程或能力刷新");
  });
});
