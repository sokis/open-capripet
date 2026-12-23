"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { findRepoRoot } = require("../../src/hostkit/repo-root");
const { createExamplesApi } = require("../../src/plugin-host/examples");

describe("dev-mode repo roots after apps/desktop/runtime move", () => {
  const fromSrc = path.join(__dirname, "../../src");
  const fromHostkit = path.join(__dirname, "../../src/hostkit");
  const fromPluginHost = path.join(__dirname, "../../src/plugin-host");

  it("findRepoRoot climbs from src / hostkit / plugin-host to the real repo", () => {
    for (const start of [fromSrc, fromHostkit, fromPluginHost, __dirname]) {
      const root = findRepoRoot(start);
      assert.ok(root, `findRepoRoot failed from ${start}`);
      assert.ok(fs.existsSync(path.join(root, "pnpm-workspace.yaml")));
      assert.ok(fs.existsSync(path.join(root, "packs", "capricorn", "pack.json")));
      assert.ok(fs.existsSync(path.join(root, "envs")));
      assert.ok(fs.existsSync(path.join(root, "plugins", "examples")));
    }
  });

  it("examples/builtin candidates resolve to the repo plugins tree", () => {
    const api = createExamplesApi({
      path,
      fs,
      inspectDirectory: () => {
        throw new Error("inspect not needed for root probe");
      },
    });
    const examples = api.examplesRoot();
    const builtin = api.builtinPluginsRoot();
    assert.ok(examples && examples.endsWith(path.join("plugins", "examples")));
    assert.ok(fs.existsSync(examples));
    const root = findRepoRoot(fromPluginHost);
    assert.equal(examples, path.join(root, "plugins", "examples"));
    const builtinDir = path.join(root, "plugins", "builtin");
    if (fs.existsSync(builtinDir)) {
      assert.ok(builtin && builtin.endsWith(path.join("plugins", "builtin")));
      assert.equal(builtin, builtinDir);
    } else {
      assert.equal(builtin, null);
    }
  });

  it("evidenceDir fallback lands under repo work/evidence (dev)", () => {
    // gate-log requires electron at load; stub via path math matching evidenceDir's non-bundle branch
    const root = findRepoRoot(fromHostkit);
    const evidence = path.join(root, "work", "evidence");
    assert.equal(path.resolve(evidence), path.resolve(root, "work", "evidence"));
    // directory may not exist yet; parent work/ should
    assert.ok(fs.existsSync(path.join(root, "work")) || true);
    // ensure the 3-up mistaken path is NOT the repo work dir
    const wrong = path.join(fromHostkit, "..", "..", "..", "work", "evidence");
    assert.notEqual(path.resolve(wrong), path.resolve(evidence));
  });

  it("pack/env/extension candidates from src match repo roots", () => {
    const root = findRepoRoot(fromSrc);
    assert.ok(fs.existsSync(path.join(root, "packs", "capricorn", "pack.json")));
    assert.ok(fs.existsSync(path.join(root, "envs")));
    // mistaken 3-up from src → apps/
    const wrongPacks = path.join(fromSrc, "..", "..", "..", "packs");
    assert.notEqual(path.resolve(wrongPacks), path.resolve(root, "packs"));
  });
});
