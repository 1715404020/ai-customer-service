'use strict';

/**
 * AI 智能客服系统 - 主服务
 * 零依赖，基于 Node.js 内置模块
 * 功能：对话接口、多租户管理 API、嵌入式聊天组件、管理面板
 *
 * 多租户设计：
 * - 超级管理员（admin）：管理租户，可切换任意租户查看数据
 * - 租户账号（tenant）：只能访问自己租户的数据，租户间完全隔离
 * - 聊天组件通过 ?t=<租户Key> 绑定租户，默认落到 default 租户
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const store = require('./store');
const engine = require('./engine');
const auth = require('./auth');
const backup = require('./backup');
const knowledgeIo = require('./knowledge-io');

const DEFAULT_PORT = 8790;
const DEFAULT_HOST = '127.0.0.1';

// 套餐定义：会话月配额 + 每分钟消息限流（保护共享 LLM 额度）
const PLANS = {
  free: { name: '免费版', maxConversationsPerMonth: 100, messagesPerMinute: 30 },
  pro: { name: '专业版', maxConversationsPerMonth: 5000, messagesPerMinute: 120 },
  team: { name: '团队版', maxConversationsPerMonth: Infinity, messagesPerMinute: 600 },
};
const DEFAULT_PLAN = 'free';

const PORT = parseInt(process.env.ACS_PORT || String(DEFAULT_PORT), 10);
const HOST = process.env.ACS_HOST || DEFAULT_HOST;

// ---------- 工具函数 ----------

function sendJson(response, statusCode, data) {
  const body = JSON.stringify(data);
  response.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(body);
}

function sendDownload(response, statusCode, contentType, filename, content) {
  const buf = Buffer.from(content, 'utf8');
  response.writeHead(statusCode, {
    'Content-Type': contentType,
    'Content-Disposition': `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    'Content-Length': buf.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(buf);
}

function sendError(response, statusCode, message) {
  sendJson(response, statusCode, { error: message });
}

const { readBody } = require('./request-body');

function genId(prefix) {
  return prefix + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
}

function genTenantKey() {
  return 't_' + Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);
}

// 滑动窗口限流器：tenantId -> { windowStart, count }
const rateWindows = new Map();

function checkRateLimit(tenantId, limitPerMinute) {
  if (!limitPerMinute || limitPerMinute <= 0) return true;
  const now = Date.now();
  const windowMs = 60 * 1000;
  let win = rateWindows.get(tenantId);
  if (!win || now - win.windowStart >= windowMs) {
    win = { windowStart: now, count: 0 };
    rateWindows.set(tenantId, win);
  }
  win.count += 1;
  return win.count <= limitPerMinute;
}

/**
 * 鉴权校验：管理类接口必须携带有效令牌
 * 校验通过返回会话对象，否则返回 null 并已写好 401 响应
 */
function requireAuth(request, response) {
  const session = auth.getSession(request);
  if (session) return session;
  sendError(response, 401, '未登录或登录已过期');
  return null;
}

function serveStatic(response, filePath, contentType) {
  try {
    if (!fs.existsSync(filePath)) {
      return sendError(response, 404, '文件不存在');
    }
    const raw = fs.readFileSync(filePath);
    response.writeHead(200, {
      'Content-Type': contentType,
      'Access-Control-Allow-Origin': '*',
    });
    response.end(raw);
  } catch (err) {
    sendError(response, 500, '文件读取失败：' + err.message);
  }
}

// ---------- 租户解析 ----------

/**
 * 从租户 Key 解析租户存储实例
 * @param {string} tenantKey 租户 Key（如 t_abc123）
 * @returns {{ tenant?: Object, tenantStore?: Object }} 未找到时返回空对象
 */
function resolveTenantByKey(tenantKey) {
  if (!tenantKey) return {};
  const tenant = store.findTenantByKey(tenantKey);
  if (!tenant) return {};
  return { tenant, tenantStore: store.getTenantStore(tenant.id) };
}

/**
 * 解析管理请求对应的租户存储：
 * - 租户账号 → 自己的租户（不可越权）
 * - 超级管理员 → 可通过 ?t=<key> 指定租户，未指定则默认租户
 */
function resolveTenantStore(request, response) {
  const session = requireAuth(request, response);
  if (!session) return null;

  if (session.role === 'tenant') {
    const tenantStore = store.getTenantStore(session.tenantId);
    return { session, tenant: store.findTenantById(session.tenantId), tenantStore };
  }

  // 管理员：支持 ?t= 切换租户
  const parsedUrl = new URL(request.url, `http://${HOST}:${PORT}`);
  const tenantKey = parsedUrl.searchParams.get('t');
  const resolved = resolveTenantByKey(tenantKey);
  if (tenantKey && !resolved.tenant) {
    sendError(response, 404, '租户不存在');
    return null;
  }
  const tenant = resolved.tenant || store.findTenantById(store.DEFAULT_TENANT_ID);
  return { session, tenant, tenantStore: store.getTenantStore(tenant.id) };
}

// ---------- 对话接口（按租户隔离） ----------

/**
 * POST /api/chat
 * 对话接口：发送用户消息，返回客服回复
 * body: { conversationId?, customerName?, channel?, tenantKey?, message }
 */
async function handleChat(request, response, body) {
  const message = (body.message || '').trim();
  if (!message) return sendError(response, 400, 'message 不能为空');

  // 解析租户：优先 body.tenantKey，其次 ?t=，最后默认租户
  const tenantKey = body.tenantKey || new URL(request.url, `http://${HOST}:${PORT}`).searchParams.get('t');
  const resolved = resolveTenantByKey(tenantKey);
  if (tenantKey && !resolved.tenant) return sendError(response, 404, '租户不存在');
  const tenantStore = resolved.tenantStore || store.getDefaultTenantStore();

  // 确定租户 ID（用于限流与配额）
  const tenantId = resolved.tenant ? resolved.tenant.id : store.DEFAULT_TENANT_ID;
  const tenantPlan = (resolved.tenant && resolved.tenant.plan) || DEFAULT_PLAN;
  const planConfig = PLANS[tenantPlan] || PLANS[DEFAULT_PLAN];

  // 限流：每分钟消息数
  if (!checkRateLimit(tenantId, planConfig.messagesPerMinute)) {
    return sendError(response, 429, '请求过于频繁，请稍后再试');
  }

  // 新会话配额校验（已有会话的多轮对话不重复计数）
  const isNewConv = !body.conversationId || !tenantStore.getConversation(body.conversationId);
  if (isNewConv) {
    const usage = tenantStore.getUsage();
    const monthUsage = usage.month === new Date().toISOString().slice(0, 7) ? usage.conversations : 0;
    if (monthUsage >= planConfig.maxConversationsPerMonth) {
      return sendError(response, 429, `本月会话已达上限（${planConfig.maxConversationsPerMonth}），请升级套餐或联系管理员`);
    }
  }

  let convId = body.conversationId;
  let conv = null;

  if (convId) {
    conv = tenantStore.getConversation(convId);
  }

  if (!conv) {
    conv = engine.createConversation(tenantStore, {
      customerName: body.customerName || '访客',
      channel: body.channel || 'web',
      meta: body.meta || {},
    });
    convId = conv.id;
    tenantStore.recordConversation();
  }

  // 保存用户消息
  tenantStore.appendMessage(convId, {
    role: 'user',
    content: message,
    timestamp: Date.now(),
  });
  tenantStore.recordMessage();

  // 生成回复
  const result = await engine.generateReply(tenantStore, convId, message);

  const replyMessage = {
    role: 'assistant',
    content: result.reply,
    timestamp: Date.now(),
    transferred: result.transferred,
    knowledge: result.knowledge.map((k) => k.id),
  };

  tenantStore.appendMessage(convId, replyMessage);

  // 如果需要转人工，更新会话状态
  if (result.transferred) {
    tenantStore.updateConversation(convId, { status: 'transferred' });
  }

  return sendJson(response, 200, {
    conversationId: convId,
    reply: result.reply,
    transferred: result.transferred,
    knowledge: result.knowledge.map((k) => ({
      id: k.id,
      title: k.title,
    })),
    error: result.error,
  });
}

/**
 * GET /api/chat/:id
 * 获取会话详情（含历史消息）
 */
function handleGetConversation(response, id, tenantStore) {
  const conv = tenantStore.getConversation(id);
  if (!conv) return sendError(response, 404, '会话不存在');
  return sendJson(response, 200, {
    conversationId: conv.id,
    customerName: conv.customerName,
    channel: conv.channel,
    status: conv.status,
    messages: conv.messages,
    createdAt: conv.createdAt,
    updatedAt: conv.updatedAt,
  });
}

// ---------- 管理 API（按租户隔离） ----------

function handleKnowledgeList(response, tenantStore) {
  return sendJson(response, 200, { knowledge: tenantStore.getKnowledge() });
}

/**
 * GET /api/knowledge/export?format=csv|json
 * 导出当前租户全部知识条目（租户账号只能导自己的，管理员支持 ?t= 指定租户）
 */
function handleKnowledgeExport(request, response, tenantStore) {
  const format = (new URL(request.url, `http://${HOST}:${PORT}`).searchParams.get('format') || 'csv').toLowerCase();
  const items = tenantStore.getKnowledge().map((k) => ({
    title: k.title,
    category: k.category || '',
    tags: Array.isArray(k.tags) ? k.tags : [],
    content: k.content,
  }));
  if (format === 'json') {
    return sendDownload(response, 200, 'application/json; charset=utf-8', 'knowledge-export.json', JSON.stringify(items, null, 2));
  }
  if (format !== 'csv') return sendError(response, 400, 'format 只支持 csv 或 json');
  return sendDownload(response, 200, 'text/csv; charset=utf-8', 'knowledge-export.csv', knowledgeIo.toCsv(items));
}

/**
 * POST /api/knowledge/import
 * 批量导入：支持 JSON { items: [...] } 或 { format: 'csv'|'json', data: '...' }
 * 全量预校验通过后才一次性原子写盘，任一条不合法整批拒绝且不产生半导入脏数据。
 */
async function handleKnowledgeImport(request, response, tenantStore) {
  const body = await readBody(request);

  let parsed;
  try {
    parsed = knowledgeIo.parseImportPayload(body);
  } catch (e) {
    return sendError(response, e.statusCode || 400, e.message || '导入格式错误');
  }
  const check = knowledgeIo.validateCandidates(parsed.candidates, genId);
  if (check.error) return sendError(response, 400, check.error);

  const existing = tenantStore.getKnowledge();
  tenantStore.replaceKnowledge(existing.concat(check.valid));
  return sendJson(response, 201, { ok: true, imported: check.valid.length, total: existing.length + check.valid.length });
}

async function handleKnowledgeCreate(request, response, tenantStore) {
  const body = await readBody(request);
  const title = (body.title || '').trim();
  const content = (body.content || '').trim();
  if (!title || !content) return sendError(response, 400, 'title 和 content 不能为空');

  const item = {
    id: genId('kb'),
    title,
    content,
    tags: body.tags || [],
    category: body.category || '',
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  tenantStore.addKnowledge(item);
  return sendJson(response, 201, { knowledge: item });
}

async function handleKnowledgeUpdate(request, response, id, tenantStore) {
  const body = await readBody(request);
  const updated = tenantStore.updateKnowledge(id, {
    title: body.title,
    content: body.content,
    tags: body.tags,
    category: body.category,
  });
  if (!updated) return sendError(response, 404, '知识条目不存在');
  return sendJson(response, 200, { knowledge: updated });
}

function handleKnowledgeDelete(response, id, tenantStore) {
  const ok = tenantStore.deleteKnowledge(id);
  if (!ok) return sendError(response, 404, '知识条目不存在');
  return sendJson(response, 200, { success: true });
}

// ---- 话术 ----

function handleScriptList(response, tenantStore) {
  return sendJson(response, 200, { scripts: tenantStore.getScripts() });
}

async function handleScriptCreate(request, response, tenantStore) {
  const body = await readBody(request);
  const title = (body.title || '').trim();
  const content = (body.content || '').trim();
  if (!title || !content) return sendError(response, 400, 'title 和 content 不能为空');

  const item = {
    id: genId('scr'),
    title,
    content,
    scene: body.scene || '',
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  tenantStore.addScript(item);
  return sendJson(response, 201, { script: item });
}

async function handleScriptUpdate(request, response, id, tenantStore) {
  const body = await readBody(request);
  const updated = tenantStore.updateScript(id, {
    title: body.title,
    content: body.content,
    scene: body.scene,
  });
  if (!updated) return sendError(response, 404, '话术不存在');
  return sendJson(response, 200, { script: updated });
}

function handleScriptDelete(response, id, tenantStore) {
  const ok = tenantStore.deleteScript(id);
  if (!ok) return sendError(response, 404, '话术不存在');
  return sendJson(response, 200, { success: true });
}

// ---- 会话管理 ----

function handleConversationList(response, tenantStore) {
  const convs = tenantStore.getConversations();
  // 返回列表摘要，不含完整消息
  const summary = convs.map((c) => ({
    conversationId: c.id,
    customerName: c.customerName,
    channel: c.channel,
    status: c.status,
    messageCount: c.messages.length,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  }));
  summary.sort((a, b) => b.updatedAt - a.updatedAt);
  return sendJson(response, 200, { conversations: summary.slice(0, 100) });
}

// ---- 统计 ----

function handleStats(response, tenantStore) {
  const convs = tenantStore.getConversations();
  const knowledge = tenantStore.getKnowledge();
  const scripts = tenantStore.getScripts();

  const totalMessages = convs.reduce((sum, c) => sum + c.messages.length, 0);
  const transferredCount = convs.filter((c) => c.status === 'transferred').length;
  const activeCount = convs.filter((c) => c.status === 'active').length;
  const avgMessagesPerConv = convs.length > 0 ? Math.round(totalMessages / convs.length) : 0;

  // 热门问题：统计用户消息频次
  const userMessages = convs
    .flatMap((c) => c.messages.filter((m) => m.role === 'user'))
    .map((m) => m.content);
  const wordCount = {};
  for (const msg of userMessages) {
    // 简单分词：取每个消息的前20字作为关键词
    const key = msg.slice(0, 20);
    wordCount[key] = (wordCount[key] || 0) + 1;
  }
  const topQuestions = Object.entries(wordCount)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([q, count]) => ({ question: q, count }));

  return sendJson(response, 200, {
    overview: {
      totalConversations: convs.length,
      activeConversations: activeCount,
      transferredConversations: transferredCount,
      totalMessages,
      avgMessagesPerConversation: avgMessagesPerConv,
      totalKnowledgeItems: knowledge.length,
      totalScripts: scripts.length,
    },
    topQuestions,
  });
}

// ---- 设置 ----

function handleGetSettings(response, tenantStore) {
  return sendJson(response, 200, { settings: tenantStore.getSettings() });
}

async function handleUpdateSettings(request, response, tenantStore, session) {
  const body = await readBody(request);
  const current = tenantStore.getSettings();
  const incomingLlm = body.llm || {};
  const canConfigureProvider = session && session.role === 'admin';
  if (!canConfigureProvider && (
    Object.prototype.hasOwnProperty.call(incomingLlm, 'baseUrl') ||
    Object.prototype.hasOwnProperty.call(incomingLlm, 'apiKeyEnv')
  )) {
    return sendError(response, 403, 'LLM 上游地址和密钥变量仅管理员可修改');
  }
  const updated = {
    ...current,
    llm: { ...current.llm, ...incomingLlm },
    autoTransfer: { ...current.autoTransfer, ...(body.autoTransfer || {}) },
    welcomeMessage: body.welcomeMessage != null ? body.welcomeMessage : current.welcomeMessage,
    knowledgeThreshold: body.knowledgeThreshold != null ? body.knowledgeThreshold : current.knowledgeThreshold,
  };
  tenantStore.saveSettings(updated);
  return sendJson(response, 200, { settings: updated });
}

// ---------- 鉴权 ----------

const { createLoginLimiter } = require('./login-limit');
const loginLimiter = createLoginLimiter();

/**
 * POST /api/auth/login
 * 登录接口（公开）：校验管理员/租户凭据，返回令牌
 * body: { username, password }
 */
async function handleLogin(request, response, body) {
  const username = (body.username || '').trim();
  const password = body.password || '';
  if (!username || !password) return sendError(response, 400, '用户名和密码不能为空');
  const retryAfter = loginLimiter.retryAfter(username);
  if (retryAfter) {
    response.setHeader('Retry-After', String(retryAfter));
    return sendError(response, 429, `登录失败次数过多，请 ${retryAfter} 秒后重试`);
  }
  const session = auth.verifyCredentials(username, password);
  if (!session) {
    loginLimiter.recordFailure(username);
    return sendError(response, 401, '用户名或密码错误');
  }
  loginLimiter.reset(username);
  const token = auth.createToken(session);
  // 返回租户信息（租户登录时）
  let tenantInfo = null;
  if (session.role === 'tenant') {
    const tenant = store.findTenantById(session.tenantId);
    if (tenant) {
      tenantInfo = { id: tenant.id, key: tenant.key, name: tenant.name };
    }
  }
  return sendJson(response, 200, {
    token,
    username: session.username,
    role: session.role,
    tenantId: session.tenantId,
    tenant: tenantInfo,
    expiresAt: Date.now() + auth.TOKEN_TTL_MS,
  });
}

/**
 * POST /api/auth/logout
 * 登出接口（需鉴权）：销毁当前令牌
 */
async function handleLogout(request, response) {
  const token = auth.extractToken(request);
  auth.destroyToken(token);
  return sendJson(response, 200, { ok: true });
}

/**
 * POST /api/auth/password
 * 修改密码接口（需鉴权）
 * body: { oldPassword, newPassword }
 */
async function handleChangePassword(request, response, body) {
  const session = requireAuth(request, response);
  if (!session) return;
  const result = auth.changePassword(session.role, session.tenantId, body.oldPassword || '', body.newPassword || '');
  if (!result.ok) return sendError(response, 400, result.error);
  return sendJson(response, 200, { ok: true });
}

/**
 * GET /api/welcome
 * 获取欢迎语（公开）：供聊天组件使用
 * 支持 ?t=<租户Key> 指定租户
 */
function handleWelcome(request, response) {
  const parsedUrl = new URL(request.url, `http://${HOST}:${PORT}`);
  const tenantKey = parsedUrl.searchParams.get('t');
  const resolved = resolveTenantByKey(tenantKey);
  if (tenantKey && !resolved.tenant) return sendError(response, 404, '租户不存在');
  const tenantStore = resolved.tenantStore || store.getDefaultTenantStore();
  const settings = tenantStore.getSettings();
  return sendJson(response, 200, { welcomeMessage: settings.welcomeMessage });
}

// ---------- 租户管理（仅超级管理员） ----------

function requireAdmin(request, response) {
  const session = requireAuth(request, response);
  if (!session) return null;
  if (session.role !== 'admin') {
    sendError(response, 403, '仅超级管理员可操作');
    return null;
  }
  return session;
}

/**
 * GET /api/tenants
 * 租户列表（仅管理员）
 */
function handleTenantList(response) {
  const tenants = store.getTenants();
  const list = tenants.map((t) => {
    const ts = store.getTenantStore(t.id);
    const usage = ts.getUsage();
    return {
      id: t.id,
      key: t.key,
      name: t.name,
      username: t.username,
      plan: t.plan || DEFAULT_PLAN,
      createdAt: t.createdAt,
      usage: {
        month: usage.month,
        conversations: usage.conversations,
        messages: usage.messages,
      },
      stats: {
        knowledge: ts.getKnowledge().length,
        scripts: ts.getScripts().length,
        conversations: ts.getConversations().length,
      },
    };
  });
  return sendJson(response, 200, { tenants: list });
}

/**
 * POST /api/tenants
 * 创建租户（仅管理员）
 * body: { name, username, password? }
 */
async function handleTenantCreate(request, response) {
  if (!requireAdmin(request, response)) return;
  const body = await readBody(request);
  const name = (body.name || '').trim();
  const username = (body.username || '').trim();
  if (!name || !username) return sendError(response, 400, 'name 和 username 不能为空');

  // 用户名唯一性校验
  const admin = store.defaultStore.getAdmin();
  if ((admin && admin.username === username) || store.findTenantByUsername(username)) {
    return sendError(response, 400, '用户名已存在');
  }

  const password = body.password || ('tenant_' + Math.random().toString(36).slice(2, 8));
  const plan = PLANS[body.plan] ? body.plan : DEFAULT_PLAN;
  const crypto = require('crypto');
  const realSalt = crypto.randomBytes(16).toString('hex');
  const hash = auth.hashPassword(password, realSalt);

  const tenant = {
    id: 'tenant_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    key: genTenantKey(),
    name,
    username,
    plan,
    salt: realSalt,
    hash,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  store.addTenant(tenant);
  // 初始化该租户的数据目录（预置默认话术）
  store.getTenantStore(tenant.id);

  return sendJson(response, 201, {
    tenant: {
      id: tenant.id,
      key: tenant.key,
      name: tenant.name,
      username: tenant.username,
      plan: tenant.plan,
      createdAt: tenant.createdAt,
    },
    // 初始密码仅创建时返回一次，提醒管理员转告买家
    initialPassword: password,
  });
}

/**
 * DELETE /api/tenants/:id
 * 删除租户（仅管理员）
 */
function handleTenantDelete(request, response, id) {
  if (!requireAdmin(request, response)) return;
  if (id === store.DEFAULT_TENANT_ID) {
    return sendError(response, 400, '默认租户不可删除');
  }
  const tenant = store.findTenantById(id);
  if (!tenant) return sendError(response, 404, '租户不存在');
  store.deleteTenant(id);
  auth.revokeTokens('tenant', id);
  return sendJson(response, 200, { success: true });
}

/**
 * POST /api/tenants/:id/password
 * 重置租户密码（仅管理员）
 * body: { newPassword }
 */
async function handleTenantResetPassword(request, response, id) {
  if (!requireAdmin(request, response)) return;
  const body = await readBody(request);
  const newPassword = body.newPassword || '';
  if (newPassword.length < 6) return sendError(response, 400, '新密码至少 6 位');
  const tenant = store.findTenantById(id);
  if (!tenant) return sendError(response, 404, '租户不存在');
  const crypto = require('crypto');
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = auth.hashPassword(newPassword, salt);
  store.updateTenant(id, { salt, hash });
  auth.revokeTokens('tenant', id);
  return sendJson(response, 200, { success: true });
}

/**
 * PUT /api/tenants/:id/plan
 * 修改租户套餐（仅管理员）
 * body: { plan }  free | pro | team
 */
function handleTenantUpdatePlan(request, response, id, body) {
  if (!requireAdmin(request, response)) return;
  if (!body || !PLANS[body.plan]) return sendError(response, 400, '套餐无效，可选：free / pro / team');
  const tenant = store.findTenantById(id);
  if (!tenant) return sendError(response, 404, '租户不存在');
  store.updateTenant(id, { plan: body.plan });
  return sendJson(response, 200, { success: true, plan: body.plan });
}

// ---------- 数据备份（仅管理员） ----------

/**
 * GET /api/backup/status
 * 获取备份状态
 */
function handleBackupStatus(request, response) {
  if (!requireAdmin(request, response)) return;
  return sendJson(response, 200, backup.getBackupStatus());
}

/**
 * POST /api/backup
 * 手动触发备份（仅管理员）
 */
function handleBackupCreate(request, response) {
  if (!requireAdmin(request, response)) return;
  const result = backup.createBackup();
  if (!result.ok) return sendError(response, 500, '备份失败：' + result.error);
  return sendJson(response, 200, {
    ok: true,
    path: result.path,
    backups: result.backups,
  });
}

/**
 * GET /api/backup/list
 * 列出所有备份（仅管理员）
 */
function handleBackupList(request, response) {
  if (!requireAdmin(request, response)) return;
  const backups = backup.listBackups().map((b) => ({
    name: b.name,
    time: b.mtime,
    size: b.size,
  }));
  return sendJson(response, 200, { backups });
}

/**
 * GET /api/tenant/me
 * 获取当前登录会话信息（含租户上下文，供面板显示）
 */
function handleTenantMe(request, response) {
  const session = requireAuth(request, response);
  if (!session) return;
  if (session.role === 'tenant') {
    const tenant = store.findTenantById(session.tenantId);
    return sendJson(response, 200, {
      role: 'tenant',
      username: session.username,
      tenant: { id: tenant.id, key: tenant.key, name: tenant.name },
    });
  }
  return sendJson(response, 200, {
    role: 'admin',
    username: session.username,
    tenant: null,
  });
}

// ---------- 路由 ----------

async function handleRequest(request, response) {
  const parsedUrl = new URL(request.url, `http://${HOST}:${PORT}`);
  const pathname = parsedUrl.pathname;
  // HEAD 请求复用 GET 路由：Node 底层对 HEAD 自动只发响应头不发响应体，适合监控探活与链接预览
  const method = request.method === 'HEAD' ? 'GET' : request.method;

  // CORS 预检
  if (method === 'OPTIONS') {
    response.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    });
    return response.end();
  }

  // 官网首页（产品介绍 + 在线体验入口）
  if (method === 'GET' && pathname === '/') {
    return serveStatic(response, path.join(__dirname, 'public', 'landing.html'), 'text/html; charset=utf-8');
  }

  // 管理面板
  if (method === 'GET' && pathname === '/panel') {
    return serveStatic(response, path.join(__dirname, 'public', 'index.html'), 'text/html; charset=utf-8');
  }

  // 嵌入式聊天组件
  if (method === 'GET' && pathname === '/chat') {
    return serveStatic(response, path.join(__dirname, 'public', 'chat.html'), 'text/html; charset=utf-8');
  }

  // 健康检查
  if (method === 'GET' && pathname === '/health') {
    return sendJson(response, 200, {
      status: 'ok',
      name: 'AI 智能客服系统',
      version: '1.0.0',
      multiTenant: true,
      time: Date.now(),
    });
  }

  // 登录（公开）
  if (method === 'POST' && pathname === '/api/auth/login') {
    const body = await readBody(request);
    return handleLogin(request, response, body);
  }

  // 登出（需鉴权）
  if (method === 'POST' && pathname === '/api/auth/logout') {
    return handleLogout(request, response);
  }

  // 修改密码（需鉴权）
  if (method === 'POST' && pathname === '/api/auth/password') {
    const body = await readBody(request);
    return handleChangePassword(request, response, body);
  }

  // 当前会话信息（需鉴权）
  if (method === 'GET' && pathname === '/api/tenant/me') {
    return handleTenantMe(request, response);
  }

  // 租户管理（仅管理员）
  if (method === 'GET' && pathname === '/api/tenants') {
    if (!requireAdmin(request, response)) return;
    return handleTenantList(response);
  }
  if (method === 'POST' && pathname === '/api/tenants') {
    return handleTenantCreate(request, response);
  }
  const tenantMatch = pathname.match(/^\/api\/tenants\/([^/]+)$/);
  if (method === 'DELETE' && tenantMatch) {
    return handleTenantDelete(request, response, decodeURIComponent(tenantMatch[1]));
  }
  const tenantPwMatch = pathname.match(/^\/api\/tenants\/([^/]+)\/password$/);
  if (method === 'POST' && tenantPwMatch) {
    return handleTenantResetPassword(request, response, decodeURIComponent(tenantPwMatch[1]));
  }

  // 修改租户套餐（仅管理员）
  const tenantPlanMatch = pathname.match(/^\/api\/tenants\/([^/]+)\/plan$/);
  if (method === 'PUT' && tenantPlanMatch) {
    const body = await readBody(request);
    return handleTenantUpdatePlan(request, response, decodeURIComponent(tenantPlanMatch[1]), body);
  }

  // 数据备份（仅管理员）
  if (method === 'GET' && pathname === '/api/backup/status') {
    return handleBackupStatus(request, response);
  }
  if (method === 'POST' && pathname === '/api/backup') {
    return handleBackupCreate(request, response);
  }
  if (method === 'GET' && pathname === '/api/backup/list') {
    return handleBackupList(request, response);
  }

  // 欢迎语（公开，供聊天组件，支持 ?t= 租户）
  if (method === 'GET' && pathname === '/api/welcome') {
    return handleWelcome(request, response);
  }

  // 对话接口（公开，客户侧，支持 body/query 租户）
  if (method === 'POST' && pathname === '/api/chat') {
    const body = await readBody(request);
    return handleChat(request, response, body);
  }

  // 会话详情（需鉴权，按租户隔离）
  const convMatch = pathname.match(/^\/api\/chat\/([^/]+)$/);
  if (method === 'GET' && convMatch) {
    const ctx = resolveTenantStore(request, response);
    if (!ctx) return;
    return handleGetConversation(response, decodeURIComponent(convMatch[1]), ctx.tenantStore);
  }

  // 知识库（需鉴权，按租户隔离）
  if (method === 'GET' && pathname === '/api/knowledge') {
    const ctx = resolveTenantStore(request, response);
    if (!ctx) return;
    return handleKnowledgeList(response, ctx.tenantStore);
  }
  if (method === 'GET' && pathname === '/api/knowledge/export') {
    const ctx = resolveTenantStore(request, response);
    if (!ctx) return;
    return handleKnowledgeExport(request, response, ctx.tenantStore);
  }
  if (method === 'POST' && pathname === '/api/knowledge/import') {
    const ctx = resolveTenantStore(request, response);
    if (!ctx) return;
    return handleKnowledgeImport(request, response, ctx.tenantStore);
  }
  if (method === 'POST' && pathname === '/api/knowledge') {
    const ctx = resolveTenantStore(request, response);
    if (!ctx) return;
    return handleKnowledgeCreate(request, response, ctx.tenantStore);
  }
  const kbMatch = pathname.match(/^\/api\/knowledge\/([^/]+)$/);
  if (method === 'PUT' && kbMatch) {
    const ctx = resolveTenantStore(request, response);
    if (!ctx) return;
    return handleKnowledgeUpdate(request, response, decodeURIComponent(kbMatch[1]), ctx.tenantStore);
  }
  if (method === 'DELETE' && kbMatch) {
    const ctx = resolveTenantStore(request, response);
    if (!ctx) return;
    return handleKnowledgeDelete(response, decodeURIComponent(kbMatch[1]), ctx.tenantStore);
  }

  // 话术（需鉴权，按租户隔离）
  if (method === 'GET' && pathname === '/api/scripts') {
    const ctx = resolveTenantStore(request, response);
    if (!ctx) return;
    return handleScriptList(response, ctx.tenantStore);
  }
  if (method === 'POST' && pathname === '/api/scripts') {
    const ctx = resolveTenantStore(request, response);
    if (!ctx) return;
    return handleScriptCreate(request, response, ctx.tenantStore);
  }
  const scrMatch = pathname.match(/^\/api\/scripts\/([^/]+)$/);
  if (method === 'PUT' && scrMatch) {
    const ctx = resolveTenantStore(request, response);
    if (!ctx) return;
    return handleScriptUpdate(request, response, decodeURIComponent(scrMatch[1]), ctx.tenantStore);
  }
  if (method === 'DELETE' && scrMatch) {
    const ctx = resolveTenantStore(request, response);
    if (!ctx) return;
    return handleScriptDelete(response, decodeURIComponent(scrMatch[1]), ctx.tenantStore);
  }

  // 会话列表（需鉴权，按租户隔离）
  if (method === 'GET' && pathname === '/api/conversations') {
    const ctx = resolveTenantStore(request, response);
    if (!ctx) return;
    return handleConversationList(response, ctx.tenantStore);
  }

  // 统计（需鉴权，按租户隔离）
  if (method === 'GET' && pathname === '/api/stats') {
    const ctx = resolveTenantStore(request, response);
    if (!ctx) return;
    return handleStats(response, ctx.tenantStore);
  }

  // 设置（需鉴权，按租户隔离）
  if (method === 'GET' && pathname === '/api/settings') {
    const ctx = resolveTenantStore(request, response);
    if (!ctx) return;
    return handleGetSettings(response, ctx.tenantStore);
  }
  if (method === 'PUT' && pathname === '/api/settings') {
    const ctx = resolveTenantStore(request, response);
    if (!ctx) return;
    return handleUpdateSettings(request, response, ctx.tenantStore, ctx.session);
  }

  // API 信息
  if (method === 'GET' && pathname === '/api/info') {
    return sendJson(response, 200, {
      name: 'AI 智能客服系统',
      version: '1.0.0',
      description: '零依赖知识库客服 + 多轮对话 + 自动转人工 + 多租户隔离',
    });
  }

  sendError(response, 404, '接口不存在');
}

// ---------- 启动 ----------

const server = http.createServer((request, response) => {
  handleRequest(request, response).catch((err) => {
    if (response.destroyed || response.writableEnded) return;
    if (err.statusCode === 400 || err.statusCode === 413) {
      return sendError(response, err.statusCode, err.message);
    }
    sendError(response, 500, '服务器内部错误：' + err.message);
  });
});

// 启动时初始化管理员与默认租户，并迁移旧数据
auth.initAdmin();
auth.initDefaultTenant();
const migration = store.migrateLegacyData();

// 启动数据备份调度器
backup.startScheduler();

server.listen(PORT, HOST, () => {
  console.log('===========================================');
  console.log('  AI 智能客服系统已启动（多租户模式）');
  console.log('  默认管理员: admin / admin123（请尽快修改）');
  console.log('  默认租户:   tenant / tenant123');
  if (migration.migrated) {
    console.log('  已创建默认租户，旧数据已迁移');
  }
  console.log('===========================================');
  console.log(`  管理面板:    http://${HOST}:${PORT}/panel`);
  console.log(`  聊天组件:    http://${HOST}:${PORT}/chat`);
  console.log(`  对话接口:    POST http://${HOST}:${PORT}/api/chat`);
  console.log(`  健康检查:    http://${HOST}:${PORT}/health`);
  console.log('===========================================');
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`[错误] 端口 ${PORT} 已被占用，请设置 ACS_PORT 环境变量更换端口`);
  } else {
    console.error('[错误] 服务器启动失败：', err.message);
  }
  process.exit(1);
});

function shutdown(signal) {
  console.log(`\n[${signal}] 正在关闭服务...`);
  backup.stopScheduler();
  server.close(() => {
    console.log('服务已关闭');
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

module.exports = { handleRequest };
