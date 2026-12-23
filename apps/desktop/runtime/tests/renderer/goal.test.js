"use strict";
// goal.js 的几何与选择规则：这里证「落点和理由对得上」，时序/观感归 --gate-intent。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const g = require("../../dist/vendor/renderer/pet-roam.js");

const work = { x: 0, y: 0, width: 1440, height: 860 };
const size = { width: 128, height: 128 };
const base = { work, size, pos: { x: 600, y: 300 }, roam: { stepMin: 150, stepMax: 460, slopeMax: 0.55 } };
const center = (pos = base.pos) => ({ x: pos.x + size.width / 2, y: pos.y + size.height / 2 });

describe("goal.approachTarget", () => {
  const cursor = { x: 1100, y: 364 };
  const target = g.approachTarget({ ...base, cursor, cursorDist: 436 });

  it("stops short of the cursor instead of standing on it", () => {
    const me = center();
    const d = Math.hypot(cursor.x - me.x, cursor.y - me.y);
    const dTarget = Math.hypot(cursor.x - (target.x + size.width / 2), cursor.y - (target.y + size.height / 2));
    assert.ok(dTarget > 20, `target 离光标太近：${dTarget}`);
    assert.ok(dTarget < d, `target 没有靠近：${dTarget}/${d}`);
  });

  it("aims along the cursor direction, not sideways", () => {
    const me = center();
    const ux = (cursor.x - me.x) / Math.hypot(cursor.x - me.x, cursor.y - me.y);
    const tx = (target.x + size.width / 2) - me.x;
    assert.ok(tx > 0 && Math.abs(tx) > 100, `横向没有朝光标走：${tx}`);
    assert.ok(ux > 0);
  });

  it("clamps into the work area even when the cursor is near the edge", () => {
    const edge = g.approachTarget({ ...base, cursor: { x: 1439, y: 400 }, cursorDist: 800 });
    assert.ok(edge.x <= work.width - size.width, `越界：${edge.x}`);
    assert.ok(edge.x + size.width <= work.width);
  });
});

describe("goal.patrolTarget", () => {
  it("hugs the far side of the desk edge", () => {
    const left = g.patrolTarget({ ...base, pos: { x: 100, y: 300 } });     // 靠左 → 去右边
    assert.ok(left.x > work.width - size.width - 20, `靠左时没去右沿：${left.x}`);
    const right = g.patrolTarget({ ...base, pos: { x: 1200, y: 300 } });   // 靠右 → 去左边
    assert.ok(right.x < 20, `靠右时没去左沿：${right.x}`);
  });
});

describe("goal.nestTarget", () => {
  it("moves away from the cursor when there is one", () => {
    const cursor = { x: 700, y: 364 };
    const t = g.nestTarget({ ...base, cursor, rand: () => 0.5 });
    const me = center();
    const before = Math.hypot(cursor.x - me.x, cursor.y - me.y);
    const after = Math.hypot(cursor.x - (t.x + size.width / 2), cursor.y - (t.y + size.height / 2));
    assert.ok(after > before, `没有离光标更远：${after}/${before}`);
  });
});

describe("goal.goalWeights", () => {
  it("collapses a kind that just repeated", () => {
    const fresh = g.goalWeights({ recent: [] });
    const twice = g.goalWeights({ recent: ["nest", "nest", "nest"] });
    assert.ok(twice.nest < fresh.nest * 0.3, `重复降权不够：${twice.nest}/${fresh.nest}`);
    assert.ok(twice.patrol > 0 && twice.wander > 0);
  });

  it("biases to nest when withdrawn / bored", () => {
    const calm = g.goalWeights({ recent: [], boredom: 0, withdrawn: false });
    const low = g.goalWeights({ recent: [], boredom: 0.7, withdrawn: true });
    assert.ok(low.nest > calm.nest);
  });
});

describe("goal.pickRoamGoal", () => {
  it("wants to come over when it miss you and the cursor is far", () => {
    const cursor = { x: 1200, y: 364 };
    const goal = g.pickRoamGoal({ ...base, cursor, cursorDist: 536, wantApproach: true, rand: () => 0.99 });
    assert.equal(goal.kind, "approach");
    assert.equal(goal.reason, "cursor");
  });

  it("does not approach when there is no fresh cursor", () => {
    const goal = g.pickRoamGoal({ ...base, cursor: null, cursorDist: Infinity, wantApproach: true, rand: () => 0.99 });
    assert.notEqual(goal.kind, "approach");
  });

  it("forceKind wins for gate/debug, except approach without a cursor", () => {
    const forced = g.pickRoamGoal({ ...base, cursor: null, wantApproach: false, forceKind: "nest", rand: () => 0.99 });
    assert.equal(forced.kind, "nest");
    const noCursor = g.pickRoamGoal({ ...base, cursor: null, wantApproach: false, forceKind: "approach", rand: () => 0.99 });
    assert.notEqual(noCursor.kind, "approach");
  });

  it("every goal carries a reason and a point inside the desk", () => {
    for (const kind of g.GOAL_KINDS) {
      const goal = g.pickRoamGoal({ ...base, cursor: { x: 900, y: 364 }, cursorDist: 260, wantApproach: false, forceKind: kind, rand: () => 0.3 });
      assert.equal(typeof goal.reason, "string");
      assert.ok(goal.reason.length > 0, `${kind} 缺 reason`);
      assert.ok(goal.target.x >= 0 && goal.target.x <= work.width - size.width, `${goal.kind} x=${goal.target.x}`);
      assert.ok(goal.target.y >= 0 && goal.target.y <= work.height - size.height, `${goal.kind} y=${goal.target.y}`);
    }
  });
});
