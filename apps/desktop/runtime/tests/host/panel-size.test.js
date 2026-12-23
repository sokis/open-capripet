"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { readPanelSize, writePanelSize } = require("../../src/host/panel.js");

function tempFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "panel-size-"));
  return { dir, file: path.join(dir, "panel-window.json") };
}

describe("面板尺寸持久化", () => {
  it("写入后四舍五入读回；缺文件或坏文件回退默认", () => {
    const { dir, file } = tempFile();
    assert.equal(readPanelSize(file), null, "首次启动没有记录");
    writePanelSize(file, { width: 460.4, height: 659.6 });
    assert.deepEqual(readPanelSize(file), { width: 460, height: 660 });
    fs.writeFileSync(file, "{bad json");
    assert.equal(readPanelSize(file), null, "坏文件不能拦住面板");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("小于最小尺寸的记录不被采用", () => {
    const { dir, file } = tempFile();
    writePanelSize(file, { width: 300, height: 300 });
    assert.equal(readPanelSize(file), null);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
