// v3.109 安卓「客户专属价」屏：后端契约 + 安卓接线 + Web 交叉一致 + 字段口径 + 角色模型 + 变异护栏
// 运行： node test/node/v3109_customer_prices.test.mjs
//
// 背景：后端 v3.73（迁移 034）已提供客户专属价（UPSERT + 按客户整包拉取），Web 端挂在
// 「客户关系 → 客户价目」tab 里，手机端此前零入口 —— 柜台给客户报价时最容易出错的正是这一环。
// v3.109 新增安卓 ScreenCustomerPrices：选客户 → 查专属价 → 改价 / 删价 / 新增，并显示与默认售价的差额。
//
// 本用例钉死：
//   ① 后端契约：四个接口、UPSERT 语义、owner 隔离、价格校验
//   ② 安卓接线：调对三个写/读接口，参数与结构完全对齐
//   ③ 注册到位：MainActivity 路由 + 标题、ScreenMine.PAGES（模块开关 crm 与 Web 同源）、版本号
//   ④ Web 交叉一致：对比基准同为商品默认售价 sale_price（不是 retail_price）
//   ⑤ 角色模型：写权限按后端 RBAC 内置矩阵判断 —— 只有 viewer 只读；
//      🔴 绝不再出现 `editor`（schema 里成员角色只有 owner|admin|operator|viewer）
//   ⑥ 变异护栏：删接口调用 / 菜单注册 / 路由分支、放开写权限、改对比基准，断言必须失效
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0;
const t = (n, c, extra = '') => {
  if (c) { pass++; console.log(`  ✅ ${n}`); }
  else { fail++; console.log(`  ❌ ${n} ${String(extra).slice(0, 300)}`); }
};
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

const DIR = '../../android/app/src/main/java/com/xiaomei/erp/';
const SCR  = read(DIR + 'ScreenCustomerPrices.java');
const MAIN = read(DIR + 'MainActivity.java');
const MINE = read(DIR + 'ScreenMine.java');
const GRADLE = read('../../android/app/build.gradle');
const STORE = read('../../worker/src/store.js');
const INDEX = read('../../worker/src/index.js');
const WEB  = read('../../web/index.html');
const SCHEMA = read('../../worker/schema.sql');

console.log('\n--- 1) 后端契约：list / 保存(UPSERT) / 删除 / 按客户整包 ---');
t('index.js：GET /api/customer-prices（customer_id/product_id/q/分页）',
  /p === '\/api\/customer-prices' && method === 'GET'/.test(INDEX));
t('index.js：POST /api/customer-prices 需 crm/create',
  /p === '\/api\/customer-prices' && method === 'POST'/.test(INDEX) &&
  /may\('crm','create'\)/.test(INDEX));
t('index.js：DELETE /api/customer-prices/:id 需 crm/delete',
  /\^\\\/api\\\/customer-prices\\\/\(\\d\+\)\$/.test(INDEX) &&
  /may\('crm','delete'\)/.test(INDEX));
t('index.js：GET /api/customer-prices/by-customer（开单整包拉取）',
  /p === '\/api\/customer-prices\/by-customer' && method === 'GET'/.test(INDEX));
t('store.saveCustomerPrices 是 UPSERT（owner+customer+product 唯一）',
  /INSERT INTO customer_prices\(owner,customer_id,product_id,price,updated_at,created_at\)/.test(STORE) &&
  /ON CONFLICT\(owner,customer_id,product_id\) DO UPDATE SET price=excluded\.price/.test(STORE));
t('store.saveCustomerPrices 校验：空 rows 报「参数不完整」、无有效行报「没有有效价格行」',
  /return \{ error: '参数不完整' \}/.test(STORE) && /return \{ error: '没有有效价格行' \}/.test(STORE));
t('store.deleteCustomerPrice 带 owner 隔离（不能跨账套删）',
  /DELETE FROM customer_prices WHERE id=\? AND owner=\?/.test(STORE));
t('store.getCustomerPriceMap 返回 rows + product_id→price 的 map',
  /return \{ rows, map \}/.test(STORE) &&
  /for \(const r of rows\) map\[Number\(r\.product_id\)\] = Number\(r\.price\)/.test(STORE));
t('store.listCustomerPrices 联表带出 product_name / product_code / 客户名',
  /p\.name AS product_name, p\.sku AS product_code/.test(STORE) &&
  /c\.name AS customer_name/.test(STORE));

console.log('\n--- 2) 安卓接线：读 by-customer + 写 POST + 删 DELETE ---');
t('ScreenCustomerPrices 调 by-customer（带 customer_id）',
  /"\/api\/customer-prices\/by-customer\?customer_id=" \+ custId/.test(SCR));
t('保存走 POST /api/customer-prices，body 为 {customer_id, rows:[{product_id,price}]}',
  /Api\.post\(h, "\/api\/customer-prices", body\)/.test(SCR) &&
  /body\.put\("customer_id", custId\)/.test(SCR) &&
  /row\.put\("product_id", pid\)/.test(SCR) &&
  /row\.put\("price", price\)/.test(SCR));
t('删除走 DELETE /api/customer-prices/:id',
  /Api\.del\(h, "\/api\/customer-prices\/" \+ id\)/.test(SCR));
t('改价与新增共用同一 UPSERT 接口（不另造接口）',
  (SCR.match(/savePrice\(/g) || []).length >= 3 && !/Api\.put\(/.test(SCR));
t('专属价必须 > 0（与 Web 口径一致，后端只挡 < 0）',
  /if \(v <= 0\) \{ h\.toast\("专属价需大于 0"\); return; \}/.test(SCR));
t('选客户 / 选商品复用通用选择器 pickEntity（不另造列表）',
  /h\.pickEntity\("选择客户", "\/api\/customers"/.test(SCR) &&
  /h\.pickEntity\("选择商品", "\/api\/products\?pageSize=100"/.test(SCR));

console.log('\n--- 3) 注册：路由 / 标题 / 菜单 / 版本号 ---');
t('MainActivity.buildPage 注册 customerprices 路由',
  /case "customerprices": return ScreenCustomerPrices\.build\(this, arg\);/.test(MAIN));
t('MainActivity.titleOf 标题为「客户专属价」',
  /case "customerprices": return "客户专属价";/.test(MAIN));
t('ScreenMine.PAGES 注册（域 isc / 模块 crm / 图标 TAG，与 Web 客户价目同属 crm）',
  /"isc",\s*"crm",\s*"customerprices",\s*Ico\.TAG/.test(MINE));
// 历史功能测试的版本号用「不低于基线」：精确版本由当版测试负责 ——
// 否则每次升版都会把这些功能测试打成假红（假红和假绿一样会掩盖真问题）。
const verAtLeast = (s, base) => {
  const a = String(s).split('.').map(Number), b = String(base).split('.').map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] || 0, y = b[i] || 0;
    if (x !== y) return x > y;
  }
  return true;
};
const VC = Number((/versionCode (\d+)/.exec(GRADLE) || [])[1] || 0);
const VN = (/versionName "([\d.]+)"/.exec(GRADLE) || [])[1] || '0';
t('build.gradle 版本号不低于基线 versionCode 37 / versionName 1.24.0',
  VC >= 37 && verAtLeast(VN, '1.24.0'));

console.log('\n--- 4) Web 交叉一致：同一对接口 + 同一对比基准 ---');
t('Web 也调 by-customer 与 POST /api/customer-prices、DELETE /:id',
  /get\('\/api\/customer-prices\/by-customer\?customer_id='/.test(WEB) &&
  /post\('\/api\/customer-prices'/.test(WEB) &&
  /del\('\/api\/customer-prices\/'\+id\)/.test(WEB));
t('对比基准同为商品默认售价 sale_price（不是 retail_price）',
  /const def=pp\?Number\(pp\.sale_price\|\|0\):0/.test(WEB) &&
  /optDouble\("sale_price", 0\)/.test(SCR) &&
  !/optDouble\("retail_price"/.test(SCR));
t('价格带优先级说明一致：专属价优先于零售/批发/默认三档',
  /优先于零售\/批发\/默认三档/.test(WEB) && /优先于零售 \/ 批发 \/ 默认三档/.test(SCR));

console.log('\n--- 5) 角色模型：只有 viewer 只读，不再出现 editor 死键 ---');
t('schema 里成员角色只有 owner/admin/operator/viewer（editor 不存在）',
  /owner \| admin \| operator \| viewer/.test(SCHEMA));
t('🔴 安卓写权限只挡 viewer（不照抄不存在的 editor 键）',
  /return !"viewer"\.equals\(r\);/.test(SCR) && !/"editor"\.equals/.test(SCR));
t('后端 RBAC 内置矩阵：viewer 只有 view，admin/operator 全动作',
  /if \(roleKey === 'operator'\) return RBAC_ALL_ACTIONS;/.test(STORE) &&
  /if \(roleKey === 'viewer'\) return 'view';/.test(STORE));

console.log('\n--- 6) 字段口径守卫：端上读取键与后端返回结构一致 ---');
const fields = ['product_id', 'price', 'product_name', 'product_code', 'sale_price'];
const hit = fields.filter(f => SCR.includes('"' + f + '"'));
t(`读取的 ${fields.length} 个键全部命中`, hit.length === fields.length,
  `仅命中 ${hit.length}/${fields.length}`);
t('删除用的是行 id（不是 product_id），与后端 /:id 语义一致',
  /confirmDelete\(x\.optLong\("id"\)/.test(SCR));

console.log('\n--- 7) 变异护栏：删接线 / 注册 / 路由、放开权限、改基准，断言必须失效 ---');
const m1 = SCR.replace('"/api/customer-prices/by-customer?customer_id=" + custId', '"/removed"');
t('删掉 by-customer 调用后，读取断言失效',
  /"\/api\/customer-prices\/by-customer\?customer_id=" \+ custId/.test(m1) === false);

const m2 = MINE.replace(/\{"isc",\s*"crm",\s*"customerprices"[\s\S]*?\},/, '// removed');
t('删掉 ScreenMine.PAGES 的 customerprices 注册行后，菜单断言失效',
  /"isc",\s*"crm",\s*"customerprices",\s*Ico\.TAG/.test(m2) === false);

const m3 = MAIN.replace(/case "customerprices": return ScreenCustomerPrices\.build\(this, arg\);/, '// removed');
t('删掉 MainActivity.buildPage 的 customerprices 分支后，路由断言失效',
  /case "customerprices": return ScreenCustomerPrices\.build/.test(m3) === false);

const m4 = SCR.replace('return !"viewer".equals(r);', 'return true;');
t('把写权限全放开后，角色模型断言失效',
  /return !"viewer"\.equals\(r\);/.test(m4) === false);

const m5 = SCR.split('optDouble("sale_price", 0)').join('optDouble("retail_price", 0)');
t('把对比基准改成 retail_price 后，基准断言失效',
  /optDouble\("sale_price", 0\)/.test(m5) === false);

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail ? 1 : 0);
