'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const auth = require('../auth');
const store = require('../store');

// 内存凭据替代持久层，单元测试不修改真实 data。
const salt = 'test-salt';
let admin;
let tenant;
store.defaultStore.getAdmin = () => admin;
store.defaultStore.saveAdmin = value => { admin = value; };
store.findTenantById = id => tenant && tenant.id === id ? tenant : null;
store.findTenantByUsername = name => tenant && tenant.username === name ? tenant : null;
store.updateTenant = (id, values) => { tenant = { ...tenant, ...values }; return tenant; };
function credentials() {
  admin = { username: 'admin', salt, hash: auth.hashPassword('oldAdmin123', salt) };
  tenant = { id: 'a', username: 'tenant_a', salt, hash: auth.hashPassword('oldTenant123', salt) };
}
function token(role, tenantId = null) {
  return auth.createToken({ username: role, role, tenantId });
}

test('管理员改密撤销全部会话但保留租户会话', () => {
  credentials();
  const first = token('admin');
  const second = token('admin');
  const other = token('tenant', 'b');
  assert.deepEqual(auth.changePassword('admin', null, 'oldAdmin123', 'newAdmin456'), { ok: true });
  assert.equal(auth.getToken(first), null);
  assert.equal(auth.getToken(second), null);
  assert.ok(auth.getToken(other));
  assert.equal(auth.verifyCredentials('admin', 'oldAdmin123'), null);
  assert.equal(auth.verifyCredentials('admin', 'newAdmin456').role, 'admin');
  auth.destroyToken(other);
});

test('历史同名租户密码不能通过管理员改密的旧密码验证', () => {
  credentials();
  tenant.username = admin.username;
  const originalHash = admin.hash;
  const adminToken = token('admin');
  try {
    const result = auth.changePassword('admin', null, 'oldTenant123', 'attackerPass456');
    assert.equal(result.ok, false);
    assert.equal(result.error, '原密码不正确');
    assert.equal(admin.hash, originalHash);
    assert.ok(auth.getToken(adminToken));
  } finally { auth.destroyToken(adminToken); }
});

test('历史同名租户存在时管理员真实旧密码仍可改密', () => {
  credentials();
  tenant.username = admin.username;
  const tenantHash = tenant.hash;
  assert.deepEqual(auth.changePassword('admin', null, 'oldAdmin123', 'newAdmin456'), { ok: true });
  assert.equal(auth.verifyCredentials('admin', 'newAdmin456').role, 'admin');
  assert.equal(tenant.hash, tenantHash);
});

test('失败改密保留会话，成功改密撤销该租户全部会话', () => {
  credentials();
  const first = token('tenant', 'a');
  const second = token('tenant', 'a');
  const other = token('tenant', 'b');
  assert.equal(auth.changePassword('tenant', 'a', 'wrong', 'newTenant456').ok, false);
  assert.ok(auth.getToken(first));
  assert.equal(auth.changePassword('tenant', 'a', 'oldTenant123', 'short').ok, false);
  assert.ok(auth.getToken(second));
  assert.deepEqual(auth.changePassword('tenant', 'a', 'oldTenant123', 'newTenant456'), { ok: true });
  assert.equal(auth.getToken(first), null);
  assert.equal(auth.getToken(second), null);
  assert.ok(auth.getToken(other));
  auth.destroyToken(other);
});

test('撤销按角色及租户精确匹配且可重复调用', () => {
  const adminToken = token('admin');
  const target = token('tenant', 'a');
  const other = token('tenant', 'b');
  auth.revokeTokens('tenant', 'a');
  auth.revokeTokens('tenant', 'a');
  assert.equal(auth.getToken(target), null);
  assert.ok(auth.getToken(adminToken));
  assert.ok(auth.getToken(other));
  auth.destroyToken(adminToken);
  auth.destroyToken(other);
});
