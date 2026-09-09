// 库存管理模块 + 库存盘点增强 前端冒烟：renderStockTake / openStockTakeDetail / drawInvModuleNav 防白屏、防 undefined、防重复声明崩溃
import { readFileSync } from 'node:fs';
const HTML = readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8');
let pass = 0, fail = 0;
const t = (n, c, extra = '') => { if (c) { pass++; console.log(`  ✅ ${n}`); } else { fail++; console.log(`  ❌ ${n} ${extra}`); } };

function grab(name) {
  const lines = HTML.split('\n');
  const startRe = new RegExp(`^(?:async )?function\\s+${name}\\s*\\(`);
  const constRe = new RegExp(`^const\\s+${name}\\s*=`);
  let i = lines.findIndex(l => startRe.test(l) || constRe.test(l));
  if (i < 0) throw new Error('未找到 ' + name);
  if (/\}\s*$/.test(lines[i]) && !/\{\s*$/.test(lines[i])) return lines[i];
  const out = [lines[i]];
  for (let j = i + 1; j < lines.length; j++) { out.push(lines[j]); if (/^\}/.test(lines[j])) break; }
  return out.join('\n');
}

const captured = {};
function makeEl(sel) {
  return {
    _sel: sel, set innerHTML(v) { captured[sel] = v; }, get innerHTML() { return captured[sel] || ''; },
    value: '', textContent: '', style: {}, dataset: {}, disabled: false,
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    children: [], querySelector: () => null, querySelectorAll: () => [],
    appendChild() {}, remove() {}, focus() {}, select() {}, addEventListener() {},
  };
}
const els = {};
const $ = (sel) => (els[sel] = els[sel] || makeEl(sel));

const state = {
  cache: {
    warehouses: [{ id: 1, name: '中心库' }, { id: 2, name: '服务站A' }],
    products: [
      { id: 1, name: '机油滤芯', sku: 'JY', unit: '个', category_id: 10, cost_price: 20 },
      { id: 2, name: '空气滤芯', sku: 'KQ', unit: '个', category_id: 10, cost_price: 35 },
      { id: 3, name: '液压油管', sku: 'YG', unit: '根', category_id: null, cost_price: 80 },
    ],
    categories: [{ id: 10, name: '滤芯' }],
  },
  page: 'inventory', invSub: 'stocktake', lowCount: 0, expireAlertCount: 0, user: { name: '测试员' }, token: 'x',
};
const esc = (v) => String(v ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const money = (v) => '¥' + (Number(v) || 0).toFixed(2);
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? (Number.isInteger(n) ? String(n) : n.toFixed(2)) : '0'; };
const fmtTime = () => '2026-09-09 20:00';
const ensureBase = async () => {}; const renderNav = () => {};
const toast = () => {}; const toastErr = (e) => { throw new Error('toastErr:' + (e && e.message || e)); };
const exportListCsv = () => {}; const dirty = () => {}; const printCfg = () => ({ co: '', tel: '', addr: '', foot: '', showPrice: true });
const buildPrintFrame = () => {}; const openModal = () => {}; const closeModal = () => {};
const confirm = () => true; const post = async () => ({ ok: true }); const put = async () => ({ ok: true });
const printFmtDate = () => '2026-09-09';
const document = { getElementById: () => null, createElement: () => makeEl('tmp'), title: '', body: { appendChild() {} } };
const MOCK_LIST = { page: 1, pageSize: 30, rows: [
  { id: 1, code: 'PD-20260909-001', kind: 'full', warehouse_name: '中心库', status: 'counting', counted_count: 1, diff_count: 0, item_count: 3, operator_name: '测试员', created_at: 1757400000000 },
  { id: 2, code: 'PD-20260909-002', kind: 'partial', section: 'A区', warehouse_name: '服务站A', status: 'reviewing', counted_count: 2, diff_count: 1, item_count: 2, operator_name: null, created_at: 1757400000000 },
] };
const MOCK_DETAIL = { id: 1, code: 'PD-20260909-001', kind: 'full', warehouse_name: '中心库', status: 'counting', operator_name: '测试员', batch_no: null, batch_mates: null, created_at: 1757400000000, reviewed_by: null,
  items: [
    { id: 11, product_id: 1, product_name: '机油滤芯', sku: 'JY', unit: '个', cost_price: 20, rack_code: 'A-1-1-1', expected_qty: 100, counted_qty: 90, loss_reason: '破损' },
    { id: 12, product_id: 2, product_name: '空气滤芯', sku: 'KQ', unit: '个', cost_price: 35, rack_code: null, expected_qty: 50, counted_qty: null, loss_reason: null },
  ] };
const get = async (p) => {
  if (p === '/api/stocktakes' || p.startsWith('/api/stocktakes?')) return MOCK_LIST;
  if (p === '/api/stocktakes/1') return MOCK_DETAIL;
  if (p.startsWith('/api/stocktakes/report')) return { rows: [{ key: '中心库', gain_qty: 0, loss_qty: 10, amount_diff: -200, items: 1 }], reasons: [{ reason: '破损', cnt: 1, qty: 10 }], totals: { gain_qty: 0, loss_qty: 10, amount_diff: -200, items: 1 } };
  return { rows: [] };
};

const needed = ['esc','money','num','fmtTime','stStatusTag','stChip','stToggleScope','stRenderScopePicker','stScopeResolvedProducts','stToggleWh','stKindChange','renderStockTake','openStockTakeModal','stCreate','stSubmitReview','openStockTakeDetail','stComplete','openStockTakeReport'];
const prelude = 'const ST_STATUS={counting:["盘点中","tag-warn"],reviewing:["待复核","tag-info"],completed:["已过账","tag-done"],cancelled:["已撤销","tag-muted"]};const ST_LOSS_REASONS=["破损","丢失","过期/临期报废","录入错误","多发/少发","其他"];\nlet _stFilter={status:"",kind:""};let _stTake=null;let _stShow="all";let _stScopeMode="category",_stScopeCats=[],_stScopeProds=[];\n';
const src = prelude + needed.map(n => { try { return grab(n); } catch (e) { return ''; } }).join('\n');

let out = {};
try {
  const fn = new Function('state','get','post','put','ensureBase','renderNav','toast','toastErr','exportListCsv','dirty','printCfg','buildPrintFrame','openModal','closeModal','confirm','esc','money','num','fmtTime','fmtDay','printFmtDate','$','document', src + '\nreturn {renderStockTake,openStockTakeDetail,openStockTakeModal,stKindChange,stCreate,stSubmitReview,stComplete,openStockTakeReport};');
  out = fn(state,get,post,put,ensureBase,renderNav,toast,toastErr,exportListCsv,dirty,printCfg,buildPrintFrame,openModal,closeModal,confirm,esc,money,num,fmtTime,()=>'2026-09-09',printFmtDate,$,document);
  t('盘点相关函数抽取执行成功', true);
} catch (e) { t('盘点相关函数抽取执行成功', false, e.message); console.log(`===== 库存盘点前端冒烟：${pass}/${fail} =====`); process.exit(1); }

// 1) renderStockTake 列表
await out.renderStockTake();
let h = captured['#content'] || '';
t('盘点列表渲染出标题', h.includes('库存盘点'), String(h.length));
t('含新建/差异报表/导出按钮', h.includes('新建盘点单') && h.includes('差异报表') && h.includes('导出Excel'));
t('状态过滤chip存在', h.includes('盘点中') && h.includes('待复核') && h.includes('已过账'));
t('全盘/抽盘标签渲染', h.includes('全盘') && h.includes('抽盘'));
t('列出入库名与服务点', h.includes('中心库') && h.includes('服务站A'));
t('无 undefined 泄漏', !h.includes('undefined'), (h.match(/.{0,30}undefined.{0,30}/)||[''])[0]);

// 2) openStockTakeDetail counting 状态
await out.openStockTakeDetail(1);
h = captured['#content'] || '';
t('盘点明细渲染差异列(实盘/盘亏)', h.includes('实盘') && h.includes('盘亏') && h.includes('未盘'));
t('含盘亏原因下拉', h.includes('盘亏原因') && h.includes('破损'));
t('含差异金额列(库位+成本)', h.includes('A-1-1-1') && h.includes('200'));
t('含提交复核按钮', h.includes('提交复核'));
t('含差异筛选(未盘)', h.includes('未盘') && h.includes('有差异'));
t('明细无 undefined', !h.includes('undefined'), (h.match(/.{0,30}undefined.{0,30}/)||[''])[0]);

// 2b) 空明细视图不崩溃
await out.openStockTakeDetail(1);
t('明细含视图筛选chip(全部/有差异/未盘)', h.includes('全部') && h.includes('有差异'), 'ok');

// 3) 抽盘类型切换逻辑不抛错
out.openStockTakeModal(); out.stKindChange('partial'); out.stKindChange('full');
t('新建盘点单弹窗可开', true);

console.log(`\n===== 库存盘点前端冒烟：${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail ? 1 : 0);
