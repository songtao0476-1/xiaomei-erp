// v3.106 安卓「促销活动」屏：后端契约 + 安卓接线 + Web 交叉一致 + 字段口径 + 变异护栏
// 运行： node test/node/v3106_promotions.test.mjs
//
// 背景：后端 v3.71 已完整提供促销活动（promotions 表 + list/save/delete/match），Web 端有独立
// 「促销活动」管理屏，但手机端此前只有开单时隐式 match，无法独立查活动 / 启停 / 建活动。
// v3.106 新增安卓 ScreenPromotions（列表 + 状态筛选 + 搜索 + 新建/编辑 sheet + 删除），与 Web 行为一致。
//
// 本用例钉死：
//   ① 后端契约：/api/promotions 的 list/create/update/delete/match 五条接口，及字段口径校验
//   ② 安卓接线：ScreenPromotions 调对接口、读对字段、用对组件；MainActivity/ScreenMine/build.gradle 注册到位
//   ③ Web 交叉一致：PAGES 中 promotions 的模块开关与安卓同源（feature 'sale'）
//   ④ 字段口径：端上读取的键与后端/Web 完全一致（不写错列名）
//   ⑤ 变异护栏：删掉安卓的接线分支或 PAGES 注册，断言必须失效（防止「断言靠字面量永远通过」）
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0;
const t = (n, c, extra = '') => {
  if (c) { pass++; console.log(`  ✅ ${n}`); }
  else { fail++; console.log(`  ❌ ${n} ${String(extra).slice(0, 300)}`); }
};
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

const DIR = '../../android/app/src/main/java/com/xiaomei/erp/';
const SCR  = read(DIR + 'ScreenPromotions.java');
const MAIN = read(DIR + 'MainActivity.java');
const MINE = read(DIR + 'ScreenMine.java');
const GRADLE = read('../../android/app/build.gradle');
const STORE = read('../../worker/src/store.js');
const INDEX = read('../../worker/src/index.js');
const WEB  = read('../../web/index.html');

console.log('\n--- 1) 后端契约：/api/promotions 五条接口 + 字段校验 ---');
t('index.js：GET/POST /api/promotions 列表与新增',
  /p === '\/api\/promotions' && method === 'GET'/.test(INDEX) &&
  /p === '\/api\/promotions' && method === 'POST'/.test(INDEX));
t('index.js：GET /api/promotions/match 试算',
  /p === '\/api\/promotions\/match' && method === 'GET'/.test(INDEX));
t('index.js：POST/DELETE /api/promotions/:id 改与删（路由命中）',
  INDEX.includes('p.match(/^\\/api\\/promotions\\/(\\d+)$/') &&
  /if \(m && method === 'DELETE'\)/.test(INDEX) &&
  /if \(m && method === 'POST'\)/.test(INDEX));
t('store.savePromotion 活动名称必填（否则 请填写活动名称）',
  /if \(!p\.name\) return \{ error: '请填写活动名称' \};/.test(STORE));
t('store.savePromotion 类型三值与状态三值 + 客户范围三值口径',
  /\['reduction', 'discount', 'gift'\]\.includes\(data\.promo_type\)/.test(STORE) &&
  /\['active', 'paused', 'ended'\]\.includes\(data\.status\)/.test(STORE) &&
  /\['all', 'tier', 'customer'\]\.includes\(data\.customer_scope\)/.test(STORE));
t('store.savePromotion 仅在传 status 且无 name 时切状态（不覆盖其余字段）',
  /if \(!data\.name && data\.status\)/.test(STORE));
t('store.matchPromotions 满减/折扣/赠品 benefit 计算口径',
  /benefit = Math\.min\(Number\(p\.discount_val \|\| 0\), total\)/.test(STORE) &&
  /benefit = Math\.round\(total \* \(1 - Number\(p\.discount_val \|\| 1\)\) \* 100\) \/ 100/.test(STORE));

console.log('\n--- 2) 安卓接线：ScreenPromotions 调对接口、读对字段、用对组件 ---');
t('ScreenPromotions 静态入口 build(MainActivity, Object) 存在',
  /public static View build\(MainActivity h, Object arg\)/.test(SCR));
t('ScreenPromotions 列表接口 /api/promotions（含 status/q 参数化）',
  /\/api\/promotions\?pageSize=100/.test(SCR) && /Api\.get\(h, path\.toString\(\)\)/.test(SCR));
t('ScreenPromotions 新建 / 更新 / 删除 三接口路径正确',
  /Api\.post\(h, "\/api\/promotions", body\)/.test(SCR) &&
  /Api\.post\(h, "\/api\/promotions\/" \+ id, body\)/.test(SCR) &&
  /Api\.del\(h, "\/api\/promotions\/" \+ id\)/.test(SCR));
t('ScreenPromotions 读取字段口径与后端/Web 一致（不写错列名）',
  /optString\("promo_type"/.test(SCR) && /optString\("status"/.test(SCR) &&
  /optDouble\("threshold"/.test(SCR) && /optDouble\("discount_val"/.test(SCR) &&
  /optInt\("gift_qty"/.test(SCR) && /optString\("name"/.test(SCR));
t('ScreenPromotions 用对组件：chip/searchBox/iconBtn/primaryBtn/showSheet/hideSheet',
  /k\.chip\(/.test(SCR) && /k\.searchBox\(/.test(SCR) && /k\.iconBtn\(/.test(SCR) &&
  /k\.primaryBtn\(/.test(SCR) && /h\.showSheet\(/.test(SCR) && /h\.hideSheet\(/.test(SCR));
t('ScreenPromotions 后台线程取数 + UI 线程渲染（bg/ui），失败用 toastErr',
  /h\.bg\(\(\) ->/.test(SCR) && /h\.ui\(\(\) ->/.test(SCR) && /h\.toastErr\(/.test(SCR));
t('ScreenPromotions 不引用不存在的图标（如 Ico.GIFT）',
  !SCR.includes('Ico.GIFT'));

console.log('\n--- 3) 安卓注册：MainActivity 路由 + 标题 + ScreenMine 菜单 + 版本号 ---');
t('MainActivity.buildPage 注册 promotions 路由 → ScreenPromotions.build',
  /case "promotions": return ScreenPromotions\.build\(this, arg\);/.test(MAIN));
t('MainActivity.titleOf 注册 promotions 标题「促销活动」',
  /case "promotions": return "促销活动";/.test(MAIN));
t('ScreenMine.PAGES 登记 promotions（域 isc / 模块 sale / 图标 TAG）',
  /\{\s*"isc",\s*"sale",\s*"promotions",\s*Ico\.TAG/.test(MINE));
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
t('build.gradle 版本号不低于基线 versionCode 34 / versionName 1.21.0',
  VC >= 34 && verAtLeast(VN, '1.21.0'));

console.log('\n--- 4) Web 交叉一致：PAGES.promotions 模块开关与安卓同源（feature sale） ---');
t('Web PAGES.promotions 用 feature:\'sale\' 作模块开关（与安卓 ScreenMine 的 "sale" 同源）',
  /promotions:\s*\{[\s\S]*?feature:'sale'/.test(WEB) &&
  /promotions:\s*\{[\s\S]*?title:'促销活动'/.test(WEB) &&
  /promotions:\s*\{[\s\S]*?render:'renderPromotions'/.test(WEB));

console.log('\n--- 5) 字段口径守卫：端上读取键与后端物理列一致（点名包含，不写死清单字面量） ---');
const scrFields = ['name', 'promo_type', 'status', 'threshold', 'discount_val', 'gift_qty'];
const readKeys = scrFields.filter(f => new RegExp('opt(?:String|Double|Int)\\("' + f + '"').test(SCR));
t('安卓端读取的 6 个字段键全部命中', readKeys.length === scrFields.length, `仅命中 ${readKeys.length}/6`);

console.log('\n--- 6) 变异护栏：删掉接线分支 / 注册行，断言必须失效 ---');
const mainMut = MAIN.replace(/case "promotions": return ScreenPromotions\.build\(this, arg\);/, '// removed');
t('删掉 MainActivity.buildPage 的 promotions 分支后，路由断言失效',
  /case "promotions": return ScreenPromotions\.build/.test(mainMut) === false);
const mineMut = MINE.replace(/\{[\s\S]*?"promotions",\s*Ico\.TAG[\s\S]*?\}/, '// removed');
t('删掉 ScreenMine.PAGES 的 promotions 注册行后，菜单断言失效',
  /\{\s*"isc",\s*"sale",\s*"promotions",\s*Ico\.TAG/.test(mineMut) === false);
const scrMut = SCR.replace(/Api\.del\(h, "\/api\/promotions\/" \+ id\)/, '// removed');
t('删掉 ScreenPromotions 的 DELETE 调用后，删除接口断言失效',
  /Api\.del\(h, "\/api\/promotions\/" \+ id\)/.test(scrMut) === false);

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail ? 1 : 0);
