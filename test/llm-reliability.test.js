'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { callLLM } = require('../llm');

// 仅访问本机临时上游，无真实API Key、外网调用或数据文件。
async function upstream(t, handler) {
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKeyEnv: 'ACS_TEST_LLM_KEY', model: 'test', timeoutMs: 150,
  };
}
const previousKey = process.env.ACS_TEST_LLM_KEY;
process.env.ACS_TEST_LLM_KEY = 'not-a-real-key';
test.after(() => {
  if (previousKey === undefined) delete process.env.ACS_TEST_LLM_KEY;
  else process.env.ACS_TEST_LLM_KEY = previousKey;
});
const messages = [{ role: 'user', content: 'test' }];

test('正常响应保持原返回结构且清除截止计时器', async t => {
  const config = await upstream(t, (req, res) => {
    res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
  });
  config.timeoutMs = 1000;
  const result = await callLLM(config, messages);
  assert.equal(result.content, 'ok');
  assert.equal(result.error, null);
  assert.ok(result.raw.choices);
});
test('不响应的上游在绝对截止时间内返回超时', { timeout: 2000 }, async t => {
  const config = await upstream(t, () => {});
  const start = Date.now();
  const result = await callLLM(config, messages);
  assert.equal(result.error, 'LLM 请求超时');
  assert.equal(result.content, '');
  assert.equal(result.raw, null);
  assert.ok(Date.now() - start < 1500);
});
test('持续滴流也受全生命周期截止时间约束', { timeout: 2000 }, async t => {
  let ticks = 0;
  const config = await upstream(t, (req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.write('{');
    const timer = setInterval(() => { ticks++; res.write(' '); }, 15);
    res.on('close', () => clearInterval(timer));
  });
  const result = await callLLM(config, messages);
  assert.equal(result.error, 'LLM 请求超时');
  assert.ok(ticks >= 2, '模拟上游确实持续发送数据');
});
test('响应中断立即结算而不是等待截止时间', { timeout: 2000 }, async t => {
  const config = await upstream(t, (req, res) => {
    res.writeHead(200, { 'Content-Length': 1000 });
    res.write('{"choices":');
    setTimeout(() => res.destroy(), 20);
  });
  config.timeoutMs = 1500;
  const start = Date.now();
  const result = await callLLM(config, messages);
  assert.match(result.error, /LLM 响应(传输中断|异常)/);
  assert.ok(Date.now() - start < 1000);
});
test('非法响应和HTTP错误仍按兼容错误结构返回', async t => {
  let calls = 0;
  const config = await upstream(t, (req, res) => {
    if (++calls === 1) return res.end('not JSON');
    res.writeHead(503);
    res.end(JSON.stringify({ error: { message: 'unavailable' } }));
  });
  const malformed = await callLLM(config, messages);
  assert.match(malformed.error, /LLM 响应解析失败/);
  const unavailable = await callLLM(config, messages);
  assert.match(unavailable.error, /LLM 请求失败 \[503\].*unavailable/);
});
test('上游立即断开连接仍按请求错误返回', async t => {
  const config = await upstream(t, (req, res) => req.socket.destroy());
  const result = await callLLM(config, messages);
  assert.match(result.error, /LLM 请求异常/);
  assert.equal(result.raw, null);
});
