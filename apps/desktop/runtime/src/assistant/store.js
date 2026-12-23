// store.js — 助理持久化。所有写盘都是「临时文件 + rename」，
// 避免断电/崩溃留下半截 JSON；读盘永远有 fallback，绝不因坏文件让桌宠起不来。
'use strict';

const fs = require('fs');
const path = require('path');
const { safeParse } = require('./util');

class Store {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
    this.inboxDir = path.join(dir, 'inbox');
    this.doneDir = path.join(dir, 'inbox-done');
    fs.mkdirSync(this.inboxDir, { recursive: true });
    fs.mkdirSync(this.doneDir, { recursive: true });
  }

  file(name) { return path.join(this.dir, name); }

  read(name, fallback) {
    try {
      return safeParse(fs.readFileSync(this.file(name), 'utf8'), fallback);
    } catch { return fallback; }
  }

  write(name, value) {
    const p = this.file(name);
    const tmp = `${p}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
      fs.renameSync(tmp, p);
      return true;
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
      return false;
    }
  }

  // 首次运行从工程内置默认配置播种，之后用户改自己的副本不再被覆盖。
  seed(name, defaultsPath) {
    if (!fs.existsSync(this.file(name))) {
      try {
        const raw = fs.readFileSync(defaultsPath, 'utf8');
        this.write(name, safeParse(raw, {}));
      } catch { this.write(name, {}); }
    }
    return this.read(name, {});
  }

  // 环形历史：情绪/场景/提醒记录都走这里，容量固定，长期运行不膨胀。
  append(name, entry, cap = 400) {
    const list = this.read(name, []);
    const arr = Array.isArray(list) ? list : [];
    arr.push(entry);
    while (arr.length > cap) arr.shift();
    this.write(name, arr);
    return arr;
  }
}

module.exports = { Store };
