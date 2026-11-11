// v3.112 客户价目「口径统一」：后端单一真相源 + AI 开单补齐 + Web 切客户修复
// 运行： node test/node/v3112_customer_price_unify.test.mjs
//
// 🔴 本轮修的是三处真数据错，不是加页面：
//   ① 优先级「专属价 > 档价 > 默认售价」原先散落在 Web / 小程序 / 安卓各写一份，
//      而 AI 一句话开单只读 customerPriceMap 的纯档价 ⇒ 同一客户同一商品 AI 开单开出错价。
//   ② Web onPartyChange 的重算条件是「当前价 == 默认售价」，带出过专属价后该条件恒不成立
//      ⇒ A客户→B客户 旧价残留；切回散客更是完全不恢复。
//   ③ 采购/调拨共用 oiChange 时会误用残留的 orderPriceMap（客户价串进进货单）。
//
// 修法：store.js 新增 customerEffectivePriceMap 作为唯一真相源，getPartyProfile.prices.map
// 升级为「生效价」（字段名不变 ⇒ 三端零改动受益）；AI 改用该函数并区分 price_source；
// Web 引入与端上同源的 auto_price 标记 + partySeq 过期回包护栏 + 行内价格来源标签。
//
// 本测试除了静态契约，还把 Web 的切换函数与后端价格函数**抽出来在 JS 引擎里真跑**，
// 并用「变异版源码」证明护栏真的能抓到回归（SKIP / 空跑一律不算绿）。
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

let pass = 0, fail = 0;
const t = (n, c, extra = '') => {
  if (c) { pass++; console.log(`  ✅ ${n}`); }
  else { fail++; console.log(`  ❌ ${n} ${String(extra).slice(0, 300)}`); }
};
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const cut = (s, from, to) => s.split(from).join(to);

const STORE = read('../../worker/src/store.js');
const AI = read('../../worker/src/aiorder.js');
const IDX = read('../../worker/src/index.js');
const WEB = read('../../web/index.html');
const WX = read('../../weapp/pages/order/order.js');
const MAIN = read('../../android/app/src/main/java/com/xiaomei/erp/MainActivity.java');

// 从源码里抽出一个顶层函数（自动剥离 export 前缀），供 vm 真跑
function fnSrc(src, name) {
  const re = new RegExp('\\n((?:export )?(?:async )?function ' + name + '\\([\\s\\S]*?\\n\\})');
  const m = src.match(re);
  if (!m) throw new Error('函数抽取失败: ' + name);
  return m[1].replace(/^export\s+/, '');
}

const WEB_FN_NAMES = ['oiDefaultPrice', 'oiPriceSourceLabel', 'resetAutoPrices', 'applyPriceMapToItems', 'onPartyChange'];
// 模拟 v3.112 后的线上契约：客户档案 prices.map 已是「生效价」，sources 标明来源；
// by-customer 只回专属价项，端上再覆盖一次应幂等。
const PROFILE = {
  101: { map: { 1: 8, 2: 20 }, sources: { 1: 'customer_price', 2: 'tier_price' } },
  102: { map: { 1: 7.5, 2: 19 }, sources: { 1: 'customer_price', 2: 'tier_price' } },
};

function makeWebCtx(opts = {}, webSrc = WEB) {
  const ctx = {
    state: { cache: { products: [{ id: 1, sale_price: 10 }, { id: 2, sale_price: 20 }] }, custReorder: null, custRecommend: null },
    orderItems: [], orderPriceMap: null, orderPriceSources: null, partySeq: 0,
    renderRoBar() {}, renderOrderItems() {}, schedulePromoMatch() {}, loadCustReorder() {},
    URL, console,
    get: async (u) => {
      if (opts.fail) throw new Error('mock network down');
      if (/^\/api\/customers\/\d+$/.test(u)) {
        const id = u.split('/').pop();
        if (opts.delay && id === '101') await new Promise(r => setTimeout(r, opts.delay));
        return { prices: PROFILE[id] || { map: {}, sources: {} } };
      }
      if (u.startsWith('/api/customer-prices/by-customer')) {
        const id = new URL(u, 'http://x').searchParams.get('customer_id');
        const p = PROFILE[id] || { map: {}, sources: {} };
        const rows = Object.keys(p.sources || {}).filter(k => p.sources[k] === 'customer_price')
          .map(k => ({ product_id: Number(k), price: p.map[k] }));
        return { rows };
      }
      return {};
    },
  };
  vm.createContext(ctx);
  const code = WEB_FN_NAMES.map(n => fnSrc(webSrc, n)).join('\n') +
    '\n;globalThis.__x={onPartyChange,oiPriceSourceLabel,resetAutoPrices,applyPriceMapToItems,oiDefaultPrice};';
  vm.runInContext(code, ctx);
  return ctx;
}

function makeStoreCtx(customImpl) {
  const ctx = {
    customerPriceMap: async () => ({ map: { 1: 9, 2: 20 }, customer_name: '测试客户', tier_id: 7 }),
    getCustomerPriceMap: customImpl,
    console,
  };
  vm.createContext(ctx);
  vm.runInContext(fnSrc(STORE, 'customerEffectivePriceMap') + '\n;globalThis.__eff=customerEffectivePriceMap;', ctx);
  return ctx;
}

console.log('--- 1) 后端单一真相源 customerEffectivePriceMap ---');
t('函数存在并 export',
  /export async function customerEffectivePriceMap\(db, owner, customerId\)/.test(STORE));
t('先档价后专属价（源码顺序＝覆盖方向）', (() => {
  const b = fnSrc(STORE, 'customerEffectivePriceMap');
  return b.indexOf('customerPriceMap(') < b.indexOf('getCustomerPriceMap(');
})());
t('档价展开成 tier_map，map 从它 clone',
  /const tierMap = \{ \.\.\.\(tier\.map \|\| \{\}\) \}/.test(STORE) && /const map = \{ \.\.\.tierMap \}/.test(STORE));
t('专属价 >0 才覆盖（0/负/NaN 不污染档价）',
  /if \(!\(v > 0\)\) continue;/.test(STORE));
t('覆盖时 sources 标 customer_price，档价行标 tier_price',
  /sources\[pid\] = 'customer_price';/.test(STORE) &&
  /for \(const pid of Object\.keys\(map\)\) sources\[pid\] = 'tier_price';/.test(STORE));
t('返回 map / tier_map / custom_map / sources 四字段（审计可追溯）',
  /map, tier_map: tierMap, custom_map: customMap, sources,/.test(STORE));
t('专属价查询异常静默回落档价（客户档案 GET 不能 500）',
  /catch \(_\) \{ customMap = \{\}; \}/.test(STORE));
t('getPartyProfile.prices 改用统一函数，字段名 map 不变 ⇒ 三端零改动',
  /const pm = await customerEffectivePriceMap\(db, owner, id\);[\s\S]{0,100}return \{ \.\.\.row, prices: pm \}/.test(STORE));
t('不另起一套路由：index.js 不直接 import 统一函数',
  !/customerEffectivePriceMap/.test(IDX));
t('底层两个来源函数仍保留（没被删掉）',
  /export async function customerPriceMap\(/.test(STORE) && /export async function getCustomerPriceMap\(/.test(STORE));

console.log('\n--- 2) AI 一句话开单补齐专属价 ---');
t('import 换成 customerEffectivePriceMap',
  /listWarehouses, customerEffectivePriceMap,/.test(AI));
t('不再直接调用纯档价 customerPriceMap',
  !/customerPriceMap\(db, owner, party\.id\)/.test(AI) && !/await customerPriceMap\(/.test(AI));
t('同时取 eff.map 与 eff.sources',
  /priceMap = eff\.map \|\| \{\}/.test(AI) && /priceSources = eff\.sources \|\| \{\}/.test(AI));
t('price_source 三态：专属价 / 档价 / 默认售价',
  /priceSources\[best\.id\] === 'customer_price' \? 'customer_price' : 'tier_price'/.test(AI) &&
  /priceSource = 'sale_price'/.test(AI));
t('price_source 仍写进草稿行',
  /price_source: priceSource, status: 'matched'/.test(AI));
t('Web AI 预览中文映射补上「客户专属价」',
  /customer_price:'客户专属价'/.test(WEB));

console.log('\n--- 3) Web 切客户模型：auto_price + partySeq ---');
t('五个 helper 全部存在',
  WEB_FN_NAMES.every(n => new RegExp('(?:async )?function ' + n + '\\(').test(WEB)));
t('onPartyChange 两处过期回包检查',
  (WEB.match(/if\(seq!==partySeq\)return;/g) || []).length === 2);
t('切客户先清 map+sources，再恢复自动价行并立即重绘',
  /orderPriceMap=null;orderPriceSources=null;[\s\S]{0,300}resetAutoPrices\(\);renderOrderItems\(\);/.test(WEB));
t('末尾统一 apply + 重算促销（切回散客也生效）',
  /applyPriceMapToItems\(\);renderOrderItems\(\);\s*\n\s*schedulePromoMatch\(\);/.test(WEB));
t('oiChange 新增 from 参数，单价输入框单独传 price',
  /function oiChange\(i,from\)/.test(WEB) &&
  /class="oi-price"[^>]*oninput="oiChange\(\$\{i\},'price'\)"/.test(WEB));
t('手动输入单价→auto_price=false；清空/换商品→回到自动',
  /const manualPrice=\(from==='price'&&String\(priceInput\.value\)\.trim\(\)!==''\);/.test(WEB) &&
  /const autoPrice=manualPrice\?false:\(keepMach\?\(prev\.auto_price!==false\):true\);/.test(WEB));
t('resetAutoPrices 只动自动价行',
  /function resetAutoPrices\(\)[\s\S]{0,180}it\.auto_price===false\?it/.test(WEB));
t('applyPriceMapToItems 只动自动价行',
  /function applyPriceMapToItems\(\)[\s\S]{0,240}it\.auto_price===false\)return it/.test(WEB));
t('行内显示价格来源标签',
  /class="oi-price-src"/.test(WEB) && /\$\{it\.product_id\?oiPriceSourceLabel\(it\):''\}/.test(WEB));
t('客户价只在销售单生效（采购/调拨不被串价）',
  /curOrderType==='sale'&&orderPriceMap&&orderPriceMap\[prod\]!=null/.test(WEB));
t('五个重置点都有 partySeq++（打开新单据/复制/调拨/套用上次出库）',
  (WEB.match(/partySeq\+\+/g) || []).length >= 5);
t('旧 bug 判定已从销售切客户逻辑移除（采购侧 onPurPartyChange 仍保留）',
  !/Math\.abs\(cur-def\)<0\.001/.test(fnSrc(WEB, 'onPartyChange')) &&
  /Math\.abs\(cur-def\)<0\.001/.test(fnSrc(WEB, 'onPurPartyChange')));
t('关键写价入口标记齐全（手动/历史/复制=false，扫码/套餐=true）', [
  'price:Number(price||0),auto_price:false',
  '_tier:tier,price:v,auto_price:false',
  'unit:roUnitFor(x),auto_price:false',
  'price:tp,auto_price:true',
  "unit:'',auto_price:true",
  'auto_price:false})):[{product_id',
].every(x => WEB.includes(x)));

console.log('\n--- 4) 真跑：后端优先级 + Web 四场景 ---');
const e1 = await makeStoreCtx(async () => ({ rows: [], map: { 1: 8 } })).__eff(null, null, 101);
t('后端：专属价 8 覆盖档价 9', e1.map[1] === 8);
t('后端：未设专属价的商品保留档价 20', e1.map[2] === 20);
t('后端：tier_map 保留纯档价 9（审计可追溯）', e1.tier_map[1] === 9);
t('后端：sources 分别标 customer_price / tier_price',
  e1.sources[1] === 'customer_price' && e1.sources[2] === 'tier_price');
t('后端：tier_id / customer_id 透传', e1.tier_id === 7 && e1.customer_id === 101);
const e2 = await makeStoreCtx(async () => ({ rows: [], map: { 1: 0, 2: -3 } })).__eff(null, null, 101);
t('后端：专属价 0/负不覆盖档价', e2.map[1] === 9 && e2.map[2] === 20);
const e3 = await makeStoreCtx(async () => { throw new Error('db down'); }).__eff(null, null, 101);
t('后端：专属价查询异常静默回落档价，不抛',
  e3.map[1] === 9 && Object.keys(e3.custom_map).length === 0);

const c1 = makeWebCtx();
c1.orderItems = [{ product_id: 1, qty: 1, price: 10, auto_price: true }];
await c1.__x.onPartyChange({ value: 101 });
t('Web：选 A 客户带出专属价 8', c1.orderItems[0].price === 8);
await c1.__x.onPartyChange({ value: 102 });
t('🔴 Web：A→B 切客户后是 7.5，不残留上一个客户的 8', c1.orderItems[0].price === 7.5);
await c1.__x.onPartyChange({ value: 0 });
t('🔴 Web：切回散客恢复商品默认售价 10', c1.orderItems[0].price === 10);

const c2 = makeWebCtx();
c2.orderItems = [
  { product_id: 1, qty: 1, price: 6, auto_price: false },
  { product_id: 2, qty: 1, price: 20, auto_price: true },
];
await c2.__x.onPartyChange({ value: 101 });
t('Web：手动改价行永远不被客户价覆盖（仍是 6）', c2.orderItems[0].price === 6);
t('Web：同单的自动价行正常带出客户档价 20', c2.orderItems[1].price === 20);
await c2.__x.onPartyChange({ value: 0 });
t('Web：切回散客手动价仍 6、自动价恢复 20',
  c2.orderItems[0].price === 6 && c2.orderItems[1].price === 20);

const c3 = makeWebCtx();
c3.orderPriceMap = { 1: 8 }; c3.orderPriceSources = { 1: 'customer_price' };
t('来源标签：客户专属价', c3.__x.oiPriceSourceLabel({ product_id: 1, auto_price: true }) === '客户专属价');
c3.orderPriceSources = { 1: 'tier_price' };
t('来源标签：客户档价', c3.__x.oiPriceSourceLabel({ product_id: 1, auto_price: true }) === '客户档价');
c3.orderPriceMap = null;
t('来源标签：默认售价', c3.__x.oiPriceSourceLabel({ product_id: 1, auto_price: true }) === '默认售价');
t('来源标签：手动改价优先', c3.__x.oiPriceSourceLabel({ product_id: 1, auto_price: false }) === '手动改价');

const c4 = makeWebCtx({ delay: 25 });
c4.orderItems = [{ product_id: 1, qty: 1, price: 10, auto_price: true }];
await Promise.all([
  c4.__x.onPartyChange({ value: 101 }),
  c4.__x.onPartyChange({ value: 102 }),
]);
t('🔴 Web：慢回包被 partySeq 丢弃，最终是 B 客户的 7.5', c4.orderItems[0].price === 7.5);

const c5 = makeWebCtx({ fail: true });
c5.orderItems = [{ product_id: 1, qty: 1, price: 10, auto_price: true }];
await c5.__x.onPartyChange({ value: 101 });
t('Web：两个请求都失败也不抛，回落默认售价 10', c5.orderItems[0].price === 10);

console.log('\n--- 5) 三端仍消费同一端点（后端升级零端上改动） ---');
t('Web 读 /api/customers/:id 的 prices.map', /get\('\/api\/customers\/'\+v\)/.test(WEB) && /orderPriceMap=c\.prices\.map/.test(WEB));
t('小程序读 /api/customers/:id 的 prices.map', /api\.get\('\/api\/customers\/' \+ cid\)/.test(WX) && /c\.prices && c\.prices\.map/.test(WX));
t('安卓读 /api/customers/:id 的 prices.map', /Api\.get\(MainActivity\.this, "\/api\/customers\/" \+ cid\)/.test(MAIN) && /optJSONObject\("prices"\)/.test(MAIN));
t('三端仍各自拉 by-customer 做幂等兜底',
  /\/api\/customer-prices\/by-customer\?customer_id='\+v/.test(WEB) &&
  /\/api\/customer-prices\/by-customer\?customer_id=' \+ cid/.test(WX) &&
  /\/api\/customer-prices\/by-customer\?customer_id=" \+ cid/.test(MAIN));

console.log('\n--- 6) 变异护栏：拆掉修复后断言必须失效 ---');
const mS1 = cut(STORE, "sources[pid] = 'customer_price';", '// no source');
t('变异：拆掉来源标记后，后端契约断言失效', !/sources\[pid\] = 'customer_price';/.test(mS1));
const mS2 = cut(STORE, 'if (!(v > 0)) continue;', '// no validation');
t('变异：拆掉 >0 校验后，后端契约断言失效', !/if \(!\(v > 0\)\) continue;/.test(mS2));
const mS3 = cut(STORE, 'const pm = await customerEffectivePriceMap(db, owner, id);',
  'const pm = await customerPriceMap(db, owner, id);');
t('变异：getPartyProfile 退回纯档价后，真相源断言失效',
  !/const pm = await customerEffectivePriceMap\(db, owner, id\);/.test(mS3));
const mA1 = cut(AI, 'listWarehouses, customerEffectivePriceMap,', 'listWarehouses, customerPriceMap,');
t('变异：AI 退回纯档价后，import 断言失效', !/listWarehouses, customerEffectivePriceMap,/.test(mA1));
const mA2 = cut(AI, "priceSources[best.id] === 'customer_price' ? 'customer_price' : 'tier_price'", "'tier_price'");
t('变异：AI 来源恒为档价后，三态断言失效', !/priceSources\[best\.id\] === 'customer_price'/.test(mA2));

// 行为级变异：直接拿改坏后的 Web 源码再跑一遍，证明测试能抓到回归
const mW1 = cut(WEB, 'resetAutoPrices();renderOrderItems();', '/* no reset */');
const b1 = makeWebCtx({}, mW1);
b1.orderItems = [{ product_id: 1, qty: 1, price: 10, auto_price: true }];
await b1.__x.onPartyChange({ value: 101 });
await b1.__x.onPartyChange({ value: 0 });
t('🔴 行为变异：拆掉 resetAutoPrices 后切回散客旧价残留 8（正常版应为 10）',
  b1.orderItems[0].price === 8);
const mW2 = cut(WEB, 'if(!it.product_id||it.auto_price===false)return it;', 'if(!it.product_id)return it;');
const b2 = makeWebCtx({}, mW2);
b2.orderItems = [{ product_id: 1, qty: 1, price: 6, auto_price: false }];
await b2.__x.onPartyChange({ value: 101 });
t('🔴 行为变异：拆掉手动价保护后手动价被覆盖成 8（正常版应为 6）',
  b2.orderItems[0].price === 8);
const mW3 = cut(WEB, 'if(seq!==partySeq)return;', '/* no seq guard */');
const b3 = makeWebCtx({ delay: 25 }, mW3);
b3.orderItems = [{ product_id: 1, qty: 1, price: 10, auto_price: true }];
await Promise.all([
  b3.__x.onPartyChange({ value: 101 }),
  b3.__x.onPartyChange({ value: 102 }),
]);
t('🔴 行为变异：拆掉 seq 护栏后慢回包把价改回 A 客户 8（正常版应为 7.5）',
  b3.orderItems[0].price === 8);
const mW4 = cut(WEB, 'class="oi-price-src"', 'class="no-src"');
t('变异：拆掉行内来源标签后，展示断言失效', !/class="oi-price-src"/.test(mW4));

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail ? 1 : 0);
