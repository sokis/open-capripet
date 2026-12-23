"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  MAX_IDENTITY_CHARS,
  normalizeIdentityValue,
  readIdentity,
  applyIdentity,
} = require("../../src/pack-load/identity.js");

test("normalizeIdentityValue：空串表示清除覆盖", () => {
  assert.deepEqual(normalizeIdentityValue(""), { ok: true, value: "" });
  assert.deepEqual(normalizeIdentityValue("   \n\t "), { ok: true, value: "" });
});

test("normalizeIdentityValue：去首尾空白、压平控制字符", () => {
  assert.deepEqual(normalizeIdentityValue("  老\n板  "), { ok: true, value: "老 板" });
  assert.deepEqual(normalizeIdentityValue("老\r\n板"), { ok: true, value: "老 板" });
});

test("normalizeIdentityValue：拒绝花括号与超长", () => {
  assert.deepEqual(normalizeIdentityValue("{name}"), { ok: false, error: "bad-identity-char" });
  const tooLong = "羯".repeat(MAX_IDENTITY_CHARS + 1);
  assert.deepEqual(normalizeIdentityValue(tooLong), { ok: false, error: "identity-too-long" });
  const max = "羯".repeat(MAX_IDENTITY_CHARS);
  assert.deepEqual(normalizeIdentityValue(max), { ok: true, value: max });
});

test("normalizeIdentityValue：按码点而不是 UTF-16 单元计数", () => {
  const emoji = "🧑‍💻"; // ZWJ 序列，Array.from 会拆成多个码点
  const value = Array.from(emoji).slice(0, 3).join("");
  const r = normalizeIdentityValue(value);
  assert.equal(r.ok, true);
  assert.equal(r.value, value);
});

test("readIdentity：坏值静默回退为空", () => {
  assert.deepEqual(readIdentity({}), { petName: "", address: "" });
  assert.deepEqual(readIdentity({ identity: { petName: 42, address: {} } }), { petName: "", address: "" });
  assert.deepEqual(readIdentity({ identity: { petName: "小羯", address: "老板" } }), {
    petName: "小羯",
    address: "老板",
  });
});

test("applyIdentity：用户覆盖优先，清空后回到包默认", () => {
  const persona = { name: "方块", address: "主人" };
  const covered = applyIdentity({ petName: "方块", petAddress: "主人" }, { petName: "阿羯", address: "老板" }, persona);
  assert.equal(covered.petName, "阿羯");
  assert.equal(covered.petAddress, "老板");

  const cleared = applyIdentity({ petName: "阿羯", petAddress: "老板" }, { petName: "", address: "" }, persona);
  assert.equal(cleared.petName, "方块");
  assert.equal(cleared.petAddress, "主人");
});

test("applyIdentity：包没有 address 时留空，交给气泡回退「你」", () => {
  const config = applyIdentity({ petName: "小羯" }, {}, { name: "小羯" });
  assert.equal(config.petName, "小羯");
  assert.equal(config.petAddress, "");
});
