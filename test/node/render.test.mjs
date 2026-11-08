// 前端渲染冒烟测试（v3.0 批次/健康度面板）
// 从 index.html 抽取真实函数源码，在最小 DOM stub 中执行，断言关键节点渲染成功（防白屏/防 undefined 崩溃）
import { readFileSync } from 'node:fs';

const HTML = readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8');
let pass = 0, fail = 0;
const t = (n, c, extra = '') => { if (c) { pass++; console.log(`  ✅ ${n}`); } else { fail++; console.log(`  ❌ ${n} ${extra}`); } };

// 按「行首 function/async function 开始 → 行首 } 结束」抽取顶层函数
function grab(name) {
  const lines = HTML.split('\n');
  const startRe = new RegExp(`^(?:async )?function\\s+${name}\\s*\\(`);
  const constRe = new RegExp(`^const\\s+${name}\\s*=`);
  let i = lines.findIndex(l => startRe.test(l) || constRe.test(l));
  if (i < 0) throw new Error('未找到函数 ' + name);
  // 单行函数（首行即以 } 收尾）直接返回，避免误吞后续语句
  if (/\}\s*$/.test(lines[i]) && !/\{\s*$/.test(lines[i])) return lines[i];
  const out = [lines[i]];
  for (let j = i + 1; j < lines.length; j++) {
    out.push(lines[j]);
    if (/^\}/.test(lines[j])) break;
  }
  return out.join('\n');
}

const captured = {};
function makeEl(sel) {
  return {
    _sel: sel,
    set innerHTML(v) { captured[sel] = v; },
    get innerHTML() { return captured[sel] || ''; },
    value: '', textContent: '', style: {}, dataset: {},
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    children: [], querySelector: () => null, querySelectorAll: () => [],
    appendChild() {}, remove() {}, focus() {}, select() {}, addEventListener() {},
  };
}
const els = {};
const $ = (sel) => (els[sel] = els[sel] || makeEl(sel));

// —— mock 数据 ——
const MOCK_BATCHES = {
  page: 1, pageSize: 50,
  rows: [
    { id: 1, product_name: '鲜牛奶', sku: 'MLK-500', batch_no: 'B02', warehouse_name: '主仓', qty: 50, unit: '盒', cost: 3.2, amount: 160, produced_at: '2026-09-01', expire_at: '2026-09-18', days_left: 10, status_key: 'd30', status_label: '30天内到期' },
    { id: 2, product_name: '酸奶', sku: 'YGT', batch_no: 'B09', warehouse_name: '主仓', qty: 7, unit: '杯', cost: 4, amount: 28, produced_at: '2026-08-01', expire_at: '2026-09-01', days_left: -7, status_key: 'expired', status_label: '已过期' },
  ],
};
const MOCK_EXPIRING = {
  days: 30, alert_count: 2, alert_value: 188,
  buckets: {
    expired: { count: 1, qty: 7, value: 28 }, d7: { count: 0, qty: 0, value: 0 },
    d30: { count: 1, qty: 50, value: 160 }, d90: { count: 0, qty: 0, value: 0 },
    ok: { count: 3, qty: 120, value: 400 }, none: { count: 0, qty: 0, value: 0 },
  },
  rows: MOCK_BATCHES.rows,
};
const MOCK_HEALTH = {
  now: Date.now(), slow_days: 90, window_days: 90, total_qty: 137, total_value: 939.13, sku_count: 3,
  aging: [
    { key: 'lt30', label: '30天内有动销', count: 1, qty: 137, value: 539.13, ratio: 57.4 },
    { key: 'd30_90', label: '30-90天未动', count: 1, qty: 20, value: 400, ratio: 42.6 },
    { key: 'd90_180', label: '90-180天未动', count: 0, qty: 0, value: 0, ratio: 0 },
    { key: 'gt180', label: '180天以上未动', count: 0, qty: 0, value: 0, ratio: 0 },
  ],
  slow: { count: 1, qty: 20, value: 400, ratio_value: 42.6 },
  turnover: { days: 62, cogs_window: 1363.2, avg_daily_cogs: 15.15 },
  top_slow: [{ product_id: 3, name: '陈年老货', sku: 'OLD-1', unit: '箱', qty: 20, cost: 20, value: 400, age_days: 120, last_out_at: null, out_qty_window: 0 }],
};

const state = {
  cache: { warehouses: [{ id: 1, name: '主仓' }], products: [{ id: 1, name: '鲜牛奶', unit: '盒', sku: 'MLK-500', cost_price: 3.2, sale_price: 5, track_batch: 1, shelf_life_days: 180 }], categories: [] },
  batchF: { q: '', warehouse_id: '', status: '', days: 30, page: 1 },
  expireAlertCount: 0, lowCount: 0, batchRows: [], page: 'batches', token: 'x',
};
const get = async (p) => {
  if (p.startsWith('/api/batches/expiring')) return MOCK_EXPIRING;
  if (p.startsWith('/api/batches?')) return MOCK_BATCHES;
  if (p.startsWith('/api/reports/inventory-health')) return MOCK_HEALTH;
  return { rows: [] };
};
const post = async () => ({ created: 1, ok: true });
const put = async () => ({});
const ensureBase = async () => {};
const renderNav = () => {};
const toast = () => {}; const toastErr = () => {};
const exportListCsv = () => {}; const exportRowsCsv = () => {};
const confirm = () => true;
const debounce = (fn) => fn;
const document = { getElementById: () => null, createElement: () => makeEl('tmp'), title: '' };

// —— 组装并执行 ——
const src = 'let curOrderType="purchase";\n' + [
  grab('esc'), grab('money'), grab('num'), grab('fmtDay'),
  grab('batchFilter'), grab('batchQInput'), grab('batchSet'), grab('batchPage'), grab('expTagClass'),
  grab('renderBatches'), grab('healthHtml'), grab('expiringHtml'), grab('batchLineHtml'),
].join('\n');

let renderBatches, healthHtml, expiringHtml, batchLineHtml;
try {
  // v3.80：money() 现在读 window.__sysCur / __sysMoneyDigits（币种设置），沙箱必须注入 window；
  // 传空对象即可走函数内的 ¥ / 2 位默认分支，不需要伪造完整浏览器。
  const fn = new Function('state', 'get', 'post', 'put', 'ensureBase', 'renderNav', 'toast', 'toastErr',
    'exportListCsv', 'exportRowsCsv', 'confirm', 'debounce', '$', 'document', 'window',
    src + '\nreturn {renderBatches, healthHtml, expiringHtml, batchLineHtml};');
  ({ renderBatches, healthHtml, expiringHtml, batchLineHtml } = fn(state, get, post, put, ensureBase, renderNav,
    toast, toastErr, exportListCsv, exportRowsCsv, confirm, debounce, $, document, {}));
  t('函数抽取并执行成功', true);
} catch (e) {
  t('函数抽取并执行成功', false, e.message);
  console.log(`\n===== 前端渲染冒烟：${pass} 通过 / ${fail + 1} 失败 =====`);
  process.exit(1);
}

// 1) 批次页
await renderBatches();
const html = captured['#content'] || '';
t('批次页渲染出容器', html.length > 500, String(html.length));
t('含「批次台账」标题', html.includes('批次台账'));
t('含四张预警卡', html.includes('已过期') && html.includes('7 天内到期') && html.includes('8-30 天到期') && html.includes('30 天以上'));
t('渲染批次行 B02/鲜牛奶', html.includes('B02') && html.includes('鲜牛奶'));
t('到期日与剩余天数渲染', html.includes('2026-09-18') && html.includes('10'));
t('过期标红（tag-danger）', html.includes('tag-danger') && html.includes('已过期'));
t('含导出/初始化按钮', html.includes('导出Excel') && html.includes('补建初始批次'));
t('无 undefined 泄漏', !html.includes('undefined'), (html.match(/.{0,40}undefined.{0,40}/) || [''])[0]);
t('导航徽标已更新', state.expireAlertCount === 2, String(state.expireAlertCount));

// 2) 健康度面板
const hh = healthHtml(MOCK_HEALTH);
t('健康度面板：标题', hh.includes('库存健康度'));
t('健康度面板：货值/呆滞/周转', hh.includes('939.13') && hh.includes('42.6%') && hh.includes('62 天'));
t('健康度面板：库龄柱图 4 档', (hh.match(/class="chart-bar"/g) || []).length === 4, String((hh.match(/class="chart-bar"/g) || []).length));
t('健康度面板：压货明细', hh.includes('陈年老货') && hh.includes('呆滞'));
t('健康度面板无 undefined', !hh.includes('undefined'));
t('空数据返回空串不崩溃', healthHtml(null) === '' && healthHtml({ sku_count: 0 }) === '');

// 3) 临期面板
const eh = expiringHtml(MOCK_EXPIRING);
t('临期面板：标题', eh.includes('临期 / 过期预警'));
t('临期面板：批次行', eh.includes('B09') && eh.includes('酸奶'));
t('临期面板：预警货值', eh.includes('188'));
t('临期面板无 undefined', !eh.includes('undefined'));
t('临期空数据返回空串', expiringHtml({ buckets: {}, rows: [], alert_count: 0 }) === '');

// 4) 采购行批次输入
global.window = {};
const line = batchLineHtml(state.cache.products[0], { batch_no: 'B01' }, 0);
t('采购行批次输入：批号/生产/到期', line.includes('oi-batch') && line.includes('oi-prod-at') && line.includes('oi-exp-at'));
t('采购行批次输入：未启用批次时为空', batchLineHtml({ track_batch: 0 }, {}, 0) === '');

console.log(`\n===== 前端渲染冒烟：${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail ? 1 : 0);
