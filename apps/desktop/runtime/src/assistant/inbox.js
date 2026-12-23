// inbox.js — 邮件 / 通知接入层。
//
// 三个可插拔适配器，输入协议完全公开，任何外部工具都能投递：
//   1) webhook  POST http://127.0.0.1:8731/notify
//      { "source":"mail", "title":"...", "body":"...", "sender":"...",
//        "url":"https://...", "priority":"high", "actions":["open_url","snooze","done"] }
//      可选头 X-Pet-Token（settings.webhookToken 非空时校验）
//   2) filedrop 往 <userData>/assistant/inbox/*.json 丢文件，对象或数组均可，处理后自动归档
//   3) mail     macOS Mail.app 未读数轮询（默认关闭，避免辅助功能权限弹窗）
// 另有 inject() 供应用内事件与门禁测试直接投递。
//
// 归一化后统一为 Notification，按稳定 fingerprint 去重，重复投递不会重复弹窗。
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { uid, fingerprint, safeParse, stamp } = require('./util');

const PRIORITIES = new Set(['low', 'normal', 'high', 'urgent']);
const KINDS = new Set(['mail', 'notification', 'message', 'system', 'calendar', 'task']);

function normalize(raw, source, now, cfg) {
  if (!raw || typeof raw !== 'object') return null;
  const title = String(raw.title || raw.subject || '').trim().slice(0, 160);
  const body = String(raw.body || raw.text || '').trim().slice(0, 600);
  if (!title && !body) return null;
  const kind = KINDS.has(raw.kind) ? raw.kind : (raw.source === 'mail' ? 'mail' : 'notification');
  const sender = String(raw.sender || raw.from || source || '').slice(0, 80);
  const fp = fingerprint([raw.id, source, sender, title, body.slice(0, 80), raw.receivedAt]);
  const ts = now.getTime ? now.getTime() : Number(now);
  return {
    id: String(raw.id || uid('ntf')).slice(0, 80),
    fp,
    source: String(source || raw.source || 'webhook').slice(0, 40),
    kind,
    title: title || '（无标题）',
    body,
    sender,
    url: typeof raw.url === 'string' ? raw.url.slice(0, 2000) : null,
    mailto: typeof raw.mailto === 'string' ? raw.mailto.slice(0, 500) : null,
    filePath: typeof raw.filePath === 'string' ? raw.filePath.slice(0, 1000) : null,
    // 规则/事件可以声明「提醒时顺手做个动作」（pet=动作 id）。归一化时必须保住：
    // 之前这里白名单把 pet 丢掉，导致默认的起身/应答动作从来没真正下发过。
    pet: typeof raw.pet === 'string' ? raw.pet.slice(0, 20) : null,
    priority: PRIORITIES.has(raw.priority) ? raw.priority : 'normal',
    actions: Array.isArray(raw.actions) && raw.actions.length
      ? raw.actions.slice(0, 6)
      : (raw.url ? ['open_url', 'snooze', 'done'] : ['done', 'dismiss']),
    receivedAt: ts,
    status: 'pending',
    wakeAt: 0,
    snoozeCount: 0,
    history: []
  };
}

function merge(list, item, cap) {
  if (list.some((x) => x.fp === item.fp)) return { list, added: false, reason: 'duplicate' };
  const next = [...list, item];
  while (next.length > cap) {
    // 优先淘汰已终结且最旧的，保留 pending / snoozed
    let idx = next.findIndex((x) => ['done', 'dismissed'].includes(x.status));
    if (idx < 0) idx = 0;
    next.splice(idx, 1);
  }
  return { list: next, added: true, reason: 'ok' };
}

const MAIL_SCRIPT = [
  'tell application "System Events" to (name of processes) contains "Mail"',
  'if result is false then return "0|"',
  'tell application "Mail"',
  '  set n to unread count of inbox',
  '  if n is 0 then return "0|"',
  '  set s to subject of message 1 of inbox',
  '  return (n as text) & "|" & s',
  'end tell'
].join('\n');

class AdapterHub {
  constructor({ cfg, store, push, log }) {
    this.cfg = cfg; this.store = store; this.push = push; this.log = log || (() => {});
    this.server = null; this.timers = []; this.lastMailCount = 0; this.stopped = false;
  }

  start() {
    this.stopped = false;   // setSetting 会 stop→start，必须复位否则文件监听永久失效
    const s = this.cfg.settings || {};
    // 默认关闭；开启必须显式 true，避免旧配置缺少字段时意外监听。
    if (s.webhook === true) this.startWebhook(s.webhookPort || 8731, s.webhookToken || '');
    this.timers.push(setInterval(() => this.scanFiles(), 2000));
    if (s.mail === true) {
      const ms = Math.max(20000, Number(s.mailPollSec || 60) * 1000);
      this.timers.push(setInterval(() => this.pollMail(), ms));
      this.timers.push(setTimeout(() => this.pollMail(), 4000));
    }
  }

  stop() {
    this.stopped = true;
    this.timers.forEach(clearInterval);
    this.timers.length = 0;
    if (this.server) { try { this.server.close(); } catch { /* ignore */ } this.server = null; }
  }

  startWebhook(port, token) {
    const secret = String(token == null ? '' : token).trim();
    if (!secret) {
      this.log('[inbox] webhook 未启动：缺少 token（开启后会自动生成，或手动设置 webhookToken）');
      this.server = null;
      return;
    }
    const origins = (Array.isArray(this.cfg.settings?.webhookOrigins) ? this.cfg.settings.webhookOrigins : [])
      .filter((o) => typeof o === 'string' && o && o !== '*');
    const tokenOk = (got) => {
      const a = Buffer.from(String(got == null ? '' : got), 'utf8');
      const b = Buffer.from(secret, 'utf8');
      return a.length === b.length && crypto.timingSafeEqual(a, b);
    };
    try {
      this.server = http.createServer((req, res) => {
        const origin = req.headers.origin ? String(req.headers.origin) : '';
        const originAllowed = !!origin && origins.includes(origin);
        const send = (code, obj, withCors) => {
          const headers = { 'Content-Type': 'application/json; charset=utf-8' };
          if (withCors) {
            headers['Access-Control-Allow-Origin'] = origin;
            headers['Access-Control-Allow-Methods'] = 'POST, OPTIONS';
            headers['Access-Control-Allow-Headers'] = 'Content-Type, X-Pet-Token';
            headers.Vary = 'Origin';
          }
          res.writeHead(code, headers);
          res.end(obj === undefined ? '' : JSON.stringify(obj));
        };
        // 浏览器跨域请求按显式允许列表校验；不在列表里直接拒绝。
        if (origin && !originAllowed) { send(403, { ok: false, error: 'origin not allowed' }, false); return; }
        if (req.method === 'OPTIONS') {
          if (!originAllowed) { send(403, { ok: false, error: 'origin not allowed' }, false); return; }
          send(204, undefined, true);
          return;
        }
        if (req.method !== 'POST' || req.url.split('?')[0] !== '/notify') {
          send(404, { ok: false, error: 'POST /notify' }, originAllowed);
          return;
        }
        if (!tokenOk(req.headers['x-pet-token'])) {
          send(401, { ok: false, error: 'bad token' }, originAllowed);
          return;
        }
        let buf = '';
        req.on('data', (c) => {
          buf += c;
          if (buf.length > 64000) { req.destroy(); send(413, { ok: false, error: 'too large' }, originAllowed); }
        });
        req.on('end', () => {
          const raw = safeParse(buf, null);
          if (!raw) { send(400, { ok: false, error: 'invalid json' }, originAllowed); return; }
          const arr = Array.isArray(raw) ? raw : [raw];
          let n = 0;
          for (const r of arr) if (this.push(r, 'webhook')) n++;
          send(200, { ok: true, accepted: n, duplicates: arr.length - n }, originAllowed);
        });
      });
      this.server.on('error', (e) => this.log(`[inbox] webhook error ${e.message}`));
      this.server.listen(port, '127.0.0.1', () => this.log(`[inbox] webhook 127.0.0.1:${port}/notify ready`));
    } catch (e) { this.log(`[inbox] webhook start failed ${e.message}`); }
  }

  scanFiles() {
    if (this.stopped) return;
    let names = [];
    try { names = fs.readdirSync(this.store.inboxDir).filter((n) => n.endsWith('.json')); } catch { return; }
    for (const name of names) {
      const src = path.join(this.store.inboxDir, name);
      try {
        const raw = safeParse(fs.readFileSync(src, 'utf8'), null);
        const arr = Array.isArray(raw) ? raw : (raw ? [raw] : []);
        for (const r of arr) this.push(r, 'filedrop');
        const dst = path.join(this.store.doneDir, `${stamp(new Date()).replace(/[: ]/g, '-')}-${name}`);
        fs.renameSync(src, dst);
      } catch (e) { this.log(`[inbox] filedrop ${name} failed ${e.message}`); }
    }
  }

  pollMail() {
    if (this.stopped || process.platform !== 'darwin') return;
    execFile('osascript', ['-e', MAIL_SCRIPT], { timeout: 8000 }, (err, stdout) => {
      if (err || !stdout) return;   // 没权限 / Mail 未启动 → 静默降级
      const [nStr, ...rest] = String(stdout).trim().split('|');
      const n = Number(nStr) || 0;
      const subject = rest.join('|').trim();
      if (n > this.lastMailCount && n > 0) {
        this.lastMailCount = n;
        this.push({
          id: `mail-${n}-${subject}`.slice(0, 80),
          source: 'mail', kind: 'mail',
          title: subject ? `新邮件 · ${subject}` : `有 ${n} 封未读邮件`,
          body: `Mail.app 未读 ${n} 封，点开处理或稍后再说。`,
          sender: 'Mail.app',
          priority: 'normal',
          actions: ['open_mail', 'snooze', 'done'],
          mailto: 'mailto:'
        }, 'mail');
      } else {
        this.lastMailCount = n;
      }
    });
  }

  inject(raw, source = 'internal') { return this.push(raw, source); }
}

module.exports = { normalize, merge, AdapterHub, MAIL_SCRIPT, PRIORITIES, KINDS };
