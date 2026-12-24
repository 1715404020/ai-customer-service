'use strict';

/**
 * 知识库导入/导出工具（零依赖）
 * - 支持 JSON（数组或 { items: [...] }）与 CSV（支持引号转义、换行、BOM、中英表头别名）
 * - 全量校验通过后才由调用方一次性写入，任一条不合格整批拒绝，不产生半导入脏数据
 */

const MAX_IMPORT_ITEMS = 500;

const HEADER_ALIASES = {
  title: ['title', '标题', '问题', '名称'],
  content: ['content', '内容', '答案', '回答'],
  category: ['category', '分类', '类目'],
  tags: ['tags', 'tag', '标签', '关键词'],
};

function findHeaderIndex(headers, field) {
  const aliases = HEADER_ALIASES[field];
  for (let i = 0; i < headers.length; i++) {
    if (aliases.includes(headers[i].trim().toLowerCase())) return i;
  }
  return -1;
}

/**
 * RFC 4180 兼容 CSV 解析：支持双引号包裹、"" 转义、字段内逗号与换行
 */
function parseCsv(text) {
  let s = String(text || '');
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQuotes) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (inQuotes) {
    const err = new Error('CSV 格式错误：存在未闭合的双引号');
    err.statusCode = 400;
    throw err;
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  // 去掉完全空白的行
  return rows.filter(r => !(r.length === 1 && r[0].trim() === '') && r.some(c => String(c).trim() !== ''));
}

function normalizeTags(raw) {
  if (raw == null || raw === '') return [];
  const arr = Array.isArray(raw) ? raw : String(raw).split(/[,，;；|]+/);
  return arr.map(t => String(t).trim()).filter(Boolean).slice(0, 20).map(t => t.slice(0, 50));
}

/**
 * 解析导入载荷（format: 'json' | 'csv'），返回未入库的标准化条目候选
 */
function parseImportPayload(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    const err = new Error('请求体必须是 JSON 对象');
    err.statusCode = 400;
    throw err;
  }

  // 直接传数组式 { items: [...] }
  if (Array.isArray(body.items)) {
    return { candidates: body.items };
  }

  const format = String(body.format || '').toLowerCase();
  const text = typeof body.data === 'string' ? body.data : (typeof body.csv === 'string' ? body.csv : null);

  if (format === 'json' || text) {
    const rawText = text !== null ? text : String(body.data || '');
    if (format === 'csv' || (format !== 'json' && /^\uFEFF?(title|标题|problem|问题)\s*,/i.test(rawText.trim()))) {
      const rows = parseCsv(rawText);
      if (rows.length < 2) {
        const err = new Error('CSV 内容为空或缺少数据行');
        err.statusCode = 400;
        throw err;
      }
      const headers = rows[0].map(h => String(h));
      const ti = findHeaderIndex(headers, 'title');
      const ci = findHeaderIndex(headers, 'content');
      const cati = findHeaderIndex(headers, 'category');
      const tai = findHeaderIndex(headers, 'tags');
      if (ti === -1 || ci === -1) {
        const err = new Error('CSV 表头必须包含 title,content（或 标题,内容）两列');
        err.statusCode = 400;
        throw err;
      }
      const candidates = rows.slice(1).map(r => ({
        title: r[ti] !== undefined ? r[ti] : '',
        content: r[ci] !== undefined ? r[ci] : '',
        category: cati !== -1 && r[cati] !== undefined ? r[cati] : '',
        tags: tai !== -1 && r[tai] !== undefined ? r[tai] : [],
      }));
      return { candidates };
    }

    // JSON 字符串或对象
    let parsed;
    try {
      parsed = typeof rawText === 'string' ? JSON.parse(rawText) : rawText;
    } catch {
      const err = new Error('JSON 内容解析失败，请检查格式');
      err.statusCode = 400;
      throw err;
    }
    if (Array.isArray(parsed)) return { candidates: parsed };
    if (parsed && Array.isArray(parsed.items)) return { candidates: parsed.items };
    const err = new Error('JSON 内容应为数组，或包含 items 数组的对象');
    err.statusCode = 400;
    throw err;
  }

  if (typeof body.csv === 'string') {
    const rows = parseCsv(body.csv);
    if (rows.length < 2) {
      const err = new Error('CSV 内容为空或缺少数据行');
      err.statusCode = 400;
      throw err;
    }
    return { candidates: rows.slice(1).map(r => ({ title: r[0], content: r[1] })) };
  }

  const err = new Error('请提供 items 数组，或以 JSON/CSV 格式提供 data 字符串');
  err.statusCode = 400;
  throw err;
}

/**
 * 全量校验并清洗候选条目，返回 { valid, error }
 */
function validateCandidates(candidates, genIdFn) {
  if (!Array.isArray(candidates)) {
    return { error: '导入内容必须是数组' };
  }
  if (candidates.length === 0) {
    return { error: '导入列表不能为空' };
  }
  if (candidates.length > MAX_IMPORT_ITEMS) {
    return { error: `单次最多导入 ${MAX_IMPORT_ITEMS} 条知识` };
  }

  const valid = [];
  for (let i = 0; i < candidates.length; i++) {
    const item = candidates[i];
    const rowNo = i + 1;
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { error: `第 ${rowNo} 条不是有效的对象` };
    }
    const title = typeof item.title === 'string' ? item.title.trim() : '';
    const content = typeof item.content === 'string' ? item.content.trim() : '';
    if (!title) return { error: `第 ${rowNo} 条缺少标题 title` };
    if (!content) return { error: `第 ${rowNo} 条缺少正文 content` };
    if (title.length > 200) return { error: `第 ${rowNo} 条标题超过 200 字上限` };
    if (content.length > 20000) return { error: `第 ${rowNo} 条正文超过 20000 字上限` };
    const tags = normalizeTags(item.tags);
    const category = typeof item.category === 'string' ? item.category.trim().slice(0, 100) : '';
    const now = Date.now();
    valid.push({
      id: typeof genIdFn === 'function' ? genIdFn('kb') : undefined,
      title,
      content,
      tags,
      category,
      createdAt: now,
      updatedAt: now,
    });
  }
  return { valid };
}

function csvEscape(val) {
  const s = String(val == null ? '' : val);
  if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

/**
 * 导出为带 UTF-8 BOM 的 CSV 字符串，Excel 直接打开不乱码
 */
function toCsv(items) {
  const lines = ['title,category,tags,content'];
  for (const item of items || []) {
    const tags = Array.isArray(item.tags) ? item.tags.join(',') : '';
    lines.push([
      csvEscape(item.title),
      csvEscape(item.category || ''),
      csvEscape(tags),
      csvEscape(item.content),
    ].join(','));
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

module.exports = {
  MAX_IMPORT_ITEMS,
  parseCsv,
  parseImportPayload,
  validateCandidates,
  toCsv,
};
