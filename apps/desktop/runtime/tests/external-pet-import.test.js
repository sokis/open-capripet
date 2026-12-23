"use strict";
// vendored pet-core 必须带上外部宠物导入与单图集 loader；否则面板「导入」按钮在运行时才会炸。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const core = require("../dist/vendor/pet-core.cjs");

function fakeWebpHeader(width, height) {
  const buf = Buffer.alloc(30);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(22, 4);
  buf.write("WEBP", 8, "ascii");
  buf.write("VP8X", 12, "ascii");
  buf.writeUInt32LE(10, 16);
  buf.writeUIntLE(width - 1, 24, 3);
  buf.writeUIntLE(height - 1, 27, 3);
  return buf;
}

describe("vendored external pet import", () => {
  it("imports an external pet v2 pack into a single-atlas native pack", () => {
    const source = fs.mkdtempSync(path.join(os.tmpdir(), "xpet-external-vendor-src-"));
    const dest = fs.mkdtempSync(path.join(os.tmpdir(), "xpet-external-vendor-dest-"));
    try {
      fs.writeFileSync(path.join(source, "spritesheet.webp"), fakeWebpHeader(1536, 2288));
      fs.writeFileSync(path.join(source, "pet.json"), JSON.stringify({
        id: "vendor-test",
        displayName: "Vendor Test",
        spriteVersionNumber: 2,
        spritesheetPath: "spritesheet.webp",
      }));
      assert.equal(core.isExternalPetDir(source), true);
      const result = core.importExternalPack({ sourceDir: source, destRoot: dest });
      const loaded = core.loadPack(path.join(dest, result.id), { requireSprites: true });
      assert.equal(loaded.sprites.sheets.idle.asset, "single-atlas:atlas.webp");
      assert.deepEqual(loaded.sprites.frameSize, { w: 192, h: 208 });
      assert.equal(loaded.manifest.animations.working.loop, true);
      assert.equal(loaded.manifest.animations.walk.facing, "right");
      assert.equal(loaded.manifest.animations.idle.role, "idle");
      assert.equal(loaded.manifest.animations.drop.role, "drop");
      assert.equal(loaded.sprites.walkLeft.frames.length, 8);
      assert.deepEqual(loaded.sprites.walkLeft.frames[0], { x: 0, y: 416, w: 192, h: 208 });
    } finally {
      fs.rmSync(source, { recursive: true, force: true });
      fs.rmSync(dest, { recursive: true, force: true });
    }
  });
});
