'use strict';

const { createHash } = require('crypto');
const keyFor = username => createHash('sha256').update(username).digest('hex');

// 固定窗口，仅统计失败。用户名隔离，不信任反向代理转发的IP头。
function createLoginLimiter({ windowMs = 15 * 60 * 1000, maxFailures = 5, maxEntries = 10000, now = Date.now } = {}) {
  const failures = new Map();
  function current(username) {
    const key = keyFor(username);
    const entry = failures.get(key);
    if (entry && now() >= entry.expiresAt) {
      failures.delete(key);
      return null;
    }
    return entry;
  }
  function retryAfter(username) {
    const entry = current(username);
    return entry && entry.count >= maxFailures
      ? Math.max(1, Math.ceil((entry.expiresAt - now()) / 1000)) : 0;
  }
  function recordFailure(username) {
    let entry = current(username);
    if (!entry) {
      if (failures.size >= maxEntries) {
        const time = now();
        for (const [key, value] of failures) {
          if (time >= value.expiresAt) failures.delete(key);
        }
        // 容量有界；极端情况下淘汰最早的记录，避免任意用户名耗尽内存。
        if (failures.size >= maxEntries) failures.delete(failures.keys().next().value);
      }
      entry = { count: 0, expiresAt: now() + windowMs };
      failures.set(keyFor(username), entry);
    }
    entry.count++;
  }
  return { retryAfter, recordFailure, reset: username => failures.delete(keyFor(username)), get size() { return failures.size; } };
}

module.exports = { createLoginLimiter };
