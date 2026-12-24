'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// 全部读写限定在测试自己创建的临时目录。
const root = fs.mkdtempSync(path.join(__dirname, '.acs-store-'));
const dataDir = path.join(root, 'data');
process.env.ACS_DATA_DIR = dataDir;
const store = require('../store');

test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('首次读取缺失文件时仍创建并返回独立默认值', () => {
  const local = store.createStore(path.join(root, 'fresh'));
  assert.deepEqual(local.getKnowledge(), []);
  const settings = local.getSettings();
  assert.equal(settings.llm.model, 'Qwen/Qwen3-8B');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'fresh', 'settings.json'), 'utf8')), settings);
});

test('损坏的租户 JSON 会报错且保留原始字节', () => {
  const dir = path.join(root, 'tenant-corrupt');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'knowledge.json');
  const corrupt = '{not valid json';
  fs.writeFileSync(file, corrupt);
  const local = store.createStore(dir);

  assert.throws(() => local.addKnowledge({ id: 'should-not-write' }), SyntaxError);
  assert.equal(fs.readFileSync(file, 'utf8'), corrupt);
});

test('损坏的租户注册表会报错且不被空列表覆盖', () => {
  fs.mkdirSync(dataDir, { recursive: true });
  const corrupt = '{not valid json';
  fs.writeFileSync(path.join(dataDir, 'tenants.json'), corrupt);

  assert.throws(() => store.addTenant({ id: 'should-not-write' }), SyntaxError);
  assert.equal(fs.readFileSync(path.join(dataDir, 'tenants.json'), 'utf8'), corrupt);
});

test('合法 JSON 但租户注册表根类型错误不会被当作空列表', () => {
  const file = path.join(dataDir, 'tenants.json');
  fs.writeFileSync(file, '{"tenant":"unexpected"}');

  assert.throws(() => store.addTenant({ id: 'should-not-write' }), /格式无效/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"tenant":"unexpected"}');
});

test('非 JSON 读取错误原样传播', () => {
  const dir = path.join(root, 'read-error');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'knowledge.json');
  fs.writeFileSync(file, '[]');
  const local = store.createStore(dir);
  const originalRead = fs.readFileSync;
  const injected = Object.assign(new Error('injected read failure'), { code: 'EIO' });

  try {
    fs.readFileSync = (target, ...args) => {
      if (path.resolve(String(target)) === path.resolve(file)) throw injected;
      return originalRead.call(fs, target, ...args);
    };
    assert.throws(() => local.getKnowledge(), error => error === injected);
  } finally {
    fs.readFileSync = originalRead;
  }
});

test('合法 JSON 但根类型错误也拒绝回落为空数据', () => {
  const dir = path.join(root, 'wrong-shape');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'knowledge.json');
  fs.writeFileSync(file, '{"validJson":true}');
  const local = store.createStore(dir);

  assert.throws(() => local.getKnowledge(), /格式|array/i);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"validJson":true}');
});
