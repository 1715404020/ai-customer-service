'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// 所有文件操作限制在本测试新建的项目内目录，不访问真实data。
const root = fs.mkdtempSync(path.join(__dirname, '.acs-backup-'));
const data = path.join(root, 'data');
const backups = path.join(data, 'snapshots');
process.env.ACS_DATA_DIR = data;
process.env.ACS_BACKUP_DIR = backups;
const backup = require('../backup');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
test.beforeEach(() => {
  fs.rmSync(data, { recursive: true, force: true });
  fs.mkdirSync(path.join(data, 'tenants', 'a'), { recursive: true });
  fs.writeFileSync(path.join(data, 'tenants.json'), '[{"id":"a"}]');
  fs.writeFileSync(path.join(data, 'tenants', 'a', 'knowledge.json'), '[{"title":"original"}]');
});

test('同秒备份拥有独立快照且不会覆盖旧内容', () => {
  const OriginalDate = Date;
  const fixed = Date.now();
  global.Date = class extends OriginalDate {
    constructor(...args) { super(...(args.length ? args : [fixed])); }
  };
  try {
    const first = backup.createBackup();
    fs.writeFileSync(path.join(data, 'tenants', 'a', 'knowledge.json'), '[{"title":"changed"}]');
    const second = backup.createBackup();
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.notEqual(first.path, second.path);
    assert.equal(path.basename(first.path).slice(0, 22), path.basename(second.path).slice(0, 22));
    assert.match(fs.readFileSync(path.join(first.path, 'tenants', 'a', 'knowledge.json'), 'utf8'), /original/);
    assert.match(fs.readFileSync(path.join(second.path, 'tenants', 'a', 'knowledge.json'), 'utf8'), /changed/);
    assert.equal(backup.listBackups().length, 2);
  } finally { global.Date = OriginalDate; }
});

test('复制过程中pending不出现在列表或状态，成功才发布', () => {
  const originalCopy = fs.cpSync;
  let inspected = false;
  fs.cpSync = (...args) => {
    inspected = true;
    assert.equal(backup.listBackups().length, 0);
    assert.equal(backup.getBackupStatus().lastBackup, null);
    return originalCopy(...args);
  };
  let result;
  try { result = backup.createBackup(); } finally { fs.cpSync = originalCopy; }
  assert.equal(inspected, true);
  assert.equal(result.ok, true);
  assert.equal(backup.listBackups().length, 1);
  assert.equal(fs.readdirSync(backups).some(name => name.startsWith('.pending-')), false);
});

test('中途复制失败清理pending并保留旧快照，后续可恢复', () => {
  const first = backup.createBackup();
  assert.equal(first.ok, true);
  const originalCopy = fs.cpSync;
  fs.cpSync = (...args) => {
    originalCopy(...args);
    throw new Error('injected copy failure');
  };
  let failed;
  try { failed = backup.createBackup(); } finally { fs.cpSync = originalCopy; }
  assert.equal(failed.ok, false);
  assert.match(failed.error, /injected copy failure/);
  assert.deepEqual(backup.listBackups().map(item => item.path), [first.path]);
  assert.equal(fs.readdirSync(backups).some(name => name.startsWith('.pending-')), false);
  assert.equal(backup.createBackup().ok, true);
  assert.equal(backup.listBackups().length, 2);
});

test('发布rename失败不留下可见快照', () => {
  const originalRename = fs.renameSync;
  fs.renameSync = () => { throw new Error('injected rename failure'); };
  let result;
  try { result = backup.createBackup(); } finally { fs.renameSync = originalRename; }
  assert.equal(result.ok, false);
  assert.equal(backup.listBackups().length, 0);
  assert.deepEqual(fs.readdirSync(backups), []);
});

test('递归排除tmp和自定义备份目录，忽略崩溃pending及其他目录', () => {
  fs.writeFileSync(path.join(data, 'root.tmp'), 'temporary');
  fs.writeFileSync(path.join(data, 'tenants', 'a', 'knowledge.json.unique.tmp'), 'temporary');
  fs.mkdirSync(path.join(backups, '.pending-crashed'), { recursive: true });
  fs.mkdirSync(path.join(backups, 'unrelated'), { recursive: true });
  const result = backup.createBackup();
  assert.equal(result.ok, true);
  assert.equal(fs.existsSync(path.join(result.path, 'root.tmp')), false);
  assert.equal(fs.existsSync(path.join(result.path, 'tenants', 'a', 'knowledge.json.unique.tmp')), false);
  assert.equal(fs.existsSync(path.join(result.path, 'snapshots')), false);
  assert.equal(backup.listBackups().length, 1);
  assert.equal(backup.getBackupStatus().backupCount, 1);
});
