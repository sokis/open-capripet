"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

describe("resolveRingCatalog", () => {
  it("uses config.ring when present and falls back to click for old packs", async () => {
    const { resolveRingCatalog } = await import("../../src/renderer/capabilities/ring-layout.js");
    const fromRing = resolveRingCatalog({
      ring: { core: ["cheer", "nod"], groups: [{ id: "sea", label: "海王", actions: ["surf"] }] },
      actions: [{ id: "land", tags: ["click"] }],
    });
    assert.deepEqual(fromRing.core, ["cheer", "nod"]);
    assert.equal(fromRing.groups[0].id, "sea");
    const old = resolveRingCatalog({
      actions: [
        { id: "cheer", tags: ["click"] },
        { id: "nod", tags: ["click"] },
        { id: "drag", tags: ["interaction"] },
      ],
    });
    assert.deepEqual(old.core, ["cheer", "nod"]);
    assert.deepEqual(old.groups, []);
    assert.deepEqual(resolveRingCatalog({}).core, []);
  });
});
