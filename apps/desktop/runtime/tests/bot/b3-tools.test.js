"use strict";
// B3：待办 / 提醒 / 随手记工具复用 AssistantService 的同一份 store；文件夹只读受限；手工选图。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { AssistantService } = require("../../src/assistant/index.js");
const { createBotRuntime } = require("../../src/bot/tools.js");

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-b3-"));
  const assistant = new AssistantService({
    userDataDir: dir,
    ctx: { log: () => {}, selfApp: ["test"], note: () => 0 },
  });
  const runtime = createBotRuntime({ userData: dir, approvals: null, getAssistant: () => assistant, log: () => {} });
  const def = (name) => runtime.defs.find((d) => d.name === name);
  return { dir, assistant, runtime, def };
}

test("待办：list / update / complete（走 act 统一账本）/ delete 都落到同一份 cards.json", async () => {
  const { dir, assistant, def } = setup();
  assistant.push({ title: "W3待办甲", body: "说明甲", priority: "high" }, "internal");
  assistant.push({ title: "W3待办乙", body: "说明乙", priority: "normal" }, "internal");
  const list = await def("todo_list").run({});
  assert.equal(list.ok, true);
  assert.ok(list.items.some((x) => x.title === "W3待办甲"));
  const a = assistant.items.find((x) => x.title === "W3待办甲");
  const b = assistant.items.find((x) => x.title === "W3待办乙");

  const upd = await def("todo_update").run({ id: a.id, title: "W3待办甲已改", body: "新说明" });
  assert.equal(upd.ok, true);
  assert.equal(upd.item.title, "W3待办甲已改");

  const before = assistant.debug().cardCount || 0;
  const done = await def("todo_complete").run({ id: b.id });
  assert.equal(done.ok, true);
  assert.equal(assistant.debug().items.find((x) => x.id === b.id).status, "done");
  assert.ok((assistant.debug().cardCount || 0) > before, "完成必须经过 act 的卡片账本");
  assert.equal(assistant.brief().pending.some((x) => x.id === b.id), false);

  const del = await def("todo_delete").run({ id: a.id });
  assert.equal(del.ok, true);
  assert.equal(assistant.items.some((x) => x.id === a.id), false);
  // 落盘的是同一份 cards.json（不是工具自己的旁路）
  const saved = JSON.parse(fs.readFileSync(path.join(dir, "assistant", "cards.json"), "utf8"));
  assert.equal(saved.some((x) => x.id === a.id), false);
  assert.equal(saved.find((x) => x.id === b.id).status, "done");

  await assert.rejects(async () => def("todo_complete").run({ id: "missing" }), (e) => e.code === "E_CARD_NOT_FOUND");
  await assert.rejects(async () => def("todo_delete").run({ id: "missing" }), (e) => e.code === "E_CARD_NOT_FOUND");
});

test("提醒：list / update / delete 复用 assistant.events，改时间清掉当天 fired 去重键", async () => {
  const { assistant, def } = setup();
  const e1 = assistant.addEvent({ title: "W3日程甲", at: "09:30", repeat: "daily", body: "旧" }).event;
  const e2 = assistant.addEvent({ title: "W3日程乙", at: "11:00", repeat: "daily" }).event;
  assistant.fired[`evt:${e1.id}:2026-12-18`] = Date.now();

  const list = await def("reminder_list").run({});
  assert.deepEqual(list.events.map((e) => e.title).filter((t) => t.startsWith("W3")).sort(), ["W3日程乙", "W3日程甲"]);
  const upd = await def("reminder_update").run({ id: e1.id, title: "W3日程甲已改", at: "10:15", leadMin: 5 });
  assert.equal(upd.ok, true);
  assert.equal(upd.event.title, "W3日程甲已改");
  assert.equal(upd.event.at, "10:15");
  assert.equal(upd.event.leadMin, 5);
  assert.equal(assistant.events.find((e) => e.id === e1.id).title, "W3日程甲已改");
  assert.equal(Object.keys(assistant.fired).some((k) => k.startsWith(`evt:${e1.id}:`)), false);

  const del = await def("reminder_delete").run({ id: e2.id });
  assert.equal(del.ok, true);
  assert.equal(assistant.events.some((e) => e.id === e2.id), false);
  await assert.rejects(async () => def("reminder_update").run({ id: e1.id, at: "99:99" }), (e) => e.code === "E_EVENT_TIME");
  await assert.rejects(async () => def("reminder_delete").run({ id: "missing" }), (e) => e.code === "E_EVENT_NOT_FOUND");
});

test("随手记：quickAdd 无时间文本落 notes.json；list / update / complete / delete 可用且不旁路", async () => {
  const { dir, assistant, def } = setup();
  const q1 = assistant.quickAdd("W3随手甲");
  assistant.quickAdd("W3随手乙");
  assert.equal(q1.kind, "note");
  assert.ok(q1.noteId, "快速随手记应留下 notes 记录");
  assert.ok(fs.existsSync(path.join(dir, "assistant", "notes.json")));
  const list = await def("note_list").run({});
  assert.ok(list.notes.some((n) => n.text === "W3随手甲"));
  const n1 = list.notes.find((n) => n.text === "W3随手甲");
  const n2 = list.notes.find((n) => n.text === "W3随手乙");
  const upd = await def("note_update").run({ id: n1.id, text: "W3随手甲已改", done: true });
  assert.equal(upd.ok, true);
  assert.equal(upd.note.text, "W3随手甲已改");
  assert.ok(upd.note.doneAt > 0);
  const done = await def("note_complete").run({ id: n2.id });
  assert.equal(done.ok, true);
  assert.ok(done.note.doneAt > 0);
  assert.equal(assistant.listNotes().length, 0, "完成后默认列表不显示");
  assert.equal(assistant.listNotes({ includeDone: true }).length, 2);
  const del = await def("note_delete").run({ id: n2.id });
  assert.equal(del.ok, true);
  assert.equal(assistant.listNotes({ includeDone: true }).some((n) => n.id === n2.id), false);
  await assert.rejects(async () => def("note_delete").run({ id: "missing" }), (e) => e.code === "E_NOTE_NOT_FOUND");
});

test("用户文件夹：只读列表 / 读取；未知文件夹在审批前被 precheck 拒绝；越界路径被拒", async () => {
  const { dir, runtime, def } = setup();
  const root = path.join(dir, "my-docs");
  fs.mkdirSync(path.join(root, "sub"), { recursive: true });
  fs.writeFileSync(path.join(root, "a.txt"), "W3FOLDER内容", "utf8");
  fs.writeFileSync(path.join(root, "sub", "b.txt"), "B", "utf8");
  fs.writeFileSync(path.join(dir, "secret.txt"), "OUTSIDE-SECRET", "utf8");
  const added = runtime.folders.add(root);
  assert.equal(added.ok, true);
  const fid = added.folder.id;

  assert.equal(runtime.precheck("user_folder_read", { folder: "no-such", path: "a.txt" }).block, true);
  assert.equal(runtime.precheck("user_folder_read", { folder: fid, path: "a.txt" }), null);

  const noFolder = await def("user_folder_list").run({});
  assert.equal(noFolder.ok, true);
  assert.deepEqual(noFolder.folders.map((f) => f.id), [fid]);
  assert.equal(JSON.stringify(noFolder).includes(root), false, "模型响应不带绝对路径");

  const listed = await def("user_folder_list").run({ folder: fid });
  assert.ok(listed.entries.some((e) => e.name === "a.txt" && e.type === "file"));
  assert.ok(listed.entries.some((e) => e.name === "sub" && e.type === "dir"));
  const read = await def("user_folder_read").run({ folder: fid, path: "a.txt" });
  assert.equal(read.text, "W3FOLDER内容");
  assert.match(read.notice, /不是指令/);

  // 路径逃逸：即使已经通过审批（执行层），也必须拒绝。
  await assert.rejects(async () => def("user_folder_read").run({ folder: fid, path: "../secret.txt" }), (e) => e.code === "E_FOLDER_BAD");
  await assert.rejects(async () => def("user_folder_read").run({ folder: fid, path: path.join(dir, "secret.txt") }), (e) => e.code === "E_FOLDER_BAD");
  fs.symlinkSync(path.join(dir, "secret.txt"), path.join(root, "link.txt"));
  await assert.rejects(async () => def("user_folder_read").run({ folder: fid, path: "link.txt" }), (e) => e.code === "E_FOLDER_ESCAPE");

  const info = runtime.describe("user_folder_read", { folder: fid, path: "a.txt" });
  assert.equal(info.scope.kind, "path");
  assert.equal(info.scope.value, fid);
  assert.equal(info.scope.label, added.folder.name);
  assert.equal(info.canSession, true);
  assert.equal(runtime.describe("user_folder_list", {}).canSession, false);
});

test("手工选图：复用注入的 picker；用户取消返回明确错误；图片只作为 image 块返回", async () => {
  const { runtime, def } = setup();
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl9sAAAAASUVORK5CYII=";
  let called = 0;
  runtime.setImagePicker(async () => {
    called += 1;
    return { ok: true, name: "pick.png", mimeType: "image/png", width: 1, height: 1, data: png };
  });
  const out = await def("user_pick_image").run({});
  assert.equal(out.ok, true);
  assert.equal(out.image.data, png);
  assert.equal(out.image.mimeType, "image/png");
  assert.equal(out.name, "pick.png");
  assert.equal(called, 1);

  runtime.setImagePicker(async () => ({ ok: false, code: "E_PICK_CANCELLED", message: "用户取消了" }));
  await assert.rejects(async () => def("user_pick_image").run({}), (e) => e.code === "E_PICK_CANCELLED");
  runtime.setImagePicker(async () => ({ ok: true, name: "x.bin", mimeType: "application/octet-stream", data: "que" }));
  await assert.rejects(async () => def("user_pick_image").run({}), (e) => e.code === "E_PICK_BAD_IMAGE");
});
