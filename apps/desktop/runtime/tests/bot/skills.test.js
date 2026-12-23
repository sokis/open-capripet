"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createSkillManager, normalizeTools } = require("../../src/bot/skills.js");

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), "bot-skills-")); }

describe("技能模板：本机纯数据", () => {
  it("保存说明与允许工具集，重启后仍在；工具名去重并丢弃非法项", () => {
    const dir = tmp();
    const m = createSkillManager({ userData: dir, log: () => {} });
    assert.deepEqual(normalizeTools(["workspace_read", "workspace_read", "BAD NAME", "open_url"]), ["workspace_read", "open_url"]);
    const a = m.add({ name: "整理收件箱", instructions: "读小桌子里的收件箱并总结", tools: ["workspace_read", "workspace_list"] });
    assert.equal(a.ok, true);
    assert.deepEqual(a.skill.tools, ["workspace_read", "workspace_list"]);
    assert.equal(m.add({ name: "整理收件箱", instructions: "重复", tools: [] }).error, "E_DUPLICATE");
    assert.equal(m.add({ name: "", instructions: "x" }).ok, false);
    const again = createSkillManager({ userData: dir, log: () => {} });
    assert.equal(again.list().length, 1);
    assert.equal(again.list()[0].instructions, "读小桌子里的收件箱并总结");
    assert.deepEqual(again.list()[0].tools, ["workspace_read", "workspace_list"]);
  });

  it("use 交给执行器并更新 lastJobId；删除后不可用", () => {
    const dir = tmp();
    let got = null;
    const m = createSkillManager({ userData: dir, log: () => {}, run: (s) => { got = s; return { ok: true, job: { id: "j1" } }; } });
    const s = m.add({ name: "只读", instructions: "看看", tools: ["workspace_list"] }).skill;
    const u = m.use(s.id);
    assert.equal(u.ok, true);
    assert.equal(got.name, "只读");
    assert.equal(m.get(s.id).lastJobId, "j1");
    assert.ok(m.get(s.id).lastRunAt > 0);
    assert.equal(m.remove(s.id).ok, true);
    assert.equal(m.use(s.id).error, "E_NOT_FOUND");
    const r = createSkillManager({ userData: dir, log: () => {} });
    assert.equal(r.list().length, 0, "删除要落盘");
  });
});
