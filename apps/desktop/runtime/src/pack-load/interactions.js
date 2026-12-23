// pack/mixin.js — 包宿主方法组（mixin，方法体与原来一致）。
"use strict";
const fs = require("fs");
const path = require("path");
const {
  protocol, PROTOCOL, DEFAULT_PACK, HOTSWAP_TIMEOUT_MS, READY_TIMEOUT_MS,
  FAILED_TARGET_COOLDOWN_MS, ensureCore, coreRef, headers,
} = require("./constants");

module.exports = {
context() {
    return this.gateContext || this.getContext();
  },

interactions() {
    return this.bundle && this.bundle.pack.interactions
      ? this.bundle.pack.interactions.rules
      : [];
  },

matchInteraction(ctx) {
    return coreRef.value.matchInteraction(this.interactions(), ctx);
  },
};
