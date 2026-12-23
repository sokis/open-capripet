"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

async function load() {
  return import("../../src/renderer/capabilities/ring-icons.js");
}

describe("ring-icons pose marks", () => {
  it("normalizes every mark into the same optical box (no oversized/tiny icons)", async () => {
    const { ACTION_MARKS, HOST_GLYPHS, MARK_BOUNDS, RING_MARK_BOX, actionMark, hostGlyph } = await load();
    const all = { ...ACTION_MARKS, ...HOST_GLYPHS };
    for (const [id, mark] of Object.entries(all)) {
      assert.ok(Array.isArray(MARK_BOUNDS[id]) && MARK_BOUNDS[id].length === 4, `${id} has bounds`);
      assert.match(mark, /transform="translate\([-\d.]+ [-\d.]+\) scale\([\d.]+\)"/, id);
      const [, , w, h] = MARK_BOUNDS[id];
      const s = Math.min(RING_MARK_BOX / w, RING_MARK_BOX / h);
      assert.ok(w * s <= RING_MARK_BOX + 1e-6 && h * s <= RING_MARK_BOX + 1e-6, `${id} fits box`);
      assert.ok(Math.abs(Math.max(w, h) * s - RING_MARK_BOX) < 1e-6, `${id} fills one axis`);
    }
    assert.match(actionMark("unknown-pose"), /transform=/);
    assert.match(actionMark("group:sea"), /transform=/);
    assert.match(hostGlyph("host:more"), /transform=/);
  });

  it("maps core actions by id, not by Chinese initials", async () => {
    const { ACTION_MARKS, actionMark, slotMark } = await load();
    const ids = ["rise", "crouch", "cheer", "greet", "nod", "look-away"];
    for (const id of ids) {
      assert.ok(ACTION_MARKS[id], id);
      const mark = actionMark(id);
      assert.equal(mark, ACTION_MARKS[id]);
      assert.equal(/[\u4e00-\u9fff]/.test(mark), false, id);
      assert.doesNotMatch(mark, />[起应蹲打欢东招]/);
    }
    // 即使 label 是汉字，记号仍按 id，不会变成首字。
    const byLabelWouldBe = Array.from("欢呼")[0];
    assert.notEqual(actionMark("cheer"), byLabelWouldBe);
    assert.ok(slotMark({ id: "cheer", kind: "core", label: "欢呼" }).includes("<path") || slotMark({ id: "cheer", kind: "core" }).includes("<g"));
    assert.equal(slotMark({ id: "cheer", kind: "core", label: "欢呼" }), ACTION_MARKS.cheer);
  });

  it("keeps host marks in the same ink-line language; rest is a moon, not a leaf", async () => {
    const { hostGlyph, slotMark, HOST_GLYPHS } = await load();
    for (const id of ["host:chat", "host:notes", "host:rest", "host:more"]) {
      const g = hostGlyph(id);
      assert.ok(g && g.length > 10, id);
      assert.equal(/[\u4e00-\u9fff]/.test(g), false, id);
    }
    const moon = HOST_GLYPHS["host:rest"];
    assert.ok(/A\s*8\.2/.test(moon) || /A8\.2/.test(moon), "crescent arc radii");
    assert.equal(slotMark({ id: "host:rest", kind: "host" }), moon);
    assert.ok(!/leaf|M10 20\.5c4\.4/.test(moon));
  });

  it("does not fall back to a letter for unknown ids", async () => {
    const { actionMark } = await load();
    const unknown = actionMark("unknown-pose");
    assert.equal(/[\u4e00-\u9fff]/.test(unknown), false);
    assert.ok(unknown.includes("<path"));
    assert.notEqual(unknown.length, 1);
    assert.notEqual(actionMark("group:sea"), actionMark("cheer"));
  });

  it("gives every DLC action its own ink mark instead of one generic star", async () => {
    const { ACTION_MARKS, actionMark } = await load();
    const dlc = [
      "poseidon", "surf", "rapids", "bubble", "fish", "summonfish", "beach", "bikini",
      "heart", "spin", "friends", "portal", "weather", "arsenal",
    ];
    const marks = new Set();
    for (const id of dlc) {
      assert.ok(ACTION_MARKS[id], id);
      const mark = actionMark(id);
      assert.equal(/[\u4e00-\u9fff]/.test(mark), false, id);
      assert.ok(mark.includes("<path") || mark.includes("<circle") || mark.includes("<ellipse"), id);
      marks.add(mark);
    }
    assert.equal(marks.size, dlc.length, "\u8d44\u6599\u7247\u8bb0\u53f7\u4e0d\u80fd\u4e92\u76f8\u590d\u7528");
  });
});
