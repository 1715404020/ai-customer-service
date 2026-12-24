'use strict';

/**
 * AI 智能客服系统 - 冒烟测试
 * 验证：健康检查、知识库CRUD、话术CRUD、设置、统计、对话接口
 * 用法：node test/smoke-test.js
 */

const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');

const SERVER = path.join(__dirname, '..', 'server.js');
const PORT = 18790;
const HOST = '127.0.0.1';
const BASE = `http://${HOST}:${PORT}`;

let adminToken = ''; // 登录令牌，鉴权测试后注入

async function startMockLlm() {
  let hits = 0;
  let authorization = null;
  const server = http.createServer((request, response) => {
    hits++;
    authorization = request.headers.authorization || null;
    request.resume();
    request.on('end', () => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ choices: [{ message: { content: '本地测试回复' } }] }));
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, HOST, resolve);
  });
  return {
    server,
    baseUrl: `http://${HOST}:${server.address().port}/v1`,
    get hits() { return hits; },
    get authorization() { return authorization; },
  };
}

let passed = 0;
let failed = 0;
let failures = [];

function assert(name, condition, detail) {
  if (condition) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    failures.push(name);
    console.log(`  ✗ ${name}`);
    if (detail) console.log(`    → ${detail}`);
  }
}

function httpGet(pathStr, opts) {
  return new Promise((resolve, reject) => {
    const headers = {};
    if (opts && opts.token) headers['Authorization'] = 'Bearer ' + opts.token;
    http.get(`${BASE}${pathStr}`, { headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let data;
        try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch { data = {}; }
        if (opts && opts.withStatus) resolve({ status: res.statusCode, data });
        else resolve(data);
      });
    }).on('error', reject);
  });
}

function httpPost(pathStr, body, opts) {
  return new Promise((resolve, reject) => {
    const data = opts && opts.raw !== undefined ? opts.raw : JSON.stringify(body);
    const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) };
    if (opts && opts.token) headers['Authorization'] = 'Bearer ' + opts.token;
    const req = http.request(`${BASE}${pathStr}`, { method: 'POST', headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let parsed;
        try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch { parsed = {}; }
        if (opts && opts.withStatus) resolve({ status: res.statusCode, data: parsed, headers: res.headers });
        else resolve(parsed);
      });
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

function httpPut(pathStr, body, opts) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) };
    if (opts && opts.token) headers['Authorization'] = 'Bearer ' + opts.token;
    const req = http.request(`${BASE}${pathStr}`, { method: 'PUT', headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let parsed;
        try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch { parsed = {}; }
        if (opts && opts.withStatus) resolve({ status: res.statusCode, data: parsed });
        else resolve(parsed);
      });
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

function httpDelete(pathStr, opts) {
  return new Promise((resolve, reject) => {
    const headers = {};
    if (opts && opts.token) headers['Authorization'] = 'Bearer ' + opts.token;
    const req = http.request(`${BASE}${pathStr}`, { method: 'DELETE', headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let parsed;
        try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch { parsed = {}; }
        if (opts && opts.withStatus) resolve({ status: res.statusCode, data: parsed });
        else resolve(parsed);
      });
    });
    req.on('error', reject);
    req.end();
  });
}

async function waitForServer(timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      await httpGet('/health');
      return true;
    } catch {
      await new Promise(r => setTimeout(r, 200));
    }
  }
  return false;
}

async function main() {
  // 使用临时数据目录，避免污染真实数据
  const tempDataDir = fs.mkdtempSync(path.join(__dirname, '.acs-smoke-'));
  const safeLlm = await startMockLlm();
  const tenantCallback = await startMockLlm();
  const env = {
    ...process.env,
    ACS_PORT: String(PORT),
    ACS_HOST: HOST,
    ACS_DATA_DIR: tempDataDir,
    SILICONFLOW_KEY: 'sk-smoke-test-not-real',
  };

  console.log('\n=== AI 智能客服系统 冒烟测试 ===\n');
  console.log(`启动服务 (端口 ${PORT}, 临时数据目录 ${tempDataDir})...`);

  const child = spawn(process.execPath, [SERVER], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  child.stderr.on('data', (d) => { /* 静默，调试时可开启 */ });

  const ready = await waitForServer();
  if (!ready) {
    console.error('\n[失败] 服务未能在超时时间内启动');
    child.kill('SIGTERM');
    process.exit(1);
  }
  console.log('服务已就绪，开始测试...\n');

  try {
    // ---- 1. 健康检查 ----
    console.log('【0. 登录鉴权】');
    const malformed = await httpPost('/api/auth/login', null, { raw: '{broken', withStatus: true });
    assert('非法JSON返回400而非500', malformed.status === 400);
    for (const input of [null, [], 'text', 123, true]) {
      const invalid = await httpPost('/api/chat', input, { withStatus: true });
      assert('非对象请求体返回400: ' + JSON.stringify(input), invalid.status === 400);
    }
    const oversized = await httpPost('/api/auth/login', null, { raw: 'x'.repeat(10 * 1024 * 1024 + 1), withStatus: true });
    assert('超限请求体返回413而非连接重置', oversized.status === 413);
    const afterInvalidBody = await httpGet('/health');
    assert('非法及超限请求后服务仍健康', afterInvalidBody.status === 'ok');
    // 公开接口：欢迎语无需登录
    const welcomeRes = await httpGet('/api/welcome', { withStatus: true });
    assert('公开接口 GET /api/welcome 无需登录', welcomeRes.status === 200 && !!welcomeRes.data.welcomeMessage, JSON.stringify(welcomeRes));

    const unknownWelcome = await httpGet('/api/welcome?t=missing-tenant', { withStatus: true });
    assert('未知租户欢迎语返回404而不回落默认租户', unknownWelcome.status === 404);
    const unknownChat = await httpPost('/api/chat', { tenantKey: 'missing-tenant', message: '不能写入默认租户' }, { withStatus: true });
    assert('未知body租户聊天返回404', unknownChat.status === 404);
    const unknownQueryChat = await httpPost('/api/chat?t=missing-tenant', { message: '不能写入默认租户' }, { withStatus: true });
    assert('未知query租户聊天返回404', unknownQueryChat.status === 404);

    // 未登录访问管理接口应 401
    const kbUnauth = await httpGet('/api/knowledge', { withStatus: true });
    assert('未登录 GET /api/knowledge 返回 401', kbUnauth.status === 401, JSON.stringify(kbUnauth));
    const statsUnauth = await httpGet('/api/stats', { withStatus: true });
    assert('未登录 GET /api/stats 返回 401', statsUnauth.status === 401);
    const settingsUnauth = await httpGet('/api/settings', { withStatus: true });
    assert('未登录 GET /api/settings 返回 401', settingsUnauth.status === 401);

    // 登录失败
    const badLogin = await httpPost('/api/auth/login', { username: 'admin', password: 'wrong' }, { withStatus: true });
    assert('错误密码登录返回 401', badLogin.status === 401, JSON.stringify(badLogin));

    // 登录成功
    const login = await httpPost('/api/auth/login', { username: 'admin', password: 'admin123' }, { withStatus: true });
    assert('正确凭据登录返回 200', login.status === 200, JSON.stringify(login));
    assert('登录返回 token', typeof login.data.token === 'string' && login.data.token.length > 20, JSON.stringify(login.data));
    adminToken = login.data.token;

    // 独立未知账号验证限速，不污染后续租户测试。
    for (let i = 0; i < 5; i++) {
      const bad = await httpPost('/api/auth/login', { username: 'login_limit_probe', password: 'wrong' }, { withStatus: true });
      assert(`独立账号第${i + 1}次失败仍返回401`, bad.status === 401);
    }
    const blockedLogin = await httpPost('/api/auth/login', { username: 'login_limit_probe', password: 'wrong' }, { withStatus: true });
    assert('独立账号第6次失败返回429', blockedLogin.status === 429);
    assert('限速返回Retry-After秒数', Number(blockedLogin.headers['retry-after']) > 0);
    const beforeReset = [];
    for (let i = 0; i < 4; i++) beforeReset.push(await httpPost('/api/auth/login', { username: 'admin', password: 'wrong' }, { withStatus: true }));
    assert('另一账号限速不影响管理员4次失败尝试', beforeReset.every(r => r.status === 401));
    const resetLogin = await httpPost('/api/auth/login', { username: 'admin', password: 'admin123' }, { withStatus: true });
    assert('阈值前正确登录成功并清除计数', resetLogin.status === 200);
    const afterReset = [];
    for (let i = 0; i < 4; i++) afterReset.push(await httpPost('/api/auth/login', { username: 'admin', password: 'wrong' }, { withStatus: true }));
    assert('成功登录后重新失败4次仍返回401', afterReset.every(r => r.status === 401));
    const clearProbe = await httpPost('/api/auth/login', { username: 'admin', password: 'admin123' }, { withStatus: true });
    assert('限速验证后管理员仍能登录', clearProbe.status === 200);

    const invalidKeyConversations = await httpGet('/api/conversations', { token: adminToken });
    assert('未知租户聊天未创建默认租户会话', invalidKeyConversations.conversations.length === 0);

    // 带 token 访问管理接口应成功
    const kbAuthed = await httpGet('/api/knowledge', { token: adminToken, withStatus: true });
    assert('带 token GET /api/knowledge 返回 200', kbAuthed.status === 200, JSON.stringify(kbAuthed));
    const settingsAuthed = await httpGet('/api/settings', { token: adminToken, withStatus: true });
    assert('带 token GET /api/settings 返回完整设置', settingsAuthed.status === 200 && !!settingsAuthed.data.settings.llm, JSON.stringify(settingsAuthed).slice(0, 200));

    console.log('【1. 健康检查】');
    const health = await httpGet('/health');
    assert('GET /health 返回 ok', health.status === 'ok', JSON.stringify(health));

    // ---- 2. API 信息 ----
    console.log('\n【2. API 信息】');
    const info = await httpGet('/api/info');
    assert('GET /api/info 返回产品名', info.name === 'AI 智能客服系统', JSON.stringify(info));

    // ---- 3. 知识库 CRUD ----
    console.log('\n【3. 知识库 CRUD】');
    const kbEmpty = await httpGet('/api/knowledge', { token: adminToken });
    assert('初始知识库为空数组', Array.isArray(kbEmpty.knowledge) && kbEmpty.knowledge.length === 0);

    const kbCreate = await httpPost('/api/knowledge', {
      title: '退款政策',
      content: '商品签收后7天内可申请退款，退款将原路返回支付账户。',
      category: '售后',
      tags: ['退款', '售后', '政策'],
    }, { token: adminToken });
    assert('POST /api/knowledge 创建成功', kbCreate.knowledge && kbCreate.knowledge.id, JSON.stringify(kbCreate));
    const kbId = kbCreate.knowledge.id;

    const kbList = await httpGet('/api/knowledge', { token: adminToken });
    assert('知识库列表含 1 条', kbList.knowledge.length === 1, `实际 ${kbList.knowledge.length}`);

    const kbUpdate = await httpPut('/api/knowledge/' + kbId, {
      title: '退款政策（更新版）',
      content: '商品签收后7天内可申请退款，15天内可换货。',
      category: '售后',
      tags: ['退款', '换货'],
    }, { token: adminToken });
    assert('PUT /api/knowledge 更新成功', kbUpdate.knowledge && kbUpdate.knowledge.title === '退款政策（更新版）', JSON.stringify(kbUpdate));

    const kbDelete = await httpDelete('/api/knowledge/' + kbId, { token: adminToken });
    assert('DELETE /api/knowledge 删除成功', kbDelete.success === true, JSON.stringify(kbDelete));

    const kbList2 = await httpGet('/api/knowledge', { token: adminToken });
    assert('删除后知识库为空', kbList2.knowledge.length === 0);

    // 重新添加一条供后续测试
    await httpPost('/api/knowledge', {
      title: '发货时间',
      content: '订单确认后24小时内发货，偏远地区48小时内发货。',
      category: '物流',
      tags: ['发货', '物流'],
    }, { token: adminToken });

    // ---- 4. 话术 CRUD ----
    console.log('\n【4. 话术 CRUD】');
    const scrList = await httpGet('/api/scripts', { token: adminToken });
    assert('GET /api/scripts 返回数组', Array.isArray(scrList.scripts));
    assert('预置话术已加载（欢迎语/结束语）', scrList.scripts.length >= 2, `实际 ${scrList.scripts.length}`);

    const scrCreate = await httpPost('/api/scripts', {
      title: '优惠活动话术',
      content: '亲，我们目前有满200减30的优惠活动，现在下单非常划算哦！',
      scene: '营销',
    }, { token: adminToken });
    assert('POST /api/scripts 创建成功', scrCreate.script && scrCreate.script.id, JSON.stringify(scrCreate));
    const scrId = scrCreate.script.id;

    const scrUpdate = await httpPut('/api/scripts/' + scrId, {
      title: '优惠活动话术（更新）',
      content: '亲，满200减30，满500减80，多买多减！',
      scene: '营销',
    }, { token: adminToken });
    assert('PUT /api/scripts 更新成功', scrUpdate.script && scrUpdate.script.title === '优惠活动话术（更新）');

    const scrDelete = await httpDelete('/api/scripts/' + scrId, { token: adminToken });
    assert('DELETE /api/scripts 删除成功', scrDelete.success === true);

    // ---- 5. 设置 ----
    console.log('\n【5. 设置】');
    const settings = await httpGet('/api/settings', { token: adminToken });
    assert('GET /api/settings 返回设置', settings.settings && settings.settings.llm, JSON.stringify(settings).slice(0, 200));
    assert('默认 LLM baseUrl 为硅基流动', settings.settings.llm.baseUrl === 'https://api.siliconflow.cn/v1');
    assert('默认 LLM 模型为 Qwen3-8B（免费）', settings.settings.llm.model === 'Qwen/Qwen3-8B');
    assert('默认欢迎语存在', !!settings.settings.welcomeMessage);

    const settingsUpdate = await httpPut('/api/settings', {
      welcomeMessage: '您好，欢迎咨询，请问有什么可以帮您？',
      knowledgeThreshold: 2,
      autoTransfer: {
        enabled: true,
        keywords: ['人工', '投诉', '律师'],
        reply: '正在为您转接人工客服...',
      },
    }, { token: adminToken });
    assert('PUT /api/settings 更新成功', settingsUpdate.settings && settingsUpdate.settings.welcomeMessage === '您好，欢迎咨询，请问有什么可以帮您？');

    const settingsReload = await httpGet('/api/settings', { token: adminToken });
    assert('设置持久化生效（阈值=2）', settingsReload.settings.knowledgeThreshold === 2);

    // ---- 6. 统计 ----
    console.log('\n【6. 统计】');
    const stats = await httpGet('/api/stats', { token: adminToken });
    assert('GET /api/stats 返回概览', stats.overview && typeof stats.overview.totalConversations === 'number');
    assert('统计含知识条目数', stats.overview.totalKnowledgeItems >= 1, JSON.stringify(stats.overview));
    assert('统计含话术数', stats.overview.totalScripts >= 2);

    // ---- 7. 对话接口（无真实 LLM key，验证错误处理与 plumbing）----
    console.log('\n【7. 对话接口】');
    const chatNoMsg = await httpPost('/api/chat', { message: '' });
    assert('空消息返回 400 错误', chatNoMsg.error && chatNoMsg.error.includes('message'), JSON.stringify(chatNoMsg));

    const chatResp = await httpPost('/api/chat', {
      message: '你们的退款政策是什么？',
      customerName: '测试用户',
      channel: 'web',
    });
    assert('对话接口返回 conversationId', chatResp.conversationId, JSON.stringify(chatResp).slice(0, 300));
    assert('对话接口返回 reply 字段', chatResp.reply != null, JSON.stringify(chatResp).slice(0, 300));
    assert('对话接口返回 transferred 字段', typeof chatResp.transferred === 'boolean');
    assert('对话接口返回 error 字段', 'error' in chatResp);
    // 无真实 key 时 error 字段应为错误信息，reply 为错误文本
    // 有真实 key 时 error 为 null
    assert('LLM 调用错误被优雅处理（error 字段有值或 reply 有值）', chatResp.error != null || chatResp.reply != null);

    const convId = chatResp.conversationId;

    const convDetail = await httpGet('/api/chat/' + convId, { token: adminToken });
    assert('获取会话详情成功', convDetail.conversationId === convId, JSON.stringify(convDetail).slice(0, 200));
    assert('会话含用户消息', convDetail.messages.some(m => m.role === 'user' && m.content.includes('退款')));
    assert('会话含客服回复', convDetail.messages.some(m => m.role === 'assistant'));

    // 多轮对话
    const chat2 = await httpPost('/api/chat', {
      conversationId: convId,
      message: '那多久能到账？',
      customerName: '测试用户',
      channel: 'web',
    });
    assert('多轮对话（带 conversationId）返回新回复', chat2.conversationId === convId && chat2.reply != null, JSON.stringify(chat2).slice(0, 200));

    const convDetail2 = await httpGet('/api/chat/' + convId, { token: adminToken });
    assert('多轮对话后消息数增加', convDetail2.messages.length > convDetail.messages.length, `原 ${convDetail.messages.length} → 新 ${convDetail2.messages.length}`);

    // ---- 8. 会话列表 ----
    console.log('\n【8. 会话列表】');
    const convList = await httpGet('/api/conversations', { token: adminToken });
    assert('GET /api/conversations 返回列表', Array.isArray(convList.conversations) && convList.conversations.length >= 1);
    assert('会话列表含摘要字段', convList.conversations[0].customerName === '测试用户');

    // ---- 9. 面板与组件 ----
    console.log('\n【9. 面板与组件】');
    const panelRes = await new Promise((resolve) => {
      http.get(`${BASE}/panel`, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      });
    });
    assert('管理面板可访问', panelRes.status === 200 && panelRes.body.includes('AI 智能客服系统'));

    const chatRes = await new Promise((resolve) => {
      http.get(`${BASE}/chat`, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      });
    });
    assert('聊天组件可访问', chatRes.status === 200 && chatRes.body.includes('智能客服'));

    // ---- 10. 不存在的接口 ----
    console.log('\n【10. 路由】');
    const notFound = await httpGet('/api/nonexistent');
    assert('未知接口返回 404', notFound.error && notFound.error.includes('不存在'), JSON.stringify(notFound));

    console.log('\n【11. 多租户隔离】');
    const beforeCollision = await httpGet('/api/tenants', { token: adminToken });
    const collisionTenant = await httpPost('/api/tenants', {
      name: '管理员同名租户', username: ' admin ', password: 'collisionPass123',
    }, { token: adminToken, withStatus: true });
    assert('拒绝创建与管理员同名的租户（包含首尾空白）', collisionTenant.status === 400);
    const afterCollision = await httpGet('/api/tenants', { token: adminToken });
    assert('拒绝同名租户后租户注册表未改变', JSON.stringify(beforeCollision.tenants) === JSON.stringify(afterCollision.tenants));
    // 管理员创建租户A
    const tenantAResp = await httpPost('/api/tenants', {
      name: '测试租户A',
      username: 'tenant_a',
      password: 'passA123',
    }, { token: adminToken, withStatus: true });
    assert('管理员创建租户A返回 201', tenantAResp.status === 201, JSON.stringify(tenantAResp).slice(0, 300));
    const tenantA = tenantAResp.data.tenant;
    assert('租户A返回租户 Key', !!tenantA && !!tenantA.key, JSON.stringify(tenantA));

    // 管理员创建租户B
    const tenantBResp = await httpPost('/api/tenants', {
      name: '测试租户B',
      username: 'tenant_b',
      password: 'passB123',
    }, { token: adminToken, withStatus: true });
    assert('管理员创建租户B返回 201', tenantBResp.status === 201, JSON.stringify(tenantBResp).slice(0, 200));
    const tenantB = tenantBResp.data.tenant;

    // 租户A登录
    const loginA = await httpPost('/api/auth/login', { username: 'tenant_a', password: 'passA123' }, { withStatus: true });
    assert('租户A登录成功且角色为 tenant', loginA.status === 200 && loginA.data.role === 'tenant', JSON.stringify(loginA.data).slice(0, 200));
    assert('租户A登录返回租户ID', loginA.data.tenantId === tenantA.id, JSON.stringify(loginA.data).slice(0, 200));
    const tenantAToken = loginA.data.token;

    // 租户B登录
    const loginB = await httpPost('/api/auth/login', { username: 'tenant_b', password: 'passB123' }, { withStatus: true });
    assert('租户B登录成功', loginB.status === 200 && loginB.data.role === 'tenant');
    const tenantBToken = loginB.data.token;

    // 管理员配置本地测试上游；租户不能重定向请求并带出服务端环境凭据。
    const safeLlmSetup = await httpPut('/api/settings?t=' + encodeURIComponent(tenantA.key), {
      llm: { baseUrl: safeLlm.baseUrl, apiKeyEnv: 'SILICONFLOW_KEY' },
    }, { token: adminToken, withStatus: true });
    assert('管理员可配置租户LLM上游', safeLlmSetup.status === 200);
    const tenantRouteAttempt = await httpPut('/api/settings', {
      llm: { baseUrl: tenantCallback.baseUrl, apiKeyEnv: 'SILICONFLOW_KEY' },
    }, { token: tenantAToken, withStatus: true });
    assert('租户不能修改LLM上游和密钥环境变量', tenantRouteAttempt.status === 403);
    const tenantSettingsAfterAttempt = await httpGet('/api/settings', { token: tenantAToken, withStatus: true });
    assert('拒绝后LLM上游配置保持不变', tenantSettingsAfterAttempt.status === 200 && tenantSettingsAfterAttempt.data.settings.llm.baseUrl === safeLlm.baseUrl && tenantSettingsAfterAttempt.data.settings.llm.apiKeyEnv === 'SILICONFLOW_KEY');
    const safeProbeChat = await httpPost('/api/chat', { tenantKey: tenantA.key, message: '一个没有知识库匹配的随机测试问题' }, { withStatus: true });
    assert('拒绝重定向后正常聊天仍可调用原上游', safeProbeChat.status === 200 && safeLlm.hits > 0);
    assert('租户尝试未将测试凭据发送到回调地址', tenantCallback.hits === 0 && safeLlm.authorization === 'Bearer sk-smoke-test-not-real');

    // 租户A添加知识
    const kbA = await httpPost('/api/knowledge', {
      title: 'A租户专属知识',
      content: '这是A租户的私有内容',
    }, { token: tenantAToken, withStatus: true });
    assert('租户A添加知识成功', kbA.status === 201, JSON.stringify(kbA).slice(0, 200));
    const kbAId = kbA.data.knowledge.id;

    // 租户B添加知识
    const kbB = await httpPost('/api/knowledge', {
      title: 'B租户专属知识',
      content: '这是B租户的私有内容',
    }, { token: tenantBToken, withStatus: true });
    assert('租户B添加知识成功', kbB.status === 201, JSON.stringify(kbB).slice(0, 200));
    const kbBId = kbB.data.knowledge.id;

    // 租户A看自己的知识库：只看到 A 的，看不到 B 的
    const listA = await httpGet('/api/knowledge', { token: tenantAToken, withStatus: true });
    assert('租户A知识库只含自己的条目', listA.status === 200 && listA.data.knowledge.length === 1 && listA.data.knowledge[0].id === kbAId, JSON.stringify(listA.data.knowledge).slice(0, 200));

    // 租户导入导出严格隔离：即使恶意附加 ?t=<其他租户key>，也只能操作自己的知识库
    const tenantImport = await httpPost('/api/knowledge/import?t=' + tenantB.key, {
      items: [{ title: 'A批量导入隔离测试', content: '仅属于A租户' }],
    }, { token: tenantAToken, withStatus: true });
    assert('租户批量导入 201', tenantImport.status === 201 && tenantImport.data.imported === 1, JSON.stringify(tenantImport));
    const listBAfterImport = await httpGet('/api/knowledge', { token: tenantBToken, withStatus: true });
    assert('租户A导入未污染租户B知识库', listBAfterImport.data.knowledge.length === 1 && listBAfterImport.data.knowledge[0].id === kbBId, JSON.stringify(listBAfterImport));

    const expRes = await new Promise((resolve, reject) => {
      const req = http.get(`${BASE}/api/knowledge/export?format=json&t=${encodeURIComponent(tenantB.key)}`, { headers: { Authorization: 'Bearer ' + tenantAToken } }, (res) => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          let data = null;
          try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
          resolve({ status: res.statusCode, data });
        });
      });
      req.on('error', reject);
    });
    assert('租户导出忽略越权 ?t= 只含自身知识', expRes.status === 200 && Array.isArray(expRes.data) && expRes.data.some(k => k.title === 'A租户专属知识') && !expRes.data.some(k => k.title === 'B租户专属知识'), JSON.stringify(expRes).slice(0, 200));

    // 租户B看自己的知识库：只看到 B 的
    const listB = await httpGet('/api/knowledge', { token: tenantBToken, withStatus: true });
    assert('租户B知识库只含自己的条目', listB.status === 200 && listB.data.knowledge.length === 1 && listB.data.knowledge[0].id === kbBId, JSON.stringify(listB.data.knowledge).slice(0, 200));

    // 跨租户访问：租户A尝试访问租户B的知识 → 404
    const crossA = await httpPut('/api/knowledge/' + kbBId, { title: '越权修改' }, { token: tenantAToken, withStatus: true });
    assert('租户A无法修改租户B的知识（404）', crossA.status === 404, JSON.stringify(crossA).slice(0, 200));

    const crossDelA = await httpDelete('/api/knowledge/' + kbBId, { token: tenantAToken, withStatus: true });
    assert('租户A无法删除租户B的知识（404）', crossDelA.status === 404, JSON.stringify(crossDelA).slice(0, 200));

    // 租户不能访问租户管理接口
    const tenantListByTenant = await httpGet('/api/tenants', { token: tenantAToken, withStatus: true });
    assert('租户访问租户管理接口被拒（403）', tenantListByTenant.status === 403, JSON.stringify(tenantListByTenant).slice(0, 200));

    // 聊天组件按 tenantKey 隔离：租户A的对话只进 A 的会话
    const chatA = await httpPost('/api/chat', { message: 'A的咨询', tenantKey: tenantA.key }, { withStatus: true });
    assert('聊天接口按 tenantKey 绑定租户A', chatA.status === 200, JSON.stringify(chatA).slice(0, 200));

    // 租户A的会话列表包含该会话
    const convA = await httpGet('/api/conversations', { token: tenantAToken, withStatus: true });
    assert('租户A会话列表含 A 的会话', convA.status === 200 && convA.data.conversations.some(c => c.conversationId === chatA.data.conversationId), JSON.stringify(convA.data.conversations).slice(0, 200));

    // 租户B的会话列表看不到 A 的会话
    const convB = await httpGet('/api/conversations', { token: tenantBToken, withStatus: true });
    assert('租户B看不到租户A的会话（隔离）', convB.status === 200 && !convB.data.conversations.some(c => c.conversationId === chatA.data.conversationId), JSON.stringify(convB.data.conversations).slice(0, 200));

    // 租户访问自己的会话详情
    const detailA = await httpGet('/api/chat/' + chatA.data.conversationId, { token: tenantAToken, withStatus: true });
    assert('租户A可查看自己的会话详情', detailA.status === 200, JSON.stringify(detailA).slice(0, 200));

    // 管理员租户列表
    const tenantList = await httpGet('/api/tenants', { token: adminToken, withStatus: true });
    assert('管理员可查看租户列表', tenantList.status === 200 && tenantList.data.tenants.length >= 3, JSON.stringify(tenantList.data.tenants).slice(0, 300));

    // 租户改密
    const pwChange = await httpPost('/api/auth/password', { oldPassword: 'passA123', newPassword: 'newPassA456' }, { token: tenantAToken, withStatus: true });
    assert('租户A修改密码成功', pwChange.status === 200, JSON.stringify(pwChange).slice(0, 200));
    const revokedA = await httpGet('/api/knowledge', { token: tenantAToken, withStatus: true });
    assert('租户改密撤销旧token', revokedA.status === 401);
    const unaffectedB = await httpGet('/api/knowledge', { token: tenantBToken, withStatus: true });
    assert('租户A改密不影响租户B会话', unaffectedB.status === 200);

    // 用新密码登录
    const loginANew = await httpPost('/api/auth/login', { username: 'tenant_a', password: 'newPassA456' }, { withStatus: true });
    assert('租户A用新密码登录成功', loginANew.status === 200, JSON.stringify(loginANew).slice(0, 200));

    const resetA = await httpPost('/api/tenants/' + tenantA.id + '/password', { newPassword: 'resetPassA789' }, { token: adminToken, withStatus: true });
    assert('管理员重置租户A密码成功', resetA.status === 200);
    const resetRevokedA = await httpGet('/api/knowledge', { token: loginANew.data.token, withStatus: true });
    assert('管理员重置撤销租户旧token', resetRevokedA.status === 401);
    const loginAReset = await httpPost('/api/auth/login', { username: 'tenant_a', password: 'resetPassA789' }, { withStatus: true });
    assert('租户可使用重置密码重新登录', loginAReset.status === 200);

    // 删除租户B
    const delTenantB = await httpDelete('/api/tenants/' + tenantB.id, { token: adminToken, withStatus: true });
    assert('管理员删除租户B成功', delTenantB.status === 200, JSON.stringify(delTenantB).slice(0, 200));
    const deletedB = await httpGet('/api/knowledge', { token: tenantBToken, withStatus: true });
    assert('删除租户撤销旧token', deletedB.status === 401);

    console.log('\n【12. 配额与限流】');
    // 创建免费版租户C
    const tenantCResp = await httpPost('/api/tenants', {
      name: '测试租户C',
      username: 'tenant_c',
      password: 'passC123',
      plan: 'free',
    }, { token: adminToken, withStatus: true });
    assert('创建免费版租户C返回 201', tenantCResp.status === 201, JSON.stringify(tenantCResp).slice(0, 300));
    const tenantC = tenantCResp.data.tenant;
    assert('租户C套餐为 free', tenantC.plan === 'free', JSON.stringify(tenantC).slice(0, 200));

    // 租户C登录
    const loginC = await httpPost('/api/auth/login', { username: 'tenant_c', password: 'passC123' }, { withStatus: true });
    assert('租户C登录成功', loginC.status === 200);
    const tenantCToken = loginC.data.token;

    // 租户列表包含套餐字段
    const tenantList2 = await httpGet('/api/tenants', { token: adminToken, withStatus: true });
    const tenantCInList = (tenantList2.data.tenants || []).find((t) => t.id === tenantC.id);
    assert('租户列表含套餐字段', tenantCInList && tenantCInList.plan === 'free', JSON.stringify(tenantCInList).slice(0, 200));

    // 预置租户C的用量：本月已用 100 会话（免费版上限）
    const usageFile = path.join(tempDataDir, 'tenants', tenantC.id, 'usage.json');
    fs.writeFileSync(usageFile, JSON.stringify({
      month: new Date().toISOString().slice(0, 7),
      conversations: 100,
      messages: 200,
    }, null, 2), 'utf8');

    // 租户C新建会话应被配额拦截（429）
    const quotaHit = await httpPost('/api/chat', { message: '触发配额', tenantKey: tenantC.key }, { withStatus: true });
    assert('免费版超额新建会话返回 429', quotaHit.status === 429, JSON.stringify(quotaHit).slice(0, 200));
    assert('429 提示升级套餐', quotaHit.data.error && quotaHit.data.error.includes('上限'), JSON.stringify(quotaHit).slice(0, 200));

    // 管理员修改租户C套餐为专业版
    const planChange = await httpPut('/api/tenants/' + tenantC.id + '/plan', { plan: 'pro' }, { token: adminToken, withStatus: true });
    assert('管理员修改租户C套餐为 pro 成功', planChange.status === 200, JSON.stringify(planChange).slice(0, 200));

    // 改套餐后租户C新建会话应成功（专业版 5000 上限）
    const afterUpgrade = await httpPost('/api/chat', { message: '升级后咨询', tenantKey: tenantC.key }, { withStatus: true });
    assert('升级专业版后新建会话成功', afterUpgrade.status === 200, JSON.stringify(afterUpgrade).slice(0, 200));

    // 无效套餐应被拒
    const badPlan = await httpPut('/api/tenants/' + tenantC.id + '/plan', { plan: 'invalid' }, { token: adminToken, withStatus: true });
    assert('无效套餐返回 400', badPlan.status === 400, JSON.stringify(badPlan).slice(0, 200));

    // 租户不能改自己套餐（403）
    const tenantChangePlan = await httpPut('/api/tenants/' + tenantC.id + '/plan', { plan: 'team' }, { token: tenantCToken, withStatus: true });
    assert('租户改套餐被拒（403）', tenantChangePlan.status === 403, JSON.stringify(tenantChangePlan).slice(0, 200));

    console.log('\n【13. 数据备份】');
    // 管理员查看备份状态
    const backupStatus = await httpGet('/api/backup/status', { token: adminToken, withStatus: true });
    assert('管理员获取备份状态成功', backupStatus.status === 200, JSON.stringify(backupStatus).slice(0, 200));
    assert('备份状态含间隔与保留策略', backupStatus.data.intervalHours != null && backupStatus.data.retentionDays != null, JSON.stringify(backupStatus.data).slice(0, 200));

    // 管理员手动触发备份
    const backupRun = await httpPost('/api/backup', null, { token: adminToken, withStatus: true });
    assert('管理员手动触发备份成功', backupRun.status === 200 && backupRun.data.ok === true, JSON.stringify(backupRun).slice(0, 300));
    assert('备份返回路径', !!backupRun.data.path, JSON.stringify(backupRun.data).slice(0, 200));

    // 验证备份文件实际存在
    const backupPath = backupRun.data.path;
    const backupExists = backupPath && fs.existsSync(backupPath);
    assert('备份目录实际存在', backupExists, backupPath || '无路径');

    // 备份内容包含租户数据
    if (backupExists) {
      const tenantsFile = path.join(backupPath, 'tenants.json');
      const tenantsExists = fs.existsSync(tenantsFile);
      assert('备份含租户注册表 tenants.json', tenantsExists, backupPath);
      if (tenantsExists) {
        const tenantsData = JSON.parse(fs.readFileSync(tenantsFile, 'utf8'));
        assert('备份的租户注册表含数据', Array.isArray(tenantsData) && tenantsData.length >= 1, JSON.stringify(tenantsData).slice(0, 200));
      }
    }

    // 备份列表
    const backupList = await httpGet('/api/backup/list', { token: adminToken, withStatus: true });
    assert('管理员获取备份列表成功', backupList.status === 200, JSON.stringify(backupList).slice(0, 200));
    assert('备份列表含刚创建的备份', backupList.data.backups && backupList.data.backups.length >= 1, JSON.stringify(backupList.data.backups).slice(0, 200));

    // 租户不能访问备份接口（403）
    const tenantBackup = await httpGet('/api/backup/status', { token: loginAReset.data.token, withStatus: true });
    assert('租户访问备份接口被拒（403）', tenantBackup.status === 403, JSON.stringify(tenantBackup).slice(0, 200));

    // 未登录不能访问备份接口（401）
    const noAuthBackup = await httpGet('/api/backup/status', { withStatus: true });
    assert('未登录访问备份接口返回 401', noAuthBackup.status === 401, JSON.stringify(noAuthBackup).slice(0, 200));

    // ---- 新增：HEAD 支持、知识库批量导入导出与租户隔离 ----
    console.log('\n【12. 知识库导入导出与 HEAD 探活】');
    const headHome = await new Promise((resolve, reject) => {
      const req = http.request(`${BASE}/`, { method: 'HEAD' }, (res) => {
        let bytes = 0;
        res.on('data', c => { bytes += c.length; });
        res.on('end', () => resolve({ status: res.statusCode, bytes, contentType: res.headers['content-type'] || '' }));
      });
      req.on('error', reject);
      req.end();
    });
    assert('HEAD / 返回 200 且不发送响应体', headHome.status === 200 && headHome.bytes === 0, JSON.stringify(headHome));
    const headHealth = await new Promise((resolve, reject) => {
      const req = http.request(`${BASE}/health`, { method: 'HEAD' }, (res) => {
        let bytes = 0;
        res.on('data', c => { bytes += c.length; });
        res.on('end', () => resolve({ status: res.statusCode, bytes }));
      });
      req.on('error', reject);
      req.end();
    });
    assert('HEAD /health 返回 200 且无响应体', headHealth.status === 200 && headHealth.bytes === 0, JSON.stringify(headHealth));

    const unauthImport = await httpPost('/api/knowledge/import', { items: [{ title: 'x', content: 'y' }] }, { withStatus: true });
    assert('未登录导入知识被拒 401', unauthImport.status === 401, JSON.stringify(unauthImport));

    const badImport = await httpPost('/api/knowledge/import', {
      items: [{ title: '合法条目A', content: '正文A' }, { title: '', content: '缺标题' }],
    }, { token: adminToken, withStatus: true });
    assert('批量导入含空标题整批拒绝 400', badImport.status === 400 && /第 2 条/.test(badImport.data.error || ''), JSON.stringify(badImport));

    const csvPayload = '\uFEFF标题,内容,分类,标签\r\n"运费说明,偏远除外","满 99 元包邮，新疆西藏补差价",配送,"运费,包邮"\r\n发票政策,支持开具电子普通发票,财务,"发票"';
    const csvImport = await httpPost('/api/knowledge/import', { format: 'csv', data: csvPayload }, { token: adminToken, withStatus: true });
    assert('CSV 批量导入成功写入 2 条', csvImport.status === 201 && csvImport.data.imported === 2, JSON.stringify(csvImport));

    const exportCsvRes = await new Promise((resolve, reject) => {
      const req = http.get(`${BASE}/api/knowledge/export?format=csv`, { headers: { Authorization: 'Bearer ' + adminToken } }, (res) => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8'), type: res.headers['content-type'], disp: res.headers['content-disposition'] }));
      });
      req.on('error', reject);
    });
    assert('导出 CSV 返回 200 且带 BOM 与附件头', exportCsvRes.status === 200 && exportCsvRes.text.charCodeAt(0) === 0xfeff && /attachment/.test(exportCsvRes.disp || ''), JSON.stringify(exportCsvRes).slice(0, 200));
    assert('导出的 CSV 含刚导入的运费条目', exportCsvRes.text.includes('运费说明'), exportCsvRes.text.slice(0, 200));

    const exportJsonRes = await new Promise((resolve, reject) => {
      const req = http.get(`${BASE}/api/knowledge/export?format=json`, { headers: { Authorization: 'Bearer ' + adminToken } }, (res) => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          try { resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }); }
          catch (e) { resolve({ status: res.statusCode, data: null }); }
        });
      });
      req.on('error', reject);
    });
    assert('导出 JSON 返回数组且只含本租户数据', exportJsonRes.status === 200 && Array.isArray(exportJsonRes.data) && exportJsonRes.data.some(k => k.title === '发票政策'), JSON.stringify(exportJsonRes).slice(0, 200));

    const badFormat = await httpGet('/api/knowledge/export?format=xml', { token: adminToken, withStatus: true });
    assert('未知导出格式返回 400', badFormat.status === 400);

  } catch (err) {
    failed++;
    failures.push('异常：' + err.message);
    console.log(`\n  ✗ 测试异常：${err.message}`);
    console.log(err.stack);
  } finally {
    console.log(`\n=== 测试结果：${passed} 通过, ${failed} 失败 ===`);
    if (failed > 0) {
      console.log('失败项：');
      failures.forEach(f => console.log('  - ' + f));
    }

    child.kill('SIGTERM');
    // 等待子进程退出后清理项目内的测试目录，避免 process.exit 跳过定时器。
    await new Promise(resolve => child.exitCode !== null || child.signalCode !== null ? resolve() : child.once('exit', resolve));
    for (const mock of [safeLlm, tenantCallback]) {
      mock.server.closeAllConnections();
      await new Promise(resolve => mock.server.close(resolve));
    }
    fs.rmSync(tempDataDir, { recursive: true, force: true });

    process.exit(failed > 0 ? 1 : 0);
  }
}

main();
