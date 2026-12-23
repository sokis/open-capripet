// telemetry/admission.js — 进入内核事件总线之前的硬限流。
// 两个令牌桶：全局 + 每域；超额直接丢弃并计数，绝不排队。
"use strict";
const { rateFor } = require("../../dist/vendor/pet-telemetry.cjs");

function createAdmission() {
  const buckets = new Map(); // domain -> { tokens, at }
  let globalTokens = 0;
  let globalAt = 0;
  const dropped = Object.create(null);
  const kept = Object.create(null);

  const refill = (bucket, rate, now, max) => {
    const elapsed = Math.max(0, now - bucket.at) / 1000;
    bucket.tokens = Math.min(max, bucket.tokens + elapsed * rate);
    bucket.at = now;
  };

  return {
    take(domain, level, now = Date.now()) {
      const rate = rateFor(level);
      if (rate.globalPerSec <= 0) return false;

      if (!globalAt) { globalAt = now; globalTokens = rate.globalPerSec; }
      const globalElapsed = Math.max(0, now - globalAt) / 1000;
      globalTokens = Math.min(rate.globalPerSec, globalTokens + globalElapsed * rate.globalPerSec);
      globalAt = now;

      let bucket = buckets.get(domain);
      if (!bucket) { bucket = { tokens: rate.perDomainPerSec, at: now }; buckets.set(domain, bucket); }
      refill(bucket, rate.perDomainPerSec, now, rate.perDomainPerSec);

      if (globalTokens >= 1 && bucket.tokens >= 1) {
        globalTokens -= 1;
        bucket.tokens -= 1;
        kept[domain] = (kept[domain] || 0) + 1;
        return true;
      }
      dropped[domain] = (dropped[domain] || 0) + 1;
      return false;
    },
    counters() {
      return { dropped: { ...dropped }, kept: { ...kept } };
    },
  };
}

module.exports = { createAdmission };
