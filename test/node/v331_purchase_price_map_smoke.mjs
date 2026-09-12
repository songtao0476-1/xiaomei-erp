// v3.31 冒烟：采购开单进阶——供应商历史采购价自动带出（最近价/均价/次数提示）
import { readFileSync } from 'node:fs';
const HTML = readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8');
const STORE = readFileSync(new URL('../../worker/src/store.js', import.meta.url), 'utf8');
const INDEX = readFileSync(new URL('../../worker/src/index.js', import.meta.url), 'utf8');
let pass = 0, fail = 0;
const t = (n, c, extra = '') => { if (c) { pass++; console.log(`  OK ${n}`); } else { fail++; console.log(`  FAIL ${n} ${extra}`); } };

// 1) 采购单供应商下拉联动历史价
t('采购开单供应商 onchange 绑定 onPurPartyChange',
  HTML.includes("${isP?'onchange=\"onPurPartyChange(this)\"'"),
  '供应商下拉未启用采购历史价联动');
t('onPurPartyChange 函数已定义',
  /async function onPurPartyChange\(sel\)\{/.test(HTML),
  '缺少 onPurPartyChange');
t('onPurPartyChange 拉取供应商历史价接口',
  HTML.includes("get('/api/purchase-price-map?supplier_id='+v)"),
  '未调用 purchase-price-map 接口');
t('onPurPartyChange 仅覆盖空价/成本价行（保留手改价）',
  HTML.includes("Math.abs(cur-def)<0.001") && HTML.includes("map[it.product_id]!=null"),
  '缺少手改价保护逻辑');

// 2) 选品带价：采购最近价优先于成本
t('oiChange 采购单历史最近采购价优先',
  HTML.includes("const purM=(curOrderType==='purchase'&&curOrderExtras&&curOrderExtras.purPriceMap)?curOrderExtras.purPriceMap:null;"),
  'oiChange 缺少采购历史价分支');

// 3) 行内「上次¥/均价」提示 + 点击回填
t('renderOrderItems 采购行渲染历史价提示',
  HTML.includes('上次¥${num(pm.last)}'),
  '行内缺少历史价提示');
t('提示含均价与次数',
  HTML.includes("pm.count>1?(' · 均价¥'+num(pm.avg)+'（'+pm.count+'次）'):''"),
  '提示缺少均价/次数');
t('usePurPrice 点击回填函数已定义',
  /function usePurPrice\(i,price\)\{/.test(HTML),
  '缺少 usePurPrice');

// 4) 复制采购单：空价行兜底最近采购价
t('copyOpenOrder 复制采购单同步历史价',
  HTML.includes("if(type==='purchase' && party){"),
  '复制采购单未同步历史价');
t('复制采购单空价行用最近采购价兜底',
  HTML.includes("!Number(it.price||0)&&curOrderExtras.purPriceMap[it.product_id]!=null"),
  '复制采购单缺少空价兜底');

// 5) 后端：聚合函数 + 路由
t('store.js 导出 supplierPriceMap',
  STORE.includes('export async function supplierPriceMap('),
  'store.js 缺少 supplierPriceMap');
t('聚合 SQL 只统计已确认单且按供应商过滤',
  STORE.includes("po.supplier_id=? AND po.status='confirmed'"),
  '聚合 SQL 条件缺失');
t('index.js 注册 /api/purchase-price-map',
  INDEX.includes("p === '/api/purchase-price-map'"),
  '路由未注册');
t('index.js 引入 supplierPriceMap',
  INDEX.includes('supplierPriceMap,') || /supplierPriceMap\s+as\s+\w+/.test(INDEX),
  'import 缺失');

// 6) 无后端迁移面（纯查询接口，不触碰既有回归点）
t('v3.30 打印预览回归：showPrice 条件仍生效',
  HTML.includes('const showPrice=cfg.showPrice!==false;'),
  'showPrice 回归被破坏');
t('v3.30 物料卡打印预览回归（v3.39 专用弹窗等价实现）',
  HTML.includes('function renderMcardPrintModal()')
  && HTML.includes('onclick="openMcardPrint(${p.id})"')
  && HTML.includes('onclick="mcardPrintNow()"'),
  '物料卡打印回归被破坏');

console.log(`\nresult: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
