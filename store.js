'use strict';

/**
 * 数据持久化层（支持多租户隔离）
 * 基于 JSON 文件存储，零依赖，开箱即用。
 *
 * 平台级数据（全局唯一）：
 *   data/admin.json       超级管理员凭据
 *   data/tenants.json     租户注册表
 *
 * 租户级数据（每个租户独立目录，完全隔离）：
 *   data/tenants/<租户ID>/knowledge.json     知识库
 *   data/tenants/<租户ID>/scripts.json       话术库
 *   data/tenants/<租户ID>/conversations.json 会话记录
 *   data/tenants/<租户ID>/settings.json      系统设置
 */

const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.ACS_DATA_DIR || path.join(__dirname, 'data');
const TENANT_DIR = path.join(DATA_DIR, 'tenants');
const TENANTS_FILE = path.join(DATA_DIR, 'tenants.json');

const DEFAULT_TENANT_ID = 'default';
const DEFAULT_TENANT_KEY = 'default';
const DEFAULT_TENANT_NAME = '默认租户';

/**
 * 创建一个数据存储实例，所有数据落盘到 baseDir
 */
function createStore(baseDir) {
  const FILES = {
    knowledge: path.join(baseDir, 'knowledge.json'),
    scripts: path.join(baseDir, 'scripts.json'),
    conversations: path.join(baseDir, 'conversations.json'),
    settings: path.join(baseDir, 'settings.json'),
    admin: path.join(baseDir, 'admin.json'),
    usage: path.join(baseDir, 'usage.json'),
  };

  const cache = {};

  function ensureDir() {
    if (!fs.existsSync(baseDir)) {
      fs.mkdirSync(baseDir, { recursive: true });
    }
  }

  function cloneJson(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function validateLoadedValue(name, value, defaultVal) {
    let valid;
    if (Array.isArray(defaultVal)) {
      valid = Array.isArray(value);
    } else if (defaultVal !== null && typeof defaultVal === 'object') {
      valid = value !== null && typeof value === 'object' && !Array.isArray(value);
    } else if (defaultVal === null) {
      // admin.json 使用 null 表示尚未初始化，初始化后则保存一个凭据对象。
      valid = value === null || (typeof value === 'object' && !Array.isArray(value));
    } else {
      valid = typeof value === typeof defaultVal;
    }
    if (!valid) throw new Error(`存储文件格式无效: ${FILES[name]}`);
    return value;
  }

  function load(name, defaultVal) {
    ensureDir();
    if (!fs.existsSync(FILES[name])) {
      const initial = cloneJson(defaultVal);
      fs.writeFileSync(FILES[name], JSON.stringify(initial, null, 2), 'utf8');
      cache[name] = initial;
      return cache[name];
    }
    // 损坏数据和实际 I/O 错误必须向上传播，不能伪装成空数据再被后续写入覆盖。
    const raw = fs.readFileSync(FILES[name], 'utf8');
    cache[name] = validateLoadedValue(name, JSON.parse(raw), defaultVal);
    return cache[name];
  }

  function persist(name) {
    ensureDir();
    const data = JSON.stringify(cache[name], null, 2);
    // 唯一临时文件：避免并发写入互相覆盖，崩溃残留不污染正式文件
    const tmp = `${FILES[name]}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    try {
      fs.writeFileSync(tmp, data, 'utf8');
      fs.renameSync(tmp, FILES[name]);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch { /* 忽略清理失败 */ }
      throw e;
    }
  }

  // ---- 知识库 ----

  const DEFAULT_KNOWLEDGE = [];

  function getKnowledge() {
    if (!cache.knowledge) load('knowledge', DEFAULT_KNOWLEDGE);
    return cache.knowledge;
  }

  function saveKnowledge(list) {
    cache.knowledge = list;
    persist('knowledge');
  }

  function addKnowledge(item) {
    const list = getKnowledge();
    list.push(item);
    saveKnowledge(list);
    return item;
  }

  function updateKnowledge(id, patch) {
    const list = getKnowledge();
    const idx = list.findIndex((k) => k.id === id);
    if (idx === -1) return null;
    list[idx] = { ...list[idx], ...patch, updatedAt: Date.now() };
    saveKnowledge(list);
    return list[idx];
  }

  function deleteKnowledge(id) {
    const list = getKnowledge();
    const filtered = list.filter((k) => k.id !== id);
    if (filtered.length === list.length) return false;
    saveKnowledge(filtered);
    return true;
  }

  // ---- 话术库 ----

  const DEFAULT_SCRIPTS = [
    {
      id: 'scr_welcome',
      title: '欢迎语',
      scene: '开场',
      content: '您好，我是智能客服，很高兴为您服务！请问有什么可以帮您的？',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    },
    {
      id: 'scr_closing',
      title: '结束语',
      scene: '结束',
      content: '感谢您的咨询，如果还有其他问题随时找我，祝您生活愉快！',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    },
  ];

  function getScripts() {
    if (!cache.scripts) load('scripts', DEFAULT_SCRIPTS);
    return cache.scripts;
  }

  function saveScripts(list) {
    cache.scripts = list;
    persist('scripts');
  }

  function addScript(item) {
    const list = getScripts();
    list.push(item);
    saveScripts(list);
    return item;
  }

  function updateScript(id, patch) {
    const list = getScripts();
    const idx = list.findIndex((s) => s.id === id);
    if (idx === -1) return null;
    list[idx] = { ...list[idx], ...patch, updatedAt: Date.now() };
    saveScripts(list);
    return list[idx];
  }

  function deleteScript(id) {
    const list = getScripts();
    const filtered = list.filter((s) => s.id !== id);
    if (filtered.length === list.length) return false;
    saveScripts(filtered);
    return true;
  }

  // ---- 会话 ----

  const DEFAULT_CONVERSATIONS = [];
  const MAX_CONVERSATIONS = 2000;

  function getConversations() {
    if (!cache.conversations) load('conversations', DEFAULT_CONVERSATIONS);
    return cache.conversations;
  }

  function saveConversations(list) {
    cache.conversations = list;
    if (list.length > MAX_CONVERSATIONS) {
      cache.conversations = list.slice(-MAX_CONVERSATIONS);
    }
    persist('conversations');
  }

  function getConversation(id) {
    const list = getConversations();
    return list.find((c) => c.id === id) || null;
  }

  function addConversation(conv) {
    const list = getConversations();
    list.push(conv);
    saveConversations(list);
    return conv;
  }

  function updateConversation(id, patch) {
    const list = getConversations();
    const idx = list.findIndex((c) => c.id === id);
    if (idx === -1) return null;
    list[idx] = { ...list[idx], ...patch, updatedAt: Date.now() };
    saveConversations(list);
    return list[idx];
  }

  function appendMessage(convId, message) {
    const list = getConversations();
    const idx = list.findIndex((c) => c.id === convId);
    if (idx === -1) return null;
    list[idx].messages.push(message);
    list[idx].updatedAt = Date.now();
    saveConversations(list);
    return list[idx];
  }

  // ---- 设置 ----

  const DEFAULT_SETTINGS = {
    llm: {
      baseUrl: 'https://api.siliconflow.cn/v1',
      apiKeyEnv: 'SILICONFLOW_KEY',
      model: 'Qwen/Qwen3-8B',
      temperature: 0.7,
      timeoutMs: 60000,
      maxHistoryMessages: 10,
    },
    autoTransfer: {
      enabled: true,
      keywords: ['人工', '投诉', '退款', '转人工', '找客服', '律师'],
      reply: '正在为您转接人工客服，请稍候，客服人员将尽快为您处理。',
    },
    welcomeMessage: '您好，我是智能客服，很高兴为您服务！请问有什么可以帮您的？',
    knowledgeThreshold: 1,
  };

  function getSettings() {
    if (!cache.settings) load('settings', DEFAULT_SETTINGS);
    return cache.settings;
  }

  function saveSettings(settings) {
    cache.settings = settings;
    persist('settings');
    return settings;
  }

  // ---- 用量统计（按租户，按月滚动） ----

  const DEFAULT_USAGE = { month: '', conversations: 0, messages: 0 };

  function currentMonth() {
    return new Date().toISOString().slice(0, 7);
  }

  function getUsage() {
    if (!cache.usage) load('usage', DEFAULT_USAGE);
    return cache.usage;
  }

  function rolloverUsage() {
    const u = getUsage();
    if (u.month !== currentMonth()) {
      u.month = currentMonth();
      u.conversations = 0;
      u.messages = 0;
      persist('usage');
    }
    return u;
  }

  function recordConversation() {
    const u = rolloverUsage();
    u.conversations += 1;
    persist('usage');
    return u;
  }

  function recordMessage() {
    const u = rolloverUsage();
    u.messages += 1;
    persist('usage');
    return u;
  }

  // ---- 管理员凭据（平台级，仅默认 store 使用） ----

  const DEFAULT_ADMIN = null;

  function getAdmin() {
    if (!cache.admin) load('admin', DEFAULT_ADMIN);
    return cache.admin;
  }

  function saveAdmin(admin) {
    cache.admin = admin;
    persist('admin');
    return admin;
  }

  return {
    getKnowledge,
    addKnowledge,
    replaceKnowledge: (list) => {
      if (!Array.isArray(list)) throw new Error('知识库必须是数组');
      saveKnowledge(list);
      return list;
    },
    updateKnowledge,
    deleteKnowledge,
    getScripts,
    addScript,
    updateScript,
    deleteScript,
    getConversations,
    getConversation,
    addConversation,
    updateConversation,
    appendMessage,
    getSettings,
    saveSettings,
    getUsage,
    recordConversation,
    recordMessage,
    getAdmin,
    saveAdmin,
    _baseDir: baseDir,
  };
}

// ---- 平台级：默认存储实例（data/ 根，含 admin.json） ----

const defaultStore = createStore(DATA_DIR);

// ---- 平台级：租户注册表 ----

function getTenants() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(TENANTS_FILE)) {
    fs.writeFileSync(TENANTS_FILE, JSON.stringify([], null, 2), 'utf8');
    return [];
  }
  const raw = fs.readFileSync(TENANTS_FILE, 'utf8');
  const tenants = JSON.parse(raw);
  if (!Array.isArray(tenants)) throw new Error(`租户注册表格式无效: ${TENANTS_FILE}`);
  return tenants;
}

function saveTenants(list) {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const data = JSON.stringify(list, null, 2);
  const tmp = `${TENANTS_FILE}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    fs.writeFileSync(tmp, data, 'utf8');
    fs.renameSync(tmp, TENANTS_FILE);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* 忽略清理失败 */ }
    throw e;
  }
}

function addTenant(tenant) {
  const list = getTenants();
  list.push(tenant);
  saveTenants(list);
  return tenant;
}

function updateTenant(id, patch) {
  const list = getTenants();
  const idx = list.findIndex((t) => t.id === id);
  if (idx === -1) return null;
  list[idx] = { ...list[idx], ...patch, updatedAt: Date.now() };
  saveTenants(list);
  return list[idx];
}

function deleteTenant(id) {
  const list = getTenants();
  const filtered = list.filter((t) => t.id !== id);
  if (filtered.length === list.length) return false;
  saveTenants(filtered);
  // 删除租户数据目录
  const dir = path.join(TENANT_DIR, id);
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return true;
}

function findTenantById(id) {
  return getTenants().find((t) => t.id === id) || null;
}

function findTenantByKey(key) {
  if (!key) return null;
  return getTenants().find((t) => t.key === key) || null;
}

function findTenantByUsername(username) {
  if (!username) return null;
  return getTenants().find((t) => t.username === username) || null;
}

// ---- 租户存储实例 ----

function getTenantStore(id) {
  return createStore(path.join(TENANT_DIR, id));
}

function getDefaultTenantStore() {
  return createStore(path.join(TENANT_DIR, DEFAULT_TENANT_ID));
}

/**
 * 首次多租户启动：创建默认租户，迁移旧版根目录数据（如果有）
 */
function migrateLegacyData() {
  let tenants = getTenants();
  let migrated = false;
  if (tenants.length === 0) {
    const defaultTenant = {
      id: DEFAULT_TENANT_ID,
      key: DEFAULT_TENANT_KEY,
      name: DEFAULT_TENANT_NAME,
      username: 'tenant',
      plan: 'team',
      salt: '',
      hash: '',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    // 默认租户的凭据由 auth.js 在首次启动时初始化（默认 tenant / tenant123）
    addTenant(defaultTenant);
    tenants = getTenants();
    migrated = true;
  }

  // 迁移旧版根目录数据到默认租户目录
  const defaultDir = path.join(TENANT_DIR, DEFAULT_TENANT_ID);
  const legacyFiles = ['knowledge.json', 'scripts.json', 'conversations.json', 'settings.json'];
  for (const file of legacyFiles) {
    const src = path.join(DATA_DIR, file);
    const dst = path.join(defaultDir, file);
    if (fs.existsSync(src) && !fs.existsSync(dst)) {
      fs.mkdirSync(defaultDir, { recursive: true });
      fs.renameSync(src, dst);
    }
  }

  return { migrated, tenantCount: tenants.length };
}

module.exports = {
  createStore,
  defaultStore,
  getTenants,
  saveTenants,
  addTenant,
  updateTenant,
  deleteTenant,
  findTenantById,
  findTenantByKey,
  findTenantByUsername,
  getTenantStore,
  getDefaultTenantStore,
  migrateLegacyData,
  DATA_DIR,
  TENANT_DIR,
  DEFAULT_TENANT_ID,
  DEFAULT_TENANT_KEY,
  DEFAULT_TENANT_NAME,
};
