"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

async function load() {
  return import("../../src/renderer/capabilities/ring-layout.js");
}

describe("ring-layout", () => {
  it("places six core slots on the 300° arc with a bottom gap", async () => {
    const { layoutRing, slotAngles, polar, defaultHead } = await load();
    assert.deepEqual(slotAngles(6), [210, 270, 330, 30, 90, 150]);
    const head = defaultHead(128);
    const layout = layoutRing({
      mode: "full", size: 128, center: head,
      core: ["a", "b", "c", "d", "e", "f"],
      groups: [],
      reduced: true,
    });
    assert.equal(layout.slots.filter((s) => s.kind === "core").length, 6);
    assert.equal(layout.slots.filter((s) => s.kind === "host").length, 4);
    const inner = layout.slots.filter((s) => s.ring === "inner");
    const upLeft = inner.find((s) => s.id === "c"); // 第三槽 330°，在头的左上方
    assert.ok(upLeft.y < head.y);
    const bodyGap = polar(head.x, head.y, layout.r1, 180);
    // 180° 是正下，不应有槽位点在缺口中心。
    const hitGap = inner.some((s) => Math.hypot(s.x - bodyGap.x, s.y - bodyGap.y) < 8);
    assert.equal(hitGap, false);
  });

  it("normalizes legacy arc to full; compact keeps 4 core + chat/notes/more inside the base radius", async () => {
    const { layoutRing, hitTest, canOpenRing, bloomEdge, scaleK } = await load();
    // 旧 arc 半环已移除：传入 arc 也按 full 生成，避免再出现「外环落在窗口外」。
    const legacy = layoutRing({
      mode: "arc", size: 128, center: { x: 64, y: 55 },
      core: ["a", "b", "c", "d", "e", "f"],
      visibleSlots: [210, 270, 330, 30],
      reduced: true,
    });
    assert.equal(legacy.mode, "full");
    assert.equal(legacy.slots.filter((s) => s.kind === "core").length, 6);

    const compact = layoutRing({
      mode: "compact", size: 128, center: { x: 64, y: 55 },
      core: ["a", "b", "c", "d", "e", "f"],
      reduced: true,
    });
    assert.equal(compact.r1, 0.34 * 128);
    assert.deepEqual(compact.slots.filter((s) => s.kind === "core").map((s) => s.id), ["a", "b", "c", "d"]);
    // 贴边也不能丢面板入口：聊天 / 待办 / 更多都在；「休息」退到「更多」的原生菜单。
    assert.deepEqual(compact.slots.filter((s) => s.kind === "host").map((s) => s.id),
      ["host:chat", "host:notes", "host:more"]);
    assert.equal(compact.slots.some((s) => s.id === "host:rest"), false);
    assert.equal(compact.slots.length, 7);
    assert.deepEqual(compact.coreHidden, ["e", "f"]);
    // 7 个槽位必须是不同角度、互不重叠，且全部收在基础窗内。
    const compactAngles = compact.slots.map((s) => Math.round(s.angle * 100) / 100);
    assert.equal(new Set(compactAngles).size, compactAngles.length);
    assert.equal(new Set(compact.slots.map((s) => `${Math.round(s.x)},${Math.round(s.y)}`)).size, compact.slots.length);
    for (const slot of compact.slots) {
      assert.ok(slot.x >= 0 && slot.y >= 0 && slot.x <= 128 && slot.y <= 128,
        `compact slot ${slot.id} outside base window: ${slot.x},${slot.y}`);
    }
    const all = compact.slots;
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        const d = Math.hypot(all[i].x - all[j].x, all[i].y - all[j].y);
        assert.ok(d >= 28, `${all[i].id} / ${all[j].id} overlap: d=${d.toFixed(1)}`);
      }
    }
    // 宿主动作仍然可命中：compact 的「聊天」不是装饰。
    const chat = compact.slots.find((s) => s.id === "host:chat");
    assert.equal(hitTest(compact, chat.x, chat.y).id, "host:chat");
    const hit = hitTest(compact, compact.slots[0].x, compact.slots[0].y);
    assert.equal(hit.id, "a");
    assert.equal(bloomEdge(128), 248);
    assert.equal(scaleK(96) > 0.8, true);
    assert.equal(canOpenRing({ chatBeat: "listening" }), false);
    assert.equal(canOpenRing({ frozen: true }), false);
    assert.equal(canOpenRing({ dragging: true }), false);
    assert.equal(canOpenRing({ quiet: true }), true);
    assert.equal(canOpenRing({}), true);
  });

  it("drills a group into the inner ring instead of stacking an outer subring", async () => {
    const { layoutRing, driftedAngle } = await load();
    const now = 4000;
    const a = driftedAngle(210, "cheer", now);
    const b = driftedAngle(210, "cheer", now);
    assert.equal(a, b);
    const layout = layoutRing({
      mode: "full", size: 128, center: { x: 64, y: 55 },
      core: ["cheer", "nod"],
      groups: [
        { id: "sea", label: "海王", actions: ["poseidon", "surf", "rapids", "bubble", "fish", "summonfish"] },
        { id: "day", label: "日常", actions: ["heart"] },
      ],
      labels: { heart: "比心", poseidon: "海王降临" },
      openGroup: "sea",
      reduced: true,
    });
    // 下钻：分组动作占用内环（不是外叠一圈 r3 子环）。
    const inner = layout.slots.filter((s) => s.ring === "inner");
    assert.deepEqual(inner.map((s) => s.id), ["poseidon", "surf", "rapids", "bubble", "fish", "summonfish"]);
    assert.ok(inner.every((s) => s.kind === "ext"));
    assert.equal(layout.slots.filter((s) => s.ring === "sub").length, 0);
    assert.deepEqual(layout.coreHidden, ["cheer", "nod"]);
    // 外环保留宿主动作；激活分组高亮，其它分组压暗但仍可点。
    const sea = layout.slots.find((s) => s.id === "group:sea");
    const day = layout.slots.find((s) => s.id === "group:day");
    assert.equal(sea.active, true);
    assert.equal(sea.dimmed, false);
    assert.equal(day.active, false);
    assert.equal(day.dimmed, true);
    assert.equal(layout.slots.filter((s) => s.kind === "host").length, 4);
    // 分组卫星用该资料片第一个动作的记号（这里 poseidon），悬停前就能区分。
    assert.equal(sea.markId, "poseidon");
    // 内环 + 外环圆盘不重叠（中心距大于两个半径和）。
    const all = layout.slots;
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        const d = Math.hypot(all[i].x - all[j].x, all[i].y - all[j].y);
        assert.ok(d >= 28, `${all[i].id} / ${all[j].id} overlap: d=${d.toFixed(1)}`);
      }
    }
  });

  it("staggers the unfurl clockwise, inner before outer, and goes instant in reduced motion", async () => {
    const {
      layoutRing, unfurlTiming, OPEN_INNER_DELAY, OPEN_OUTER_DELAY, CLOSE_MS,
    } = await load();
    const layout = layoutRing({
      mode: "full", size: 128, center: { x: 64, y: 55 },
      core: ["a", "b", "c", "d", "e", "f"],
      groups: [{ id: "sea", label: "海王", actions: ["x", "y"] }],
      reduced: true,
    });
    const plan = unfurlTiming(layout);
    assert.equal(plan.reduced, false);
    assert.equal(plan.items.length, layout.slots.length);
    const byId = new Map(plan.items.map((it) => [it.id, it]));
    const progress = (slot) => ((Number(slot.angle) - 210) % 360 + 360) % 360;
    const inner = layout.slots.filter((s) => s.ring === "inner").sort((a, b) => progress(a) - progress(b));
    const delays = inner.map((s) => byId.get(s.id).delay);
    for (let i = 1; i < delays.length; i++) assert.ok(delays[i] > delays[i - 1], `inner delay not increasing: ${delays}`);
    assert.equal(delays[0], OPEN_INNER_DELAY);
    // 内环先亮，外环整体晚一拍；总数覆盖全部槽位。
    for (const slot of layout.slots.filter((s) => s.ring === "outer")) {
      assert.ok(byId.get(slot.id).delay >= OPEN_OUTER_DELAY);
    }
    // 入场要有编排（>300ms），但不能拖成 1s 的等待。
    assert.ok(plan.total > 300 && plan.total <= 700, `total=${plan.total}`);
    assert.ok(CLOSE_MS > 0 && CLOSE_MS <= 240, `CLOSE_MS=${CLOSE_MS}`);
    // 贴边 compact（全是内环）同样有错峰。
    const compact = layoutRing({
      mode: "compact", size: 128, center: { x: 64, y: 55 },
      core: ["a", "b", "c", "d", "e", "f"], reduced: true,
    });
    const compactPlan = unfurlTiming(compact);
    assert.equal(compactPlan.items.length, compact.slots.length);
    assert.ok(compactPlan.total > 200 && compactPlan.total < plan.total);
    // 减少动态：全部归零，交给 CSS 纯淡入。
    const reduced = unfurlTiming(layout, { reduced: true });
    assert.equal(reduced.reduced, true);
    assert.equal(reduced.total, 0);
    assert.ok(reduced.items.every((it) => it.delay === 0 && it.dur === 0));
  });

  it("starts the unfurl just inside each orbit, never from the pet's face", async () => {
    const { layoutRing, unfurlOffset, UNFURL_TRAVEL_MAX } = await load();
    const layout = layoutRing({
      mode: "full", size: 128, center: { x: 64, y: 55 },
      core: ["a", "b", "c", "d", "e", "f"],
      groups: [{ id: "sea", label: "海王", actions: ["x", "y"] }], reduced: true,
    });
    for (const slot of layout.slots) {
      const off = unfurlOffset(slot, layout);
      const r0 = Math.hypot(slot.x + off.x - layout.center.x, slot.y + off.y - layout.center.y);
      const r1 = Math.hypot(slot.x - layout.center.x, slot.y - layout.center.y);
      assert.ok(r0 < r1, `${slot.id} should start inward`);
      assert.ok(r1 - r0 <= UNFURL_TRAVEL_MAX + 0.01, `${slot.id} travel too long: ${r1 - r0}`);
      // 内环起点必须在头部轮廓之外（128 窗的头部半径约 30），不能从脸上飞出来。
      if (slot.ring === "inner") assert.ok(r0 > 36, `${slot.id} starts on the face: r0=${r0}`);
      // 偏移方向必须沿半径（与槽位径向同轴），否则看起来是横向乱飞。
      const radial = { x: (slot.x - layout.center.x) / r1, y: (slot.y - layout.center.y) / r1 };
      const dir = Math.abs((off.x * radial.x + off.y * radial.y) / (Math.hypot(off.x, off.y) || 1) + 1);
      assert.ok(dir < 0.001, `${slot.id} offset not radial: ${dir}`);
    }
  });

  it("lifts the star core above the head in full mode and skips it in compact", async () => {
    const { ringCorePoint, CORE_LIFT_RATIO, layoutRing } = await load();
    const full = layoutRing({
      mode: "full", size: 128, center: { x: 64, y: 55 },
      core: ["a", "b", "c", "d", "e", "f"], reduced: true,
    });
    const point = ringCorePoint(full.mode, full.center, full.S);
    assert.equal(point.x, full.center.x);
    assert.equal(point.y, full.center.y - CORE_LIFT_RATIO * full.S);
    // 星核必须在头顶上方，不能压在环心（宠物鼻尖/脸上）。
    assert.ok(point.y < full.center.y - 20, `core not lifted: ${point.y} vs ${full.center.y}`);
    assert.equal(ringCorePoint("compact", { x: 64, y: 55 }, 128), null);
    assert.equal(ringCorePoint("full", null, 128), null);
  });

  it("retracts outer ring first and inner ring last (reverse of the open tide)", async () => {
    const {
      layoutRing, retractTiming, retractDrift, RETRACT_INNER_DELAY, RETRACT_DRIFT_PX,
    } = await load();
    const layout = layoutRing({
      mode: "full", size: 128, center: { x: 64, y: 55 },
      core: ["a", "b", "c", "d", "e", "f"],
      groups: [{ id: "sea", label: "海王", actions: ["x", "y"] }], reduced: true,
    });
    const plan = retractTiming(layout);
    assert.equal(plan.reduced, false);
    assert.equal(plan.items.length, layout.slots.length);
    const byId = new Map(plan.items.map((it) => [it.id, it]));
    const outer = layout.slots.filter((s) => s.ring === "outer").map((s) => byId.get(s.id).delay);
    const inner = layout.slots.filter((s) => s.ring === "inner").map((s) => byId.get(s.id).delay);
    // 外环整圈先收完，内环才开始收（入场内先外后的反向）。
    assert.ok(Math.max(...outer) < Math.min(...inner), `outer=${outer} inner=${inner}`);
    assert.ok(Math.min(...inner) >= RETRACT_INNER_DELAY);
    // 外环按顺时针次序的逆序回收：最后展开的先收。
    const progress = (slot) => ((Number(slot.angle) - 210) % 360 + 360) % 360;
    const outerOrder = [...layout.slots.filter((s) => s.ring === "outer")]
      .sort((a, b) => progress(b) - progress(a));
    const delays = outerOrder.map((s) => byId.get(s.id).delay);
    for (let i = 1; i < delays.length; i++) assert.ok(delays[i] > delays[i - 1], `delays=${delays}`);
    // 收环总时长压短，但比原来 190ms 的瞬收更有过程。
    assert.ok(plan.total >= 250 && plan.total <= 420, `total=${plan.total}`);
    // 向外飘：方向必须背离环心（不能在宠物脸上收），距离固定。
    for (const slot of layout.slots) {
      const drift = retractDrift(slot, layout);
      const radial = { x: slot.x - layout.center.x, y: slot.y - layout.center.y };
      const dot = drift.x * radial.x + drift.y * radial.y;
      assert.ok(dot > 0, `${slot.id} drift should point outward`);
      assert.ok(Math.abs(Math.hypot(drift.x, drift.y) - RETRACT_DRIFT_PX) < 0.01, `${slot.id} drift length`);
    }
    // 减少动态：90ms 纯淡出。
    assert.equal(retractTiming(layout, { reduced: true }).total, 90);
    assert.equal(retractTiming(null).total, 0);
  });

  it("builds a 300° star/dust band, never ticks or a sealed full circle", async () => {
    const { orbitStarBand, orbitArcPath, orbitBandMarkup, inOrbitGap, polar } = await load();
    const stars = orbitStarBand(64, 55, 92);
    assert.ok(stars.length >= 24 && stars.length <= 60);
    for (const s of stars) {
      const deg = ((Math.atan2(s.x - 64, 55 - s.y) * 180 / Math.PI) + 360) % 360;
      assert.equal(inOrbitGap(deg), false, `mote at ${deg}`);
      const dist = Math.hypot(s.x - 64, s.y - 55);
      assert.ok(dist > 92 - 22 && dist < 92 + 22);
    }
    assert.deepEqual(orbitStarBand(64, 55, 92), stars);
    const path = orbitArcPath(64, 55, 92);
    assert.equal(/circle/i.test(path), false);
    assert.match(path, /^M/);
    assert.match(path, /A92 92 0 1 1 /);
    const start = polar(64, 55, 92, 210);
    const end = polar(64, 55, 92, 150);
    assert.ok(path.includes(`${start.x}`));
    assert.ok(path.includes(`${end.x}`));
    const markup = orbitBandMarkup(64, 55, 92);
    assert.equal(/<line\b/i.test(markup), false);
    assert.equal(/tick|crosshair/i.test(markup), false);
    assert.match(markup, /ring-dust-wash/);
    assert.match(markup, /ring-dust-stars/);
    assert.equal(/<circle[^>]*r="92"/.test(markup), false);
  });

  it("pins the bloom origin from the pet base and offset", async () => {
    const { ringPinOrigin, ringOpenPointerAction } = await load();
    assert.deepEqual(ringPinOrigin({ x: 200, y: 160 }, { x: 60, y: 69 }), { x: 140, y: 91 });
    assert.equal(ringOpenPointerAction("dragstart"), "keep");
    assert.equal(ringOpenPointerAction("toss"), "close");
    assert.equal(ringOpenPointerAction("longpress"), "ignore");
    assert.equal(ringOpenPointerAction("bodyclick"), "close");
  });
});
