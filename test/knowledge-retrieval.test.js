'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { retrieveKnowledge, tokenizeQuery } = require('../engine');
const io = require('../knowledge-io');

function mockStore(knowledge, threshold = 1) {
  return {
    getKnowledge: () => knowledge,
    getSettings: () => ({ knowledgeThreshold: threshold }),
  };
}

test('中文正文长句无空格切分也能召回相关知识', () => {
  const kb = [
    { id: 'kb1', title: '售后政策', content: '支持7天无理由退换货，保持商品及包装完好即可申请退货退款，退货运费由商家承担。', tags: ['售后'] },
    { id: 'kb2', title: '营业时间', content: '每天早上九点到晚上九点营业，节假日正常上班。', tags: ['时间'] },
  ];
  // 旧算法按标点切出整段“支持7天无理由退换货”，用户问“可以退货吗”不会命中
  const res = retrieveKnowledge(mockStore(kb), '可以退货吗');
  assert.ok(res.length >= 1, '应召回售后政策');
  assert.equal(res[0].id, 'kb1');
  assert.ok(res.every(r => r.id !== 'kb2'), '不应召回无关的营业时间');
});

test('标签召回和标题精确命中优先于正文弱相关', () => {
  const kb = [
    { id: 'kbA', title: '通用说明', content: '我们提供正品保障与周到服务，欢迎咨询。', tags: ['服务'] },
    { id: 'kbB', title: '会员积分规则', content: '每消费一元累积一积分。', tags: ['积分', '会员'] },
  ];
  const res = retrieveKnowledge(mockStore(kb), '积分怎么算');
  assert.ok(res.length > 0);
  assert.equal(res[0].id, 'kbB');
});

test('英文型号与数字关键词可准确匹配', () => {
  const kb = [
    { id: 'x1', title: 'X200 无线耳机参数', content: '蓝牙 5.3 连接，续航 30 小时，支持快充。', tags: ['X200'] },
    { id: 'x2', title: 'Y99 键盘说明', content: '机械轴体，有线连接。', tags: [] },
  ];
  const res = retrieveKnowledge(mockStore(kb), 'x200 续航多久');
  assert.equal(res[0].id, 'x1');
});

test('纯停用疑问词不会误召回全部知识库', () => {
  const kb = [{ id: 'k1', title: '发票说明', content: '支持开具电子发票。', tags: [] }];
  const res = retrieveKnowledge(mockStore(kb), '请问');
  assert.equal(res.length, 0);
  const empty = tokenizeQuery('');
  assert.equal(empty.bigrams.length, 0);
});

test('阈值设置生效：高阈值过滤低分条目', () => {
  const kb = [
    { id: 'strong', title: '运费说明', content: '满 99 元包邮，偏远地区除外。', tags: ['运费'] },
    { id: 'weak', title: '购物须知', content: '偏远地区运费另算，详情请咨询客服。', tags: [] },
  ];
  const res = retrieveKnowledge(mockStore(kb, 20), '运费多少');
  assert.ok(res.length === 0 || res.every(r => r.score >= 20));
});

test('CSV 解析支持逗号、双引号转义与换行', () => {
  const csv = '\uFEFFtitle,content,category,tags\r\n"退货,退款政策","支持 ""七天"" 无理由\r\n退货",售后,"退货,退款"\r\n,空内容行,测试,';
  const rows = io.parseCsv(csv);
  assert.equal(rows.length, 3);
  assert.equal(rows[1][0], '退货,退款政策');
  assert.equal(rows[1][1], '支持 "七天" 无理由\r\n退货');

  const payload = io.parseImportPayload({ format: 'csv', data: csv });
  const res = io.validateCandidates(payload.candidates, p => p + '_test');
  assert.equal(res.error, '第 2 条缺少标题 title');
});

test('批量导入先全量校验：任一条不合法不产生部分有效列表', () => {
  const r1 = io.validateCandidates([
    { title: 'A', content: 'a', tags: 'x,y' },
    { title: '', content: 'missing title' },
  ], p => p + '_1');
  assert.ok(r1.error && r1.error.includes('第 2 条'));
  assert.equal(r1.valid, undefined);

  const r2 = io.validateCandidates([
    { title: '  A  ', content: '  内容  ', tags: '退货，退款' },
    { title: 'B', content: '正文', category: '售后' },
  ], p => p + '_1');
  assert.equal(r2.error, undefined);
  assert.equal(r2.valid.length, 2);
  assert.equal(r2.valid[0].title, 'A');
  assert.deepEqual(r2.valid[0].tags, ['退货', '退款']);
  assert.ok(r2.valid[0].id && r2.valid[1].id);
});

test('CSV 导出带 UTF-8 BOM 且包含特殊字符转义，可无损往返解析', () => {
  const items = [{ title: '标题,含逗号', category: '测试', tags: ['a', 'b'], content: '第一行\n第二行 "引号"' }];
  const csv = io.toCsv(items);
  assert.equal(csv.charCodeAt(0), 0xfeff);
  const parsed = io.parseImportPayload({ format: 'csv', data: csv });
  const check = io.validateCandidates(parsed.candidates, () => 'id');
  assert.equal(check.error, undefined);
  assert.equal(check.valid[0].title, items[0].title);
  assert.equal(check.valid[0].content, items[0].content);
  assert.deepEqual(check.valid[0].tags, ['a', 'b']);
});
