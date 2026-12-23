// ai/run-receipt.js — 单动作成功回执（纯函数，零 I/O）。
//
// 只有「执行成功且结果不需要模型再解释」的白名单工具才给一句短中文回执；
// 失败、审批拒绝、参数错误、非白名单、结果缺关键信息 → null，让模型继续解释。
// 回执必须照实反映参数/结果，不能替失败编成功。
"use strict";

const MAX_RECEIPT_CHARS = 40;

// 白名单与设计 §5.4 一致：reminder_create 只有在结果带真实提醒时间时才算可回执。
const RECEIPT_TOOLS = new Set([
  "pet_move",
  "pet_follow",
  "pet_wander",
  "pet_pose",
  "pet_interact",
  "bot_attention",
  "bot_thread",
  "reminder_create",
]);

const pad2 = (n) => String(n).padStart(2, "0");

function clip(text) {
  const chars = Array.from(String(text));
  if (chars.length <= MAX_RECEIPT_CHARS) return text;
  return chars.slice(0, MAX_RECEIPT_CHARS - 1).join("") + "…";
}

/** 把 ms / ISO 字符串 / Date 归一为有效 Date；0、空串、非法值 → null。 */
function toDate(value) {
  if (value == null || value === "") return null;
  if (value instanceof Date) return Number.isFinite(value.getTime()) && value.getTime() > 0 ? value : null;
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? new Date(value) : null;
  if (typeof value === "string") {
    const s = value.trim();
    if (!s) return null;
    if (/^\d{10,}$/.test(s)) return toDate(Number(s));
    const ms = Date.parse(s);
    return Number.isFinite(ms) && ms > 0 ? new Date(ms) : null;
  }
  return null;
}

function hhmm(date) {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** 只有时刻（HH:MM）的字符串没有日期，但仍是真实提醒时间。 */
function clockOnly(value) {
  if (typeof value !== "string") return "";
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(value.trim());
  if (!m) return "";
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h < 0 || h > 23 || mi < 0 || mi > 59) return "";
  return `${pad2(h)}:${pad2(mi)}`;
}

/** reminder_create 的实际返回是 { ok, kind, event: { at }, pretty }；契约也允许顶层 at/iso/time。 */
function reminderClock(details) {
  const d = details && typeof details === "object" ? details : {};
  const event = d.event && typeof d.event === "object" ? d.event : {};
  const candidates = [d.at, d.iso, d.time, event.at, event.iso, event.time];
  for (const value of candidates) {
    const clock = clockOnly(value);
    if (clock) return clock;
    const date = toDate(value);
    if (date) return hhmm(date);
  }
  return "";
}

function stateText(args) {
  const state = args && typeof args.state === "string" ? args.state.replace(/\s+/g, " ").trim() : "";
  if (!state) return "";
  const chars = Array.from(state);
  return chars.length > 12 ? chars.slice(0, 12).join("") + "…" : state;
}

function receiptFor(input) {
  const { tool, args, details, isError } = input && typeof input === "object" ? input : {};
  if (isError) return null;
  if (!details || typeof details !== "object") return null;
  if (details.ok === false) return null;
  if (!RECEIPT_TOOLS.has(tool)) return null;
  const a = args && typeof args === "object" ? args : {};
  switch (tool) {
    case "pet_move":
      return "好，往那边走了。";
    case "pet_follow":
      return a.on === false ? "好，不跟啦。" : "好，跟着你。";
    case "pet_wander":
      return a.on === false ? "好，先不乱走了。" : "好，自己逛逛。";
    case "pet_pose": {
      const state = stateText(a);
      return state ? clip(`好，换成「${state}」了。`) : null;
    }
    case "pet_interact": {
      // 契约 enum：click / custom。未知类型仍然成功执行了，给通用短句。
      const type = typeof a.type === "string" ? a.type.trim() : "";
      if (type === "click") return "好，点了一下。";
      if (type === "custom") return "好，互动一下。";
      return "好呀。";
    }
    case "bot_attention": {
      if (a.action === "quiet") {
        const until = toDate(details.quietUntil);
        if (!until) return null;
        return clip(`好，到 ${hhmm(until)} 之前不打扰你。`);
      }
      if (a.action === "resume") return "好，我会继续关心你的。";
      return null;
    }
    case "bot_thread": {
      if (a.action === "add") {
        const thread = details.thread && typeof details.thread === "object" ? details.thread : null;
        const at = thread ? toDate(thread.followUpAt) : null;
        if (!at) return null;
        return clip(`记下了，${pad2(at.getMonth() + 1)}月${pad2(at.getDate())}日 ${hhmm(at)} 之后问问你。`);
      }
      if (a.action === "complete") return "好，这件事就翻篇了。";
      if (a.action === "dismiss") return "好，不再问了。";
      // propose 只是提议，尚未落盘，必须由模型向用户解释确认。
      return null;
    }
    case "reminder_create": {
      const clock = reminderClock(details);
      return clock ? clip(`好，${clock} 提醒你。`) : null;
    }
    default:
      return null;
  }
}

function canReceipt(tool, args, details) {
  // 契约签名是 (tool, args, details)；顺带兼容直接传 {tool,args,details} 的调用方。
  if (tool && typeof tool === "object") return receiptFor(tool) !== null;
  return receiptFor({ tool, args, details }) !== null;
}

module.exports = { RECEIPT_TOOLS, receiptFor, canReceipt };
