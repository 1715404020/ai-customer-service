'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createLoginLimiter } = require('../login-limit');

test('前5次失败可尝试，第6次受限并给出重试秒数', () => {
  const limiter = createLoginLimiter({ now: () => 0 });
  for (let i = 0; i < 5; i++) {
    assert.equal(limiter.retryAfter('admin'), 0);
    limiter.recordFailure('admin');
  }
  assert.equal(limiter.retryAfter('admin'), 900);
});
test('成功登录清空失败计数', () => {
  const limiter = createLoginLimiter();
  for (let i = 0; i < 4; i++) limiter.recordFailure('admin');
  limiter.reset('admin');
  assert.equal(limiter.size, 0);
  for (let i = 0; i < 4; i++) limiter.recordFailure('admin');
  assert.equal(limiter.retryAfter('admin'), 0);
});
test('不同用户名互不影响', () => {
  const limiter = createLoginLimiter();
  for (let i = 0; i < 5; i++) limiter.recordFailure('a');
  assert.ok(limiter.retryAfter('a') > 0);
  assert.equal(limiter.retryAfter('b'), 0);
  limiter.reset('b');
  assert.ok(limiter.retryAfter('a') > 0);
});
test('固定窗口到期恢复，阻塞查询不延长窗口', () => {
  let time = 0;
  const limiter = createLoginLimiter({ now: () => time });
  for (let i = 0; i < 5; i++) limiter.recordFailure('admin');
  time = 899999;
  assert.equal(limiter.retryAfter('admin'), 1);
  time = 900000;
  assert.equal(limiter.retryAfter('admin'), 0);
  assert.equal(limiter.size, 0);
  limiter.recordFailure('admin');
  assert.equal(limiter.retryAfter('admin'), 0);
});
test('计数器容量有界，达到容量先清除过期记录', () => {
  let time = 0;
  const limiter = createLoginLimiter({ maxEntries: 2, now: () => time });
  limiter.recordFailure('a');
  time = 100;
  limiter.recordFailure('b');
  time = 900000;
  limiter.recordFailure('c');
  assert.equal(limiter.size, 2);
  limiter.recordFailure('d');
  assert.equal(limiter.size, 2);
  for (let i = 0; i < 100; i++) limiter.recordFailure('user-' + i);
  assert.equal(limiter.size, 2);
});
