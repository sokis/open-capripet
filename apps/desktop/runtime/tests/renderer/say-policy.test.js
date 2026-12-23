"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const url = pathToFileURL(
  path.join(__dirname, "../../dist/vendor/renderer/pet-policy.js"),
).href;

describe("admitSpeak", () => {
  it("普通 interaction 在对话中被挡", async () => {
    const { admitSpeak, SAY_PRIORITY } = await import(url);
    for (const beat of ["open", "listening", "thinking"]) {
      const r = admitSpeak({
        chatBeat: beat, priority: "interaction", duringChat: false,
        now: 10, sayUntil: 0, sayPriority: 0,
      });
      assert.equal(r.ok, false);
      assert.equal(r.queue, false);
    }
    const taskListen = admitSpeak({
      chatBeat: "listening", priority: "task", duringChat: false,
      now: 10, sayUntil: 0, sayPriority: 0,
    });
    assert.equal(taskListen.ok, false);
    assert.equal(taskListen.queue, true);
  });

  it("chat 思考台词只在听/想出口，且不压过 reply", async () => {
    const { admitSpeak, SAY_PRIORITY } = await import(url);
    for (const beat of ["listening", "thinking"]) {
      const r = admitSpeak({
        chatBeat: beat, priority: "chat", duringChat: false,
        now: 10, sayUntil: 0, sayPriority: 0,
      });
      assert.equal(r.ok, true, beat);
    }
    const open = admitSpeak({
      chatBeat: "open", priority: "chat", duringChat: false,
      now: 10, sayUntil: 0, sayPriority: 0,
    });
    assert.equal(open.ok, false);
    const blocked = admitSpeak({
      chatBeat: "thinking", priority: "chat", duringChat: false,
      now: 50, sayUntil: 100, sayPriority: SAY_PRIORITY.reply,
    });
    assert.equal(blocked.ok, false);
    assert.ok(SAY_PRIORITY.chat < SAY_PRIORITY.reply && SAY_PRIORITY.chat > SAY_PRIORITY.task);
  });

  it("duringChat 允许过刺激在听/想/打开时出口，但不斩断 reply", async () => {
    const { admitSpeak, SAY_PRIORITY } = await import(url);
    for (const beat of ["open", "listening", "thinking"]) {
      const ok = admitSpeak({
        chatBeat: beat, priority: "interaction", duringChat: true,
        now: 10, sayUntil: 0, sayPriority: 0,
      });
      assert.equal(ok.ok, true, beat);
    }
    const blocked = admitSpeak({
      chatBeat: "listening", priority: "interaction", duringChat: true,
      now: 50, sayUntil: 100, sayPriority: SAY_PRIORITY.reply,
    });
    assert.equal(blocked.ok, false);
    const after = admitSpeak({
      chatBeat: "listening", priority: "interaction", duringChat: true,
      now: 150, sayUntil: 100, sayPriority: SAY_PRIORITY.reply,
    });
    assert.equal(after.ok, true);
  });
});
