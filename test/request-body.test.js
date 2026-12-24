'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { readBody } = require('../request-body');

function parse(raw, limit) {
  const stream = new PassThrough();
  const result = readBody(stream, limit);
  stream.end(raw);
  return result;
}

test('合法对象及空请求体保持兼容', async () => {
  assert.deepEqual(await parse('{"message":"你好"}'), { message: '你好' });
  assert.deepEqual(await parse(''), {});
});
test('分块UTF8按字节合并', async () => {
  const stream = new PassThrough();
  const result = readBody(stream);
  const bytes = Buffer.from('{"message":"你好"}');
  stream.write(bytes.subarray(0, 14));
  stream.end(bytes.subarray(14));
  assert.deepEqual(await result, { message: '你好' });
});
test('非法JSON返回400', async () => {
  await assert.rejects(parse('{broken'), { statusCode: 400 });
});
test('拒绝null数组和原始类型', async () => {
  for (const raw of ['null', '[]', '"text"', '123', 'true']) {
    await assert.rejects(parse(raw), { statusCode: 400, message: '请求体必须是 JSON 对象' });
  }
});
test('恰好达到字节上限可解析，多一字节返回413', async () => {
  const raw = '{"x":"你"}';
  const length = Buffer.byteLength(raw);
  assert.deepEqual(await parse(raw, length), { x: '你' });
  await assert.rejects(parse(raw, length - 1), { statusCode: 413 });
});
test('分块超限后不销毁连接且忽略后续数据', async () => {
  const stream = new PassThrough();
  const result = readBody(stream, 4);
  const rejection = assert.rejects(result, { statusCode: 413 });
  stream.write('123');
  stream.write('45');
  assert.equal(stream.destroyed, false);
  stream.end('more data');
  await rejection;
});
test('中断及流错误拒绝Promise而不挂起', async () => {
  const aborted = new PassThrough();
  const abortedResult = assert.rejects(readBody(aborted), { statusCode: 400 });
  aborted.emit('aborted');
  await abortedResult;
  const broken = new PassThrough();
  const brokenResult = assert.rejects(readBody(broken), { message: 'test stream error' });
  broken.emit('error', new Error('test stream error'));
  await brokenResult;
});
