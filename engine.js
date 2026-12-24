'use strict';

/**
 * 对话引擎（支持多租户）
 * 核心能力：知识检索 → 构建提示词 → 调用 LLM → 生成回复 → 自动转人工检测
 *
 * 所有数据访问通过传入的 tenantStore 完成，确保租户间完全隔离。
 */

const { callLLM } = require('./llm');
const store = require('./store');

// 中文疑问虚词：检索前先剥离，避免“怎么/可以/请问”等泛词干扰语义匹配
const QUERY_STOP_PHRASES = /请问|麻烦问一下|想问一下|想知道|帮我看看|可不可以|能不能|一下|怎么|怎样|什么|多少|为什么|哪里|哪儿|哪个|是否|能否|可以吗|行吗|呢|吗|吧|啊|呀|嘛|的/g;

/**
 * 中英文混合分词：提取中文二元词组（Bigram）、核心单字集合和英文/数字词元
 */
function tokenizeQuery(text) {
  const raw = String(text || '').toLowerCase();
  const compact = raw.replace(/\s+/g, '');
  const cleaned = raw.replace(QUERY_STOP_PHRASES, ' ');

  const bigrams = new Set();
  const chars = new Set();
  const cjkRuns = cleaned.match(/[\u4e00-\u9fff]+/g) || [];
  for (const run of cjkRuns) {
    if (run.length === 1) {
      chars.add(run);
      continue;
    }
    for (let i = 0; i < run.length - 1; i++) {
      bigrams.add(run.slice(i, i + 2));
      chars.add(run[i]);
    }
    chars.add(run[run.length - 1]);
  }

  const words = new Set(cleaned.match(/[a-z0-9]+/g) || []);
  return {
    raw,
    compact,
    cleaned: cleaned.replace(/\s+/g, ''),
    bigrams: Array.from(bigrams),
    chars: Array.from(chars),
    words: Array.from(words),
  };
}

function scoreField(fieldText, q, w, matchedSet) {
  const text = String(fieldText || '').toLowerCase();
  if (!text) return 0;
  let score = 0;
  for (const bg of q.bigrams) {
    if (text.includes(bg)) {
      score += w.bigram;
      if (matchedSet) matchedSet.add(bg);
    }
  }
  for (const wd of q.words) {
    if (text.includes(wd)) {
      score += w.word;
      if (matchedSet) matchedSet.add(wd);
    }
  }
  if (q.chars.length > 0) {
    let hit = 0;
    for (const ch of q.chars) {
      if (text.includes(ch)) hit++;
    }
    // 字级召回率（用于识别“退货”与“退换货”这类语序/插字相近词）
    const recall = hit / q.chars.length;
    score += Math.min(recall * 3, 3) * w.charScale;
    return { score, recall };
  }
  return { score, recall: 0 };
}

/**
 * 知识检索：中文 Bigram + 字级召回 + 标题/标签/正文分级加权
 * 解决中文无空格文本按标点切词后“整段长词永不命中”的问题。
 * @param {Object} tenantStore 租户存储实例
 * @param {string} userMessage
 * @returns {Array} 匹配的知识条目（按相关度降序，最多 5 条）
 */
function retrieveKnowledge(tenantStore, userMessage) {
  const knowledge = tenantStore.getKnowledge();
  if (!Array.isArray(knowledge) || knowledge.length === 0) return [];

  const q = tokenizeQuery(userMessage);
  if (q.bigrams.length === 0 && q.words.length === 0 && q.chars.length === 0) return [];

  const results = [];
  const hasCoreTerms = q.bigrams.length > 0 || q.words.some(w => w.length >= 2 || /^\d+$/.test(w)) || q.chars.length > 0;

  for (const item of knowledge) {
    const title = String(item.title || '').toLowerCase();
    const content = String(item.content || '').toLowerCase();
    const tags = Array.isArray(item.tags) ? item.tags.map(t => String(t).toLowerCase().trim()).filter(Boolean) : [];

    let exactTitle = false;
    if (title.length >= 2 && q.raw.includes(title)) exactTitle = true;
    if (q.cleaned.length >= 2 && title.includes(q.cleaned)) exactTitle = true;

    let exactTag = false;
    for (const t of tags) {
      if (t.length >= 1 && q.compact.includes(t)) exactTag = true;
    }

    const matched = new Set();
    const tRes = scoreField(title, q, { bigram: 3, word: 3, charScale: 1.6 }, matched);
    let tagScore = 0;
    for (const tag of tags) {
      const r = scoreField(tag, q, { bigram: 2.5, word: 2.5, charScale: 1.2 }, matched);
      tagScore += r.score;
    }
    const cRes = scoreField(content, q, { bigram: 1.2, word: 1.2, charScale: 1.0 }, matched);

    // 相关性门槛：必须满足精确命中、词元/bigram 命中，或核心字覆盖率达到 60%（如“退货”匹配“退换货”）
    const coreRecall = q.chars.length > 0 ? Math.max(tRes.recall, cRes.recall) : 0;
    const relevant = exactTitle || exactTag || matched.size > 0 || coreRecall >= 0.6;
    if (!relevant || !hasCoreTerms) continue;

    let score = tRes.score + Math.min(tagScore, 8) + cRes.score;
    if (exactTitle) score += 6;
    if (exactTag) score += 4;

    if (score > 0) {
      results.push({ ...item, score: Math.round(score * 100) / 100, matchedTerms: Array.from(matched).slice(0, 8) });
    }
  }

  results.sort((a, b) => b.score - a.score || (b.updatedAt || 0) - (a.updatedAt || 0));
  const rawThreshold = Number(tenantStore.getSettings().knowledgeThreshold);
  const threshold = Number.isFinite(rawThreshold) && rawThreshold > 0 ? rawThreshold : 1;
  return results.filter((r) => r.score >= threshold).slice(0, 5);
}

/**
 * 构建系统提示词
 * @param {Array} knowledgeItems - 检索到的知识条目
 * @returns {string}
 */
function buildSystemPrompt(knowledgeItems) {
  const base = `你是一个专业的智能客服助手，负责为用户解答问题、提供帮助。
请遵循以下原则：
1. 优先根据提供的知识库内容回答，不要编造信息。
2. 如果知识库中没有相关信息，可以基于常识回答，但要礼貌告知用户。
3. 回复简洁、专业、友好，避免冗长。
4. 如果用户要求转人工、投诉或问题超出你的能力范围，回复"需要转接人工客服"。`;

  if (knowledgeItems && knowledgeItems.length > 0) {
    const kbText = knowledgeItems
      .map((item, i) => `【知识${i + 1}】${item.title}\n${item.content}`)
      .join('\n\n');
    return `${base}\n\n以下是相关的知识库内容，请参考：\n\n${kbText}`;
  }
  return base;
}

/**
 * 检测是否需要自动转人工
 * @param {Object} tenantStore
 * @param {string} userMessage
 * @param {string} llmReply
 * @returns {boolean}
 */
function shouldTransferToHuman(tenantStore, userMessage, llmReply) {
  const settings = tenantStore.getSettings();
  if (!settings.autoTransfer || !settings.autoTransfer.enabled) return false;

  const keywords = settings.autoTransfer.keywords || [];
  for (const kw of keywords) {
    if (userMessage.includes(kw)) return true;
  }

  // 如果 LLM 回复中提到转接人工
  if (llmReply && /转接人工|需要人工|转人工/.test(llmReply)) return true;

  return false;
}

/**
 * 生成客服回复
 * @param {Object} tenantStore
 * @param {string} conversationId
 * @param {string} userMessage
 * @returns {Promise<{ reply: string, transferred: boolean, knowledge: Array, error: string|null }>}
 */
async function generateReply(tenantStore, conversationId, userMessage) {
  const settings = tenantStore.getSettings();
  const llmConfig = settings.llm;

  // 知识检索
  const knowledgeItems = retrieveKnowledge(tenantStore, userMessage);

  // 构建消息列表
  const systemPrompt = buildSystemPrompt(knowledgeItems);
  const messages = [{ role: 'system', content: systemPrompt }];

  // 获取会话历史
  const conv = tenantStore.getConversation(conversationId);
  if (conv && conv.messages) {
    const history = conv.messages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .slice(-(llmConfig.maxHistoryMessages || 10));
    for (const m of history) {
      messages.push({ role: m.role, content: m.content });
    }
  }

  messages.push({ role: 'user', content: userMessage });

  // 调用 LLM
  const result = await callLLM(llmConfig, messages, { stream: false });
  if (result.error) {
    return { reply: result.error, transferred: false, knowledge: knowledgeItems, error: result.error };
  }

  const reply = result.content;
  const transferred = shouldTransferToHuman(tenantStore, userMessage, reply);

  return { reply, transferred, knowledge: knowledgeItems, error: null };
}

/**
 * 创建新会话
 * @param {Object} tenantStore
 * @param {Object} opts - { customerName, channel, meta }
 * @returns {Object}
 */
function createConversation(tenantStore, opts = {}) {
  const settings = tenantStore.getSettings();
  const id = 'conv_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
  const conv = {
    id,
    customerName: opts.customerName || '访客',
    channel: opts.channel || 'web',
    meta: opts.meta || {},
    status: 'active',
    messages: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  // 添加欢迎语
  if (settings.welcomeMessage) {
    conv.messages.push({
      role: 'assistant',
      content: settings.welcomeMessage,
      timestamp: Date.now(),
    });
  }

  tenantStore.addConversation(conv);
  return conv;
}

module.exports = {
  retrieveKnowledge,
  tokenizeQuery,
  buildSystemPrompt,
  shouldTransferToHuman,
  generateReply,
  createConversation,
};
