// plugins/constants.js — 插件运行时上限与共享小工具。
"use strict";

const MAX_ENABLED = 16;
const MAX_ITEMS = 8;
const MAX_TIMERS = 32;
const MAX_STORAGE_VALUE = 8 * 1024;
const MAX_STORAGE_TOTAL = 64 * 1024;
const MAX_LOG = 64 * 1024;
// M5.3 宿主订阅 / 插件事件限制（W3）
const MAX_HOST_SUBSCRIBERS = 64;
const MAX_HOST_SUBS_PER_TOPIC = 16;
const HOST_EVENT_MAX_PAYLOAD = 4096;
const HOST_EVENT_MAX_DEPTH = 4;
const PLUGIN_EVENT_RATE_PER_MIN = 60;
const HOST_EVENT_LOG = 20;
const TONES = ["calm", "curious", "warn"];

function safeJson(value) {
  try { return JSON.parse(value); } catch { return null; }
}

module.exports = {
  MAX_ENABLED, MAX_ITEMS, MAX_TIMERS, MAX_STORAGE_VALUE, MAX_STORAGE_TOTAL,
  MAX_LOG, MAX_HOST_SUBSCRIBERS, MAX_HOST_SUBS_PER_TOPIC, HOST_EVENT_MAX_PAYLOAD,
  HOST_EVENT_MAX_DEPTH, PLUGIN_EVENT_RATE_PER_MIN, HOST_EVENT_LOG, TONES, safeJson,
};
