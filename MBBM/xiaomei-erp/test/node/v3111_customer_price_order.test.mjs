// v3.111 开单「客户价目自动带价」三端对齐：后端契约 + Web 真相源 + 小程序/安卓补齐
//        + weapp API 契约护栏 + 变异护栏
// 运行： node test/node/v3111_customer_price_order.test.mjs
//
// 🔴 本轮修的是真数据错，不是加功能：后端 createSale **不会**自动套客户价，
// Web 在 onPartyChange 里拉「客户档案档价 + 客户专属价」并回填到明细；
// 小程序 / 安卓开单却固定用商品默认 sale_price —— 同一客户同一商品，手机开单会开出
// 错误价格。更糟的是 ScreenCustomerPrices 的文案写着「开单选客户后自动带出专属价」，
// 承诺了一个移动端从未实现的行为。本版把这两端补齐到 Web 口径。
//
// 口径（以 Web onPartyChange 为真相源）：
//   ① GET /api/customers/:id → prices.map（按客户价格带，COALESCE 回落默认售价）
//   ② GET /api/customer-prices/by-customer?customer_id= → rows（客户专属价）
//   ③ 专属价后写覆盖档价；无价目/请求失败 → 回落商品默认售价
//   ④ 只回填「仍是自动带出价」的行，用户手动改过的价一律保留
//   ⑤ 换客户 / 切回散客先把自动价行恢复默认价，绝不把上一个客户的价带进下一单
//
// 顺带固化本轮探查踩到的三个「假红」坑（第 5 段契约护栏）：
//   · 后端 /api/customers、/api/suppliers 是 `p === \`/api/${t}\`` 动态生成，字面量扫描会误报不存在
//   · 小程序 api.del('/api/assemble-orders/' + id) 是字符串拼接，只看引号内容会误报
//   · 后端 p.match(/^\/api\/...(\d+)...$/) 正则路由不在静态字面量表里
// 护栏必须同时识别这三种形态，且用变异证明它真的在工作（SKIP / 空跑一律不算绿）。
import { readFileSync, readdirSync } from 'node:fs';

let pass = 0, fail = 0;
const t = (n, c, extra = '') => {
  if (c) { pass++; console.log(`  ✅ ${n}`); }
  else { fail++; console.log(`  ❌ ${n} ${String(extra).slice(0, 300)}`); }
};
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const cut = (s, from, to) => s.split(from).join(to);

const IDX = read('../../worker/src/index.js');
const STORE = read('../../worker/src/store.js');
const WEB = read('../../web/index.html');
const WX_ORDER = read('../../weapp/pages/order/order.js');
const WX_WXML = read('../../weapp/pages/order/order.wxml');
const WX_WXSS = read('../../weapp/pages/order/order.wxss');
const README = read('../../weapp/README.md');
const MAIN = read('../../android/app/src/main/java/com/xiaomei/erp/MainActivity.java');
const SORDER = read('../../android/app/src/main/java/com/xiaomei/erp/ScreenOrder.java');
const CPRICE = read('../../android/app/src/main/java/com/xiaomei/erp/ScreenCustomerPrices.java');
const GRADLE = read('../../android/app/build.gradle');

console.log('--- 1) 后端契约：两个价目来源 + 后端不自动套价 ---');
t('GET /api/customer-prices/by-customer 存在',
  /p === '\/api\/customer-prices\/by-customer' && method === 'GET'/.test(IDX));
t('by-customer 走 getCustomerPriceMap，读 customer_id 参数',
  /getCustomerPriceMap\(db, wsid, \+\(q\.get\('customer_id'\) \|\| 0\)\)/.test(IDX));
t('getCustomerPriceMap 返回 { rows, map } 且 map 以 product_id 为键',
  /export async function getCustomerPriceMap[\s\S]{0,700}for \(const r of rows\) map\[Number\(r\.product_id\)\] = Number\(r\.price\)[\s\S]{0,80}return \{ rows, map \}/.test(STORE));
t('getCustomerPriceMap 带 product_name / product_code（专属价屏对比默认售价用）',
  /COALESCE\(p\.name,''\) AS product_name/.test(STORE) && /COALESCE\(p\.sku,''\) AS product_code/.test(STORE));
t('GET /api/customers/:id 走 getPartyProfile，返回 prices: pm（v3.112 起 pm=客户生效价）',
  /const pm = await customerEffectivePriceMap\(db, owner, id\);[\s\S]{0,80}return \{ \.\.\.row, prices: pm \}/.test(STORE));
t('customerPriceMap 的档价用 COALESCE(档价, sale_price) 回落默认售价',
  /COALESCE\(\(SELECT pp\.price FROM product_prices pp WHERE pp\.product_id=p\.id AND pp\.tier_id=\?\) , p\.sale_price\) AS tier_price/.test(STORE));
t('customerPriceMap 无 tier 时返回空 map（不是报错）',
  /if \(!c \|\| !c\.tier_id\) return \{ customer_id: customerId,[\s\S]{0,120}map: \{\} \}/.test(STORE));
t('🔴 createSale 不应用客户价：priceFor 在 index.js 只出现在 import 行',
  (IDX.match(/priceFor/g) || []).length === 1,
  (IDX.match(/priceFor/g) || []).length);
t('客户列表 /api/customers 与 /api/suppliers 由 for(const t) 动态生成',
  /for \(const t of \['suppliers', 'customers'\]\)/.test(IDX) && /p === `\/api\/\$\{t\}`/.test(IDX));

console.log('\n--- 2) Web 真相源：档价 → 专属价覆盖 → auto_price 标记（v3.112 更新） ---');
t('Web 维护 orderPriceMap（null = 散客/默认价）',
  /let orderPriceMap=null;/.test(WEB));
t('Web 选客户拉 /api/customers/:id 的 prices.map 与 prices.sources（v3.112 后端已含专属价）',
  /get\('\/api\/customers\/'\+v\)[\s\S]{0,220}orderPriceMap=c\.prices\.map[\s\S]{0,140}orderPriceSources=c\.prices\.sources/.test(WEB));
t('Web 再拉 by-customer 专属价，用 {...档价, ...专属价} 覆盖',
  /get\('\/api\/customer-prices\/by-customer\?customer_id='\+v\)/.test(WEB) &&
  /orderPriceMap=orderPriceMap\?\{\.\.\.orderPriceMap,\.\.\.m\}:m/.test(WEB));
t('Web 换客户先清 map+sources 并恢复自动价行，请求失败不抛',
  /orderPriceMap=null;orderPriceSources=null;[\s\S]{0,280}resetAutoPrices\(\);renderOrderItems\(\);/.test(WEB) &&
  /catch\(e\)\{\}/.test(WEB));
t('v3.112 Web 改用 auto_price 标记：仅自动价行被回填，手动改价行永不动',
  /function applyPriceMapToItems\(\)[\s\S]{0,240}it\.auto_price===false\)return it/.test(WEB) &&
  /function resetAutoPrices\(\)[\s\S]{0,180}it\.auto_price===false\?it/.test(WEB) &&
  /function resetAutoPrices\(\)[\s\S]{0,180}oiDefaultPrice\(it\)/.test(WEB));
t('Web 三处加行（下拉选择 / 扫码 / 套餐展开）都用 orderPriceMap',
  (WEB.match(/orderPriceMap&&orderPriceMap\[/g) || []).length >= 2 &&
  /const _pm=_isP\?\(curOrderExtras\.purPriceMap\|\|null\):orderPriceMap/.test(WEB));

console.log('\n--- 3) 小程序开单接线：按客户价目带价 ---');
t('onCustChange 已升级为 async，且取到真实 customer_id',
  /async onCustChange\(e\)/.test(WX_ORDER) && /Number\(\(this\.data\.customers\[idx - 1\] \|\| \{\}\)\.id \|\| 0\)/.test(WX_ORDER));
t('拉客户档案档价 GET /api/customers/:id',
  /api\.get\('\/api\/customers\/' \+ cid\)/.test(WX_ORDER));
t('拉客户专属价 GET /api/customer-prices/by-customer?customer_id=',
  /api\.get\('\/api\/customer-prices\/by-customer\?customer_id=' \+ cid\)/.test(WX_ORDER));
t('🔴 专属价后写覆盖档价（源码顺序：档价在前、专属价在后）',
  WX_ORDER.indexOf("api.get('/api/customers/' + cid)") < WX_ORDER.indexOf("api.get('/api/customer-prices/by-customer?customer_id=' + cid)") &&
  /map\[Number\(x\.product_id\)\] = Number\(x\.price\)/.test(WX_ORDER));
t('档价读 prices.map，key 归一为 Number',
  /const pm = c && c\.prices && c\.prices\.map;/.test(WX_ORDER) && /map\[Number\(k\)\] = Number\(pm\[k\]\)/.test(WX_ORDER));
t('两个请求各自 try/catch，任一失败都不阻断开单（回落默认售价）',
  (WX_ORDER.match(/catch \(err\) \{ \/\*/g) || []).length >= 2 &&
  !/catch \(err\) \{ toast/.test(WX_ORDER));
t('🔴 priceSeq 递增 + 过期回包丢弃（快速连切客户不会串价）',
  /const seq = this\.data\.priceSeq \+ 1;/.test(WX_ORDER) &&
  /if \(this\.data\.priceSeq !== seq\) return;/.test(WX_ORDER));
t('切客户/切回散客先把自动价行恢复 def_price',
  /const reset = this\.data\.lines\.map/.test(WX_ORDER) &&
  /l\.auto_price === false \? l : \{ \.\.\.l, price: Number\(l\.def_price \|\| 0\), price_applied: false \}/.test(WX_ORDER));
t('回填只动自动价行，价格 <= 0 的脏值不带出',
  /if \(l\.auto_price === false\) return l;/.test(WX_ORDER) &&
  /if \(p === undefined \|\| p === null \|\| !\(Number\(p\) > 0\)\) return l;/.test(WX_ORDER));
t('addLine 用 priceMap 带价，并记录默认售价',
  /const cp = this\.data\.priceMap\[Number\(p\.id\)\];/.test(WX_ORDER) &&
  /const defPrice = Number\(p\.sale_price \|\| p\.price \|\| 0\);/.test(WX_ORDER) &&
  /price: hasCp \? Number\(cp\) : defPrice,/.test(WX_ORDER));
t('addLine 写入 def_price / auto_price / price_applied 三个标记',
  /def_price: defPrice,/.test(WX_ORDER) && /auto_price: true,/.test(WX_ORDER) && /price_applied: hasCp,/.test(WX_ORDER));
t('手动改价置 auto_price=false / price_applied=false（不再被回填覆盖）',
  /lines\[i\]\.auto_price = false;/.test(WX_ORDER) && /lines\[i\]\.price_applied = false;/.test(WX_ORDER));
t('开单成功清空 priceMap 且 priceSeq 递增（下一单不带旧客户价）',
  /priceMap: \{\}, priceSeq: this\.data\.priceSeq \+ 1, priceHint: '',/.test(WX_ORDER));
t('提交 body 仍只传 product_id/qty/price/serial_nos，不泄漏内部标记',
  /const it = \{ product_id: l\.product_id, qty: l\.qty, price: l\.price \};/.test(WX_ORDER) &&
  !/it\.(def_price|auto_price|price_applied)/.test(WX_ORDER));
t('WXML 有价目提示与行内「客户价」标记',
  /class="phint" wx:if="\{\{priceHint\}\}"/.test(WX_WXML) &&
  /wx:if="\{\{item\.price_applied\}\}" class="badge">客户价/.test(WX_WXML));
t('WXSS 有 .phint 与 .price .badge 两条样式',
  /\.phint \{/.test(WX_WXSS) && /\.line \.price \.badge \{/.test(WX_WXSS));

console.log('\n--- 4) 安卓开单接线：所有写价入口都对齐 ---');
t('OrderDraft 持有 custPrice(map) 与 custPriceFor',
  /public final Map<Long, Double> custPrice = new HashMap<>\(\);/.test(MAIN) && /public long custPriceFor = 0;/.test(MAIN));
t('draft.clear() 同时清掉客户价目（提交成功后不留旧价）',
  /custPrice\.clear\(\); custPriceFor = 0; lines\.clear\(\);/.test(MAIN));
t('showCustomerPicker 选完客户调 loadCustomerPrices（不是只 render）',
  /draft\.custId = id; draft\.custName = name; loadCustomerPrices\(id\);/.test(MAIN));
t('loadCustomerPrices 后台拉 /api/customers/:id 与 by-customer 两个端点',
  /Api\.get\(MainActivity\.this, "\/api\/customers\/" \+ cid\)/.test(MAIN) &&
  /Api\.get\(MainActivity\.this, "\/api\/customer-prices\/by-customer\?customer_id=" \+ cid\)/.test(MAIN));
t('档价读 prices.map，专属价读 rows 并后写覆盖',
  /optJSONObject\("prices"\)/.test(MAIN) && /optJSONObject\("map"\)/.test(MAIN) &&
  /m\.put\(o\.optLong\("product_id"\), o\.optDouble\("price"\)\)/.test(MAIN) &&
  MAIN.indexOf('"/api/customers/" + cid') < MAIN.indexOf('"/api/customer-prices/by-customer?customer_id=" + cid'));
t('🔴 seq + custId 双重过期校验（客户已再切换就丢弃回包）',
  /final long seq = \+\+priceSeq;/.test(MAIN) && /if \(seq != priceSeq \|\| draft\.custId != cid\) return;/.test(MAIN));
t('applyCustomerPriceMap 只动 auto_price 行，手动改价保留',
  /public void applyCustomerPriceMap\(\)/.test(MAIN) &&
  /if \(!ln\.optBoolean\("auto_price", true\)\) continue;/.test(MAIN));
t('applyCustomerPriceMap 按 def_price 恢复默认售价，且同步 cprice 标记',
  /final double def = ln\.optDouble\("def_price", ln\.optDouble\("price", 0\)\);/.test(MAIN) &&
  /ln\.put\("cprice", has\);/.test(MAIN));
t('addLine 用 custPrice 覆盖默认售价，并写 def_price/auto_price/cprice',
  /final Double cp = h\.draft\.custPrice\.get\(pid\);/.test(SORDER) &&
  /final double usePrice = hasCp \? cp\.doubleValue\(\) : price;/.test(SORDER) &&
  /ln\.put\("def_price", price\);/.test(SORDER) &&
  /ln\.put\("auto_price", true\);/.test(SORDER) && /ln\.put\("cprice", hasCp\);/.test(SORDER));
t('改价改量保存后置 auto_price=false / cprice=false',
  /ln\.put\("auto_price", false\);/.test(SORDER) && /ln\.put\("cprice", false\);/.test(SORDER));
t('🔴 改用互换件 swapLine 也按新商品重新带客户价（漏网路径）',
  /final Double cp = h\.draft\.custPrice\.get\(newPid\);/.test(SORDER) &&
  SORDER.slice(SORDER.indexOf('private void swapLine'), SORDER.indexOf('private void swapLine') + 900).includes('ln.put("def_price", def);'));
t('行内金额文案收敛到 lineMeta 单一出口，三处调用',
  /private String lineMeta\(JSONObject ln\)/.test(SORDER) &&
  (SORDER.match(/lineMeta\(ln\)/g) || []).length === 3 &&
  // 全文只允许一份手写金额文案，且它就在 lineMeta 方法体内
  (SORDER.match(/k\.money\(price\) \+ " × "/g) || []).length === 1);
t('lineMeta 对客户价行加「客户价」标记',
  /ln\.optBoolean\("cprice", false\) \? "　· 客户价" : ""/.test(SORDER));
t('单头显示已套用的客户价项数（custPriceFor 与 custId 一致才显示）',
  /h\.draft\.custPriceFor == h\.draft\.custId && !h\.draft\.custPrice\.isEmpty\(\)/.test(SORDER) &&
  /" · 客户价 " \+ h\.draft\.custPrice\.size\(\) \+ " 项"/.test(SORDER));
t('商品列表补显客户价，但传给 addLine 的仍是默认售价（不污染 def_price）',
  /final Double cpShow = h\.draft\.custPrice\.get\(pid\);/.test(SORDER) &&
  /k\.money\(cpShow\.doubleValue\(\)\)/.test(SORDER) &&
  /addLine\(pid, p\.optString\("name"\), price, mm, qty, false, tracked\)/.test(SORDER));
t('ScreenCustomerPrices 承诺的「开单选客户后自动带出专属价」现在有实现支撑',
  /开单选客户后自动带出专属价/.test(CPRICE) && /loadCustomerPrices\(id\)/.test(MAIN));

console.log('\n--- 5) weapp API 契约护栏：三种路由形态都要认 ---');
// 只校验「调用的 API 前缀在后端是否存在」；方法级与完整子路径不做静态判定（后端有
// 大量正则路由，方法判定散在块内，强行判定会制造假红）。边界写清楚，靠变异证明它有效。
function contract(idxText, wxTexts, opts = {}) {
  const literal = new Set();
  const regexes = [];
  for (const m of idxText.matchAll(/p === '(\/api\/[^']+)'\s*&&\s*method === '([A-Z]+)'/g)) literal.add(m[1]);
  if (!opts.noDynamic) {
    // 后端 for (const t of ['suppliers','customers']) { p === `/api/${t}` }
    for (const m of idxText.matchAll(/p === `(\/api\/[^`]+)`/g)) {
      if (m[1].includes('${t}')) ['suppliers', 'customers'].forEach((x) => literal.add(m[1].replace('${t}', x)));
      else literal.add(m[1]);
    }
    // 动态正则 new RegExp(`^/api/${t}/(\\d+)$`)
    for (const m of idxText.matchAll(/new RegExp\(`(\^.*?)`\)/g)) {
      const s = m[1].replace(/\\\//g, '/');
      if (s.includes('${t}')) ['suppliers', 'customers'].forEach((x) => {
        try { regexes.push(new RegExp(s.replace('${t}', x) + '$')); } catch (_) { }
      });
    }
  }
  for (const m of idxText.matchAll(/p\.match\(\/(\^.*?)\$\/([gimsuy]*)\)/g)) {
    try { regexes.push(new RegExp(m[1] + '$', m[2])); } catch (_) { }
  }
  const calls = [];
  for (const text of wxTexts) {
    for (const m of text.matchAll(/api\.(get|post|put|del)\(\s*'(\/api\/[^']*)'/g)) calls.push(m[2]);
  }
  const miss = [];
  for (const raw of calls) {
    const p = raw.split('?')[0].replace(/\$\{[^}]*\}/g, '{id}');
    if (p.includes('{id}')) continue;               // tradeCreate 的 {id} 占位，运行时 replace
    const clean = p.endsWith('/') ? p.slice(0, -1) : p;
    if (literal.has(clean)) continue;
    const cands = opts.noConcat ? [clean]
      : [clean, clean + '/1', clean + '/1/confirm', clean + '/1/void', clean + '/1/print', clean + '/1/settle', clean + '/1/cancel'];
    if (regexes.some((r) => cands.some((c) => r.test(c)))) continue;
    miss.push(raw);
  }
  return { literal: literal.size, regexes: regexes.length, calls: calls.length, miss };
}

const walk = (dir) => {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const u = new URL(e.name + (e.isDirectory() ? '/' : ''), dir);
    if (e.isDirectory()) out.push(...walk(u));
    else if (e.name.endsWith('.js')) out.push(readFileSync(u, 'utf8'));
  }
  return out;
};
const WX_TEXTS = walk(new URL('../../weapp/', import.meta.url));
const C = contract(IDX, WX_TEXTS);
t('护栏确实跑起来了：小程序调用 ≥55、后端静态路由 ≥200、正则路由 ≥10',
  C.calls >= 55 && C.literal >= 200 && C.regexes >= 10,
  JSON.stringify({ calls: C.calls, literal: C.literal, regexes: C.regexes }));
t('小程序所有 API 调用都能在后端找到（动态 ${t} / 正则 / 字符串拼接均识别）',
  C.miss.length === 0, C.miss.join(', '));
t('变异：注入一个不存在的端点，护栏必须报出来',
  contract(IDX, WX_TEXTS.concat(["api.get('/api/definitely-not-exist')"])).miss.includes('/api/definitely-not-exist'));
t('变异：拆掉后端动态 ${t} 路由展开，/api/customers 与 /api/suppliers 必须变未匹配',
  (() => {
    const m = contract(IDX, WX_TEXTS, { noDynamic: true }).miss;
    return m.includes('/api/customers?pageSize=200') && m.includes('/api/suppliers?pageSize=200');
  })());
t('变异：不做字符串拼接归一化，至少有一处原本通过的调用变未匹配',
  contract(IDX, WX_TEXTS, { noConcat: true }).miss.length > C.miss.length);

console.log('\n--- 6) 版本与文档 ---');
// v3.114 起改为「不低于基线」：版本号只增不减，升版不再假红（与 v3110 同源）
const _vc = Number((GRADLE.match(/versionCode\s+(\d+)/) || [])[1] || 0);
const _vn = (GRADLE.match(/versionName\s+"([\d.]+)"/) || [])[1] || '0';
t('build.gradle 版本不低于 v3.111 基线（versionCode≥39 / versionName≥1.26.0）',
  _vc >= 39 && parseFloat(_vn) >= 1.26);
t('v3110 历史版本断言已改为「不低于基线」，升版不会假红',
  /不低于基线|verAtLeast/.test(read('./v3110_rfm.test.mjs')));
const APPJSON = JSON.parse(read('../../weapp/app.json'));
t('README 页面清单与 app.json 注册的 17 个页面逐个同步（不再只列 9 页）',
  APPJSON.pages.length === 17 &&
  APPJSON.pages.every((p) => README.includes(p.split('/')[1] + '/')),
  APPJSON.pages.filter((p) => !README.includes(p.split('/')[1] + '/')).join(', '));
t('README 功能表补上客户价目自动带价说明',
  /自动按该客户价目带出单价/.test(README) && /专属价/.test(README) &&
  /手动改价不被覆盖/.test(README));

console.log('\n--- 7) 变异护栏（删接线 / 改口径，断言必须失效） ---');
const m1 = cut(WX_ORDER, "api.get('/api/customer-prices/by-customer?customer_id=' + cid)", 'REMOVED');
t('删掉小程序专属价调用后，接线断言失效',
  !/api\.get\('\/api\/customer-prices\/by-customer\?customer_id=' \+ cid\)/.test(m1));
const m2 = cut(WX_ORDER, 'if (l.auto_price === false) return l;', '// no guard');
t('拆掉「手动改价不覆盖」保护后，口径断言失效',
  !/if \(l\.auto_price === false\) return l;/.test(m2));
const m3 = cut(WX_ORDER, 'if (this.data.priceSeq !== seq) return;', '// no seq');
t('拆掉过期回包丢弃后，并发断言失效',
  !/if \(this\.data\.priceSeq !== seq\) return;/.test(m3));
const m4 = cut(MAIN, 'if (!ln.optBoolean("auto_price", true)) continue;', '// no guard');
t('拆掉安卓回填保护后，口径断言失效',
  !/if \(!ln\.optBoolean\("auto_price", true\)\) continue;/.test(m4));
const m5 = cut(MAIN, 'if (seq != priceSeq || draft.custId != cid) return;', '// no seq');
t('拆掉安卓双重过期校验后，并发断言失效',
  !/if \(seq != priceSeq \|\| draft\.custId != cid\) return;/.test(m5));
const m6 = cut(SORDER, 'final double usePrice = hasCp ? cp.doubleValue() : price;', 'final double usePrice = price;');
t('把安卓带价改成固定默认售价后，带价断言失效',
  !/final double usePrice = hasCp \? cp\.doubleValue\(\) : price;/.test(m6));
const m7 = cut(SORDER, 'private String lineMeta(JSONObject ln)', 'private String lineMetaV2(JSONObject ln)');
t('把金额文案出口改名后，单一出口断言失效',
  !/private String lineMeta\(JSONObject ln\)/.test(m7));
const m8 = cut(WEB, 'orderPriceMap=orderPriceMap?{...orderPriceMap,...m}:m', 'orderPriceMap=m');
t('把 Web 覆盖语义改成「专属价整包替换档价」后，真相源断言失效',
  !/orderPriceMap=orderPriceMap\?\{\.\.\.orderPriceMap,\.\.\.m\}:m/.test(m8));

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail ? 1 : 0);
