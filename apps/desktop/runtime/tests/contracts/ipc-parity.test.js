"use strict";
// IPC 契约对账：preload ↔ PetApi ↔ IPC 通道表 ↔ 主进程接线。
//
// 这里只证明「四份清单说的是同一件事」，不证明行为正确（行为归各自门禁）。
// 价值：新增通道/方法时必须同时改契约，否则红灯；反过来，契约里写了却没接线也会红灯。
// 不要靠改断言放行——要么补契约，要么删掉真的不再用的那条（并在提交信息里说明）。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "../../../../..");
const IPC_TS = path.join(ROOT, "packages/contracts/src/ipc.ts");
const PRELOAD = path.join(ROOT, "apps/desktop/runtime/src/preload.js");
const RUNTIME_SRC = path.join(ROOT, "apps/desktop/runtime/src");

/** 去掉注释再解析：注释里出现「通道名」不算接线证据。 */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((line) => line.replace(/\/\/.*$/, ""))
    .join("\n");
}

function readStripped(file) {
  return stripComments(fs.readFileSync(file, "utf8"));
}

function sliceBetween(src, startNeedle, endNeedle) {
  const start = src.indexOf(startNeedle);
  assert.ok(start >= 0, `找不到「${startNeedle}」`);
  const end = src.indexOf(endNeedle, start);
  assert.ok(end > start, `找不到「${endNeedle}」`);
  return src.slice(start + startNeedle.length, end);
}

function ipcTable(ipcSrc) {
  const block = sliceBetween(ipcSrc, "export const IPC = {", "\n} as const;");
  const table = {};
  for (const section of ["send", "invoke", "on"]) {
    const m = block.match(new RegExp(section + ":\\s*\\[([\\s\\S]*?)\\]"));
    assert.ok(m, `IPC.${section} 段不存在`);
    table[section] = [...m[1].matchAll(/['"]([^'"]+)['"]/g)].map((x) => x[1]);
  }
  return table;
}

function petApiMethods(ipcSrc) {
  const body = sliceBetween(ipcSrc, "export interface PetApi {", "\n}");
  return [...body.matchAll(/^\s{2}([A-Za-z_$][\w$]*)\??:\s*\(/gm)].map((m) => m[1]);
}

/** preload 顶层键：带 PetApi 上下文类型的对象里恰好缩进两格的键。 */
function preloadApiKeys(preloadSrc) {
  const body = sliceBetween(preloadSrc, "const petApi = {", "\n};");
  return [...body.matchAll(/^\s{2}([A-Za-z_$][\w$]*)\s*:/gm)].map((m) => m[1]);
}

function preloadChannels(preloadSrc) {
  const out = { invoke: new Set(), send: new Set(), on: new Set() };
  for (const m of preloadSrc.matchAll(/ipcRenderer\.invoke\(\s*['"]([^'"]+)['"]/g)) out.invoke.add(m[1]);
  for (const m of preloadSrc.matchAll(/ipcRenderer\.(?:send|sendSync)\(\s*['"]([^'"]+)['"]/g)) out.send.add(m[1]);
  for (const m of preloadSrc.matchAll(/ipcRenderer\.on\(\s*['"]([^'"]+)['"]/g)) out.on.add(m[1]);
  return out;
}

function walkJs(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "vendor") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkJs(full, out);
    else if (entry.name.endsWith(".js") && entry.name !== "preload.js") out.push(full);
  }
  return out;
}

function mainProcessSource() {
  return walkJs(RUNTIME_SRC).map(readStripped).join("\n");
}

const ipcSrc = readStripped(IPC_TS);
const preloadSrc = stripComments(fs.readFileSync(PRELOAD, "utf8"));
const table = ipcTable(ipcSrc);
const methods = petApiMethods(ipcSrc);
const apiKeys = preloadApiKeys(preloadSrc);
const used = preloadChannels(preloadSrc);
const mainSrc = mainProcessSource();

const sorted = (arr) => [...arr].sort();
const diff = (a, b) => sorted(a).filter((x) => !b.includes(x));

describe("IPC 契约对账", () => {
  it("PetApi 与 preload 暴露面一一对应", () => {
    assert.match(preloadSrc, /contextBridge\.exposeInMainWorld\("petAPI", petApi\)/);
    assert.deepEqual(
      diff(apiKeys, methods),
      [],
      "preload 暴露了契约里没有的方法：请补进 packages/contracts/src/ipc.ts 的 PetApi"
    );
    assert.deepEqual(
      diff(methods, apiKeys),
      [],
      "契约声明了 preload 没有的方法：要么补 preload，要么从 PetApi 删掉"
    );
    // 同一个方法名出现两次会被 Object 覆盖，解析也会悄悄漏一个。
    assert.equal(new Set(apiKeys).size, apiKeys.length, "preload 有重复的方法名");
    assert.equal(new Set(methods).size, methods.length, "PetApi 有重复的方法名");
  });

  it("IPC 表与 preload 实际使用的通道一一对应", () => {
    const tableSet = new Set([...table.send, ...table.invoke, ...table.on]);
    const usedSet = new Set([...used.invoke, ...used.send, ...used.on]);
    assert.deepEqual(diff([...usedSet], [...tableSet]), [], "preload 使用了 IPC 表里没有的通道");
    assert.deepEqual(diff([...tableSet], [...usedSet]), [], "IPC 表里有 preload 从不使用的通道（死通道请删除）");
    // 同一 section 内重复列同一条通道没有意义，只会让「方向」失真。
    for (const section of ["send", "invoke", "on"]) {
      assert.equal(new Set(table[section]).size, table[section].length, `IPC.${section} 有重复通道`);
    }
  });

  it("通道方向与调用方式一致", () => {
    assert.deepEqual(diff([...used.invoke], table.invoke), [], "这些通道是 invoke，但没进 IPC.invoke");
    assert.deepEqual(diff([...used.send], table.send), [], "这些通道是 send/sendSync，但没进 IPC.send");
    assert.deepEqual(diff([...used.on], table.on), [], "这些通道是主进程推送，但没进 IPC.on");
  });

  it("IPC 表里每个通道在主进程都有接线", () => {
    const missingHandle = table.invoke.filter((ch) => !mainSrc.includes(`ipcMain.handle("${ch}"`));
    const missingOn = table.send.filter((ch) => !mainSrc.includes(`ipcMain.on("${ch}"`));
    // 主进程推送没有统一注册点：至少要求通道名字面量出现在主进程源码里（且已去注释）。
    const missingPush = table.on.filter((ch) => !mainSrc.includes(`"${ch}"`));
    assert.deepEqual(missingHandle, [], "invoke 通道没有 ipcMain.handle");
    assert.deepEqual(missingOn, [], "send 通道没有 ipcMain.on");
    assert.deepEqual(missingPush, [], "主进程推送通道在源码里找不到发送点");
  });
});
