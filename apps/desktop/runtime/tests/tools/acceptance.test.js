"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { ACCEPTANCE_ITEMS, uniqueGates, summarize } = require("../../../../../tools/dev/acceptance.js");

describe("acceptance 固定验收清单", () => {
  it("门禁列表去重且覆盖三条闭环的关键门禁", () => {
    const gates = uniqueGates();
    assert.equal(new Set(gates).size, gates.length);
    for (const expected of ["interactions", "assistant", "chat", "drives", "scene", "telemetry"]) {
      assert.equal(gates.includes(expected), true, expected);
    }
  });

  it("全部门禁 PASS 时自动项通过，人工项单列", () => {
    const gates = uniqueGates().map((gate) => ({ gate, pass: true, ms: 1 }));
    const summary = summarize(ACCEPTANCE_ITEMS, gates);
    assert.equal(summary.failed, 0);
    assert.equal(summary.passed, summary.auto);
    assert.equal(summary.manual, ACCEPTANCE_ITEMS.filter((item) => item.manual).length);
    assert.equal(summary.rows.filter((row) => row.status === "manual").length, summary.manual);
  });

  it("门禁失败或缺结果时对应自动项判失败", () => {
    const gates = uniqueGates()
      .filter((gate) => gate !== "chat")
      .map((gate) => ({ gate, pass: gate !== "assistant", ms: 1 }));
    const summary = summarize(ACCEPTANCE_ITEMS, gates);
    assert.ok(summary.failed > 0);
    const c1 = summary.rows.find((row) => row.id === "C1");
    assert.equal(c1.status, "fail");
    assert.ok(c1.gates.some((gate) => gate.gate === "missing"));
    const b1 = summary.rows.find((row) => row.id === "B1");
    assert.equal(b1.status, "fail");
  });
});
