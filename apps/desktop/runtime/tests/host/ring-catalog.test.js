"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  buildRingCatalog,
  RING_CORE_LIMIT,
  RING_GROUP_ACTION_LIMIT,
  RING_GROUP_LIMIT,
  shortExtensionLabel,
} = require("../../src/host/ring-catalog.js");

const act = (id, tags = ["click"], extra = {}) => ({
  id,
  label: id,
  states: [id],
  tags,
  ...extra,
});

const baseSix = [
  act("cheer", ["click", "ring"]),
  act("look-away", ["click", "ring"]),
  act("rise", ["click", "ring"]),
  act("nod", ["click", "ring"]),
  act("crouch", ["click", "ring"]),
  act("greet", ["click", "ring"]),
  act("land", ["click"]),
];

describe("host ring catalog", () => {
  it("takes ring tags from the base pack only, in catalog order, up to 6", () => {
    const catalog = buildRingCatalog({ baseActions: baseSix });
    assert.deepEqual(catalog.core, ["cheer", "look-away", "rise", "nod", "crouch", "greet"]);
    assert.equal(catalog.core.length, RING_CORE_LIMIT);
    assert.deepEqual(catalog.groups, []);
  });

  it("pads core with base-pack click actions when ring tags are short", () => {
    const catalog = buildRingCatalog({
      baseActions: [act("cheer", ["click", "ring"]), act("land", ["click"]), act("nod", ["click"])],
    });
    assert.deepEqual(catalog.core, ["cheer", "land", "nod"]);
  });

  it("never puts extension actions into core, even if they carry a ring tag", () => {
    const ext = {
      id: "poseidon-dlc",
      name: "海王 · 海底资料片",
      actions: [act("poseidon", ["click", "ring"]), act("surf", ["click", "ring"])],
    };
    const withExt = buildRingCatalog({ baseActions: baseSix, extensions: [ext] });
    const without = buildRingCatalog({ baseActions: baseSix, extensions: [] });
    assert.deepEqual(withExt.core, without.core);
    assert.ok(!withExt.core.includes("poseidon"));
    assert.deepEqual(withExt.groups, [
      { id: "poseidon-dlc", label: "海王", actions: ["poseidon", "surf"] },
    ]);
  });

  it("does not change core members or order when any extension is enabled or disabled", () => {
    const shortBase = [act("cheer", ["ring"]), act("nod", ["click"])];
    const extA = { id: "a", name: "日常", actions: [act("heart", ["ring", "click"]), act("spin", ["click"])] };
    const extB = { id: "b", name: "奇幻", actions: [act("portal", ["ring"])] };
    const none = buildRingCatalog({ baseActions: shortBase, extensions: [] });
    const one = buildRingCatalog({ baseActions: shortBase, extensions: [extA] });
    const two = buildRingCatalog({ baseActions: shortBase, extensions: [extA, extB] });
    const off = buildRingCatalog({ baseActions: shortBase, extensions: [extB] });
    assert.deepEqual(none.core, ["cheer", "nod"]);
    assert.deepEqual(one.core, none.core);
    assert.deepEqual(two.core, none.core);
    assert.deepEqual(off.core, none.core);
    assert.deepEqual(one.groups.map((g) => g.id), ["a"]);
    assert.deepEqual(two.groups.map((g) => g.id), ["a", "b"]);
    assert.deepEqual(off.groups.map((g) => g.id), ["b"]);
  });

  it("caps each group at 6 actions and groups at 3, filtering bad or duplicate ids", () => {
    const many = [0, 1, 2, 3, 4, 5, 6].map((n) => act(`act-${n}`));
    const catalog = buildRingCatalog({
      baseActions: [act("cheer", ["ring"])],
      extensions: [
        { id: "sea", name: "海底", actions: many },
        { id: "sea", name: "dup", actions: [act("ignored")] },
        { id: "bad", name: "x", actions: [{ id: "", label: "x", states: ["x"] }, act("ok"), act("ok")] },
        { id: "third", name: "第三", actions: [act("third-act")] },
        { id: "fourth", name: "第四", actions: [act("fourth-act")] },
        { id: "", name: "no-id", actions: [act("ghost")] },
      ],
    });
    assert.equal(catalog.groups.length, RING_GROUP_LIMIT);
    assert.equal(catalog.groups[0].actions.length, RING_GROUP_ACTION_LIMIT);
    assert.deepEqual(catalog.groups[0].actions, ["act-0", "act-1", "act-2", "act-3", "act-4", "act-5"]);
    assert.deepEqual(catalog.groups[1].actions, ["ok"]);
    assert.deepEqual(catalog.groups.map((g) => g.id), ["sea", "bad", "third"]);
  });

  it("returns empty core and groups for missing input without throwing", () => {
    assert.deepEqual(buildRingCatalog(), { core: [], groups: [] });
    assert.deepEqual(buildRingCatalog({ baseActions: null, extensions: null }), { core: [], groups: [] });
    assert.equal(shortExtensionLabel("日常 · 陪伴互动资料片", "companion-dlc"), "日常");
    assert.equal(shortExtensionLabel(undefined, "x"), "x");
  });
});
