'use strict';

/**
 * 演示 FAQ 知识库种子脚本（幂等：只补缺失标题，不覆盖或清空已有知识）
 * 用法：
 *   node seed-faq.js                # 写入默认数据目录的默认租户
 *   node seed-faq.js --tenant <id>  # 写入指定租户
 */

const path = require('path');
const store = require('./store');

const DEMO_FAQS = [
  {
    title: '退货与换货政策',
    content: '自商品签收之日起 7 天内支持无理由退货，15 天内支持免费换货。申请时商品需保持完好、配件与赠品齐全、包装完整。退货审核通过后，款项将在 1-3 个工作日内按原支付路径退回。',
    tags: ['退货', '换货', '售后', '7天无理由', '退货运费'],
    category: '售后政策',
  },
  {
    title: '退货运费承担规则',
    content: '因商品质量问题、错发或漏发产生的退换货，来回运费均由商家承担；非质量问题（个人喜好、尺寸不合适等）的七天无理由退货，退回运费由买家自理，平台赠送的运费险可按保险规则抵扣。',
    tags: ['运费', '退货运费', '邮费', '运费险'],
    category: '售后政策',
  },
  {
    title: '发货时间与物流查询',
    content: '现货商品在每日 16:00 前付款的订单当天发出，16:00 后付款的订单次日 48 小时内发出（节假日顺延）。新疆、西藏、内蒙古等偏远地区 72 小时内发出。发货后可在“我的订单-物流详情”查看快递单号和实时轨迹。',
    tags: ['发货', '物流', '快递', '多久发货', '单号'],
    category: '物流配送',
  },
  {
    title: '发票开具说明',
    content: '本店所有商品均支持开具正规电子普通发票（可开个人或企业抬头，企业抬头需提供税号）。下单时在备注栏填写发票抬头和税号，或签收后联系客服补开，电子发票将在申请后 24 小时内发送到预留邮箱。',
    tags: ['发票', '开票', '报销', '税号'],
    category: '财务发票',
  },
  {
    title: '售后保修范围',
    content: '自营数码与家电类产品享受国家三包政策：整机保修 1 年，核心部件保修 3 年（以商品详情页标注为准）。非人为损坏（如自然故障）免费维修；人为摔坏、进水或私自拆机不在免费保修范围内，可提供付费维修报价。',
    tags: ['保修', '质保', '维修', '摔坏', '三包'],
    category: '售后政策',
  },
  {
    title: '价格保护与补差价',
    content: '自营商品支持签收后 7 天内价格保护。若您下单后商品在店铺内降价（不含秒杀、优惠券满减、平台补贴等非直接降价活动），可联系客服提供新价格截图申请退还差价，审核后 24 小时内原路退回。',
    tags: ['保价', '降价', '差价', '退差价'],
    category: '价格保障',
  },
];

function main() {
  const args = process.argv.slice(2);
  const tIdx = args.indexOf('--tenant');
  const tenantId = tIdx >= 0 ? args[tIdx + 1] : store.DEFAULT_TENANT_ID;
  const ts = store.getTenantStore(tenantId);

  const existing = ts.getKnowledge();
  const existingTitles = new Set(existing.map(k => k.title));
  const now = Date.now();
  let added = 0;
  for (const faq of DEMO_FAQS) {
    if (existingTitles.has(faq.title)) continue;
    ts.addKnowledge({ id: `kb_demo_${added}_${Math.random().toString(36).slice(2, 7)}`, ...faq, createdAt: now, updatedAt: now });
    added++;
  }
  console.log(`租户 ${tenantId} 演示 FAQ 就绪：新增 ${added} 条，现有共 ${ts.getKnowledge().length} 条知识。`);
}

if (require.main === module) main();
