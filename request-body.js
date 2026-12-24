'use strict';

const MAX_BODY_BYTES = 10 * 1024 * 1024;

function bodyError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

// 限制累计缓冲；失败后继续消费流，不销毁连接，允许服务返回明确的4xx。
function readBody(request, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    function fail(error) {
      if (settled) return;
      settled = true;
      chunks.length = 0;
      reject(error);
    }
    request.on('data', chunk => {
      if (settled) return;
      size += chunk.length;
      if (size > maxBytes) return fail(bodyError(413, '请求体过大'));
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (settled) return;
      const raw = Buffer.concat(chunks).toString('utf8');
      chunks.length = 0;
      let body;
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        return fail(bodyError(400, '请求体不是合法 JSON'));
      }
      if (body === null || typeof body !== 'object' || Array.isArray(body)) {
        return fail(bodyError(400, '请求体必须是 JSON 对象'));
      }
      settled = true;
      resolve(body);
    });
    request.on('aborted', () => fail(bodyError(400, '请求体传输中断')));
    request.on('error', fail);
  });
}

module.exports = { readBody, MAX_BODY_BYTES };
