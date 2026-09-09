// 小莓ERP系统 —— Workers AI 智能层
// 自然语言问数：关键词路由到真实报表数据 + AI 口语化作答（AI 失败自动降级模板）
import { reportOverview, reportSalesByDay, reportTopProducts, reportLowStock } from './store.js';

const KEYWORDS = {
  forecast: ['预测', '未来', '下周', '预估', '备货', '趋势预测', '还会卖'],
  today: ['今日', '今天', '当天'],
  month: ['本月', '这个月', '当月'],
  low: ['低库存', '缺货', '补货', '不够', '预警', '库存不足'],
  top: ['热销', '最好卖', '销量', '排行', '爆款', '卖得最好'],
  payable: ['欠供应商', '应付', '欠款给', '供货商'],
  receivable: ['客户欠', '应收', '客户欠款', '赊账'],
  value: ['库存价值', '积压', '存货价值', '库存值'],
  overview: ['总览', '总体', '经营情况', '概览', '怎么样', '如何'],
};

export function detectIntent(q) {
  for (const [intent, kws] of Object.entries(KEYWORDS)) {
    if (kws.some(k => q.includes(k))) return { intent };
  }
  return { intent: 'overview' };
}

export async function aiAnswer(db, owner, question, AI, model, fallback) {
  const intent = detectIntent(question);
  let data;
  const ov = await reportOverview(db, owner);
  switch (intent.intent) {
    case 'forecast': {
      // 销售预测：直接复用 aiForecast（近14天趋势外推 + AI 备货建议）
      const fc = await aiForecast(db, owner, AI, model, fallback);
      return { intent: 'forecast', answer: fc.advice, data: fc, forecast: true };
    }
    case 'today': data = { today_sales: ov.today_sales }; break;
    case 'month': data = { month_sales: ov.month_sales }; break;
    case 'low': data = await reportLowStock(db, owner, 20); break;
    case 'top': data = await reportTopProducts(db, owner, 10); break;
    case 'payable': data = { payable: ov.payable }; break;
    case 'receivable': data = { receivable: ov.receivable }; break;
    case 'value': data = { inventory_value: ov.inventory_value }; break;
    case 'overview': data = ov; break;
    default: data = ov;
  }
  const answer = await genNarrative(question, intent.intent, data, AI, model, fallback);
  return { intent: intent.intent, answer, data };
}

async function genNarrative(question, intent, data, AI, model, fallback) {
  const ctx = JSON.stringify(data);
  const prompt = `你是小莓ERP系统 AI 经营助手。用一句简洁口语化中文回答，不要列表、不要解释过程。\n用户问题：${question}\n数据：${ctx}`;
  try {
    let out = await AI.run(model, { prompt, max_tokens: 220 });
    const t = out?.response || out?.text || out?.result;
    if (t && t.trim()) return t.trim();
    if (fallback) {
      out = await AI.run(fallback, { prompt, max_tokens: 220 });
      const t2 = out?.response || out?.text || out?.result;
      if (t2 && t2.trim()) return t2.trim();
    }
  } catch (e) { /* 降级 */ }
  return templateAnswer(intent, data);
}

function templateAnswer(intent, data) {
  switch (intent) {
    case 'today': return `今日销售额 ¥${fmt(data.today_sales)}。`;
    case 'month': return `本月销售额 ¥${fmt(data.month_sales)}。`;
    case 'low': return `当前有 ${Array.isArray(data) ? data.length : 0} 个商品低于安全库存，建议尽快补货。`;
    case 'top': return Array.isArray(data) && data[0] ? `最热销的是「${data[0].name}」，营收 ¥${fmt(data[0].revenue)}。` : '暂无销售数据。';
    case 'payable': return `应付供应商货款 ¥${fmt(data.payable)}。`;
    case 'receivable': return `客户应收欠款 ¥${fmt(data.receivable)}。`;
    case 'value': return `当前库存总价值约 ¥${fmt(data.inventory_value)}。`;
    default:
      if (data && data.products != null) return `在管商品 ${data.products} 个、仓库 ${data.warehouses} 个，今日销售额 ¥${fmt(data.today_sales)}，低库存预警 ${data.low_stock} 个。`;
      return '暂无数据，先录入一些商品和销售吧。';
  }
}

function fmt(n) { return Number(n || 0).toLocaleString('zh-CN', { maximumFractionDigits: 2 }); }

// 销售预测：基于近 14 天趋势做简单外推 + AI 解读
export async function aiForecast(db, owner, AI, model, fallback) {
  const rows = await reportSalesByDay(db, owner, 14);
  const totals = rows.map(r => Number(r.total));
  const avg = totals.length ? totals.reduce((a, b) => a + b, 0) / totals.length : 0;
  const last = totals.length ? totals[totals.length - 1] : 0;
  const trend = totals.length >= 2 ? (last - totals[0]) / (totals.length - 1) : 0;
  const next7 = Math.max(0, avg + trend * 3) * 7;
  const data = { avg_daily: avg, last_day: last, trend_daily: trend, forecast_next7: next7, recent: rows };
  let narrative = '';
  const prompt = `基于近14天销售（日均¥${fmt(avg)}，日趋势¥${fmt(trend)}），用一句中文给店主下周的备货/促销建议：`;
  try {
    let out = await AI.run(model, { prompt, max_tokens: 160 });
    narrative = out?.response || out?.text || out?.result || '';
    if (!narrative && fallback) { out = await AI.run(fallback, { prompt, max_tokens: 160 }); narrative = out?.response || out?.text || out?.result || ''; }
  } catch (e) {}
  return { ...data, advice: narrative.trim() || `按当前趋势，未来7天预计销售约 ¥${fmt(next7)}，建议据此安排补货。` };
}
