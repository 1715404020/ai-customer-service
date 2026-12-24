'use strict';

/**
 * LLM 客户端
 * 复用 AI 接口管家的上游请求逻辑，OpenAI 兼容接口
 * 零依赖，基于 Node.js 内置 http/https 模块
 */

const http = require('http');
const https = require('https');
const { URL } = require('url');

const DEFAULT_TIMEOUT_MS = 60000;

/**
 * 调用 LLM 聊天补全接口
 * @param {Object} llmConfig - { baseUrl, apiKeyEnv, model, temperature, timeoutMs }
 * @param {Array} messages - [{ role, content }]
 * @param {Object} options - { stream, signal }
 * @returns {Promise<{ content: string, error: string|null, raw: Object|null }>}
 */
function callLLM(llmConfig, messages, options = {}) {
  const apiKey = process.env[llmConfig.apiKeyEnv] || '';
  if (!apiKey) {
    return Promise.resolve({
      content: '',
      error: `环境变量 ${llmConfig.apiKeyEnv} 未配置，请在 .env 中设置 API Key`,
      raw: null,
    });
  }

  const baseUrl = (llmConfig.baseUrl || '').replace(/\/+$/, '');
  const url = `${baseUrl}/chat/completions`;
  const parsedUrl = new URL(url);
  const isHttp = parsedUrl.protocol === 'http:';
  const lib = isHttp ? http : https;

  const body = JSON.stringify({
    model: llmConfig.model,
    messages,
    temperature: llmConfig.temperature != null ? llmConfig.temperature : 0.7,
    stream: false,
  });

  const timeoutMs = Number.isFinite(llmConfig.timeoutMs) && llmConfig.timeoutMs > 0
    ? llmConfig.timeoutMs : DEFAULT_TIMEOUT_MS;

  const req = lib.request(
    parsedUrl,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'Content-Length': Buffer.byteLength(body),
      },
    },
    (res) => {
      const chunks = [];
      let errorBody = '';
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('aborted', () => resolveError('LLM 响应传输中断', null));
      res.on('error', (err) => resolveError('LLM 响应异常：' + err.message, null));
      res.on('end', () => {
        const rawText = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode >= 200 && res.statusCode < 300) {
          try {
            const parsed = JSON.parse(rawText);
            const content =
              parsed.choices && parsed.choices[0] && parsed.choices[0].message
                ? parsed.choices[0].message.content
                : '';
            return resolveOk(content, parsed);
          } catch (e) {
            return resolveError('LLM 响应解析失败：' + e.message, null);
          }
        }
        // 错误响应
        try {
          errorBody = JSON.parse(rawText).error?.message || rawText;
        } catch {
          errorBody = rawText.slice(0, 1000);
        }
        return resolveError(`LLM 请求失败 [${res.statusCode}]：${errorBody}`, null);
      });
    }
  );

  let resolveFn;
  const promise = new Promise((resolve) => {
    resolveFn = resolve;
  });

  let settled = false;
  // 使用绝对截止时间，而非socket空闲超时，持续滴流也不能无限延长请求。
  const deadline = setTimeout(() => {
    resolveError('LLM 请求超时', null);
    req.destroy();
  }, timeoutMs);

  function finish(result) {
    if (settled) return;
    settled = true;
    clearTimeout(deadline);
    resolveFn(result);
  }

  function resolveOk(content, raw) {
    finish({ content, error: null, raw });
  }
  function resolveError(error, raw) {
    finish({ content: '', error, raw });
  }

  req.on('error', (err) => {
    resolveError('LLM 请求异常：' + err.message, null);
  });

  req.write(body);
  req.end();

  return promise;
}

module.exports = { callLLM };
