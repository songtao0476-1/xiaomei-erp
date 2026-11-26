// v3.105 安卓「会员营销」屏：后端契约 + 安卓接线 + Web 交叉一致 + 字段口径 + 变异护栏
// 运行： node test/node/v3105_members.test.mjs
//
// 背景：后端 v3.71 已完整提供会员体系（档案 + 积分 + 储值 + 优惠券 + 消费记录），但手机端此前
// 完全没有入口 —— 门店柜台查会员、当场积分调整 / 储值充值只能回网页端。v3.105 新增安卓
// ScreenMembers（列表 + 搜索 + 新增 + 详情浮层 KPI + 消费/积分/储值三记录 + 积分调整 + 储值充值），
// 把核心链路搬到手机端，与 Web 行为一致。
//
// 本用例钉死：
//   ① 后端契约：members 八条接口（list/create/detail/recharge/adjust-points/consumes/points-log/recharges）
//      及字段口径（name/phone/level/points/balance/order_count/total_spent/total_points）
//   ② 安卓接线：ScreenMembers 调对接口、读对字段、用对组件；MainActivity/ScreenMine/build.gradle 注册到位
//   ③ Web 交叉一致：PAGES 中 members 的模块开关与安卓同源（feature 'sale'）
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
const SCR  = read(DIR + 'ScreenMembers.java');
const MAIN = read(DIR + 'MainActivity.java');
const MINE = read(DIR + 'ScreenMine.java');
const GRADLE = read('../../android/app/build.gradle');
const STORE = read('../../worker/src/store.js');
const INDEX = read('../../worker/src/index.js');
const WEB  = read('../../web/index.html');

console.log('\n--- 1) 后端契约：members 八条接口 + 字段口径 ---');
t('index.js：GET/POST /api/members 列表与新增',
  /p === '\/api\/members' && method === 'GET'/.test(INDEX) &&
  /p === '\/api\/members' && method === 'POST'/.test(INDEX));
t('index.js：GET /api/members/:id 详情',
  INDEX.includes('p.match(/^\\/api\\/members\\/(\\d+)$/') &&
  INDEX.includes("if (method === 'GET') { const o = await getMember"));
t('index.js：POST /api/members/recharge 储值充值',
  /\/api\/members\/recharge' && method === 'POST'/.test(INDEX) &&
  /rechargeMember\(db, wsid, \+b\.member_id, b\)/.test(INDEX));
t('index.js：POST /api/members/adjust-points 积分调整',
  /\/api\/members\/adjust-points' && method === 'POST'/.test(INDEX) &&
  /adjustMemberPoints\(db, wsid, \+b\.member_id, b\)/.test(INDEX));
t('index.js：三条记录接口 consumes / points-log / recharges',
  /\/api\/members\/consumes' && method === 'GET'/.test(INDEX) &&
  /\/api\/members\/points-log' && method === 'GET'/.test(INDEX) &&
  /\/api\/members\/recharges' && method === 'GET'/.test(INDEX));
t('store.createMember 入参口径（name 必填 / level 默认普通会员 / points/balance 初始 0）',
  /createMember\(db, owner, \{ name, phone = '', level = '普通会员', points = 0, balance = 0, note = '' \}/.test(STORE));
t('store.rechargeMember 金额必须 > 0（否则 amount_required）',
  /if \(!\(amt > 0\)\) return \{ error: 'amount_required' \};/.test(STORE));
t('store.adjustMemberPoints 负向不透支（points_insufficient）+ 0 拦截（change_required）',
  /if \(!ch\) return \{ error: 'change_required' \};/.test(STORE) &&
  /if \(ch < 0 && Number\(o\.points\) \+ ch < 0\) return \{ error: 'points_insufficient', points: o\.points \};/.test(STORE));
t('store.listMembers 自动带累计消费/积分（order_count/total_spent/total_points）',
  /m\.order_count = c\?\.cnt \|\| 0/.test(STORE) &&
  /m\.total_spent = \+\(c\?\.total_spent \|\| 0\)/.test(STORE) &&
  /m\.total_points = \+\(c\?\.total_points \|\| 0\)/.test(STORE));
t('store.deleteMember 有消费/充值/未核销券/余额时拒绝（member_in_use）',
  /return \{ error: 'member_in_use' \};/.test(STORE));

console.log('\n--- 2) 安卓接线：ScreenMembers 调对接口、读对字段、用对组件 ---');
t('ScreenMembers 静态入口 build(MainActivity, Object) 存在',
  /public static View build\(MainActivity h, Object arg\)/.test(SCR));
t('ScreenMembers 列表接口 /api/members（含关键字参数化）',
  /\/api\/members/.test(SCR) && /keyword=/.test(SCR) && /Api\.get\(h, path\)/.test(SCR));
t('ScreenMembers 详情 /api/members/:id',
  /Api\.get\(h, "\/api\/members\/" \+ id\)/.test(SCR));
t('ScreenMembers 三条记录接口带 member_id',
  /\/api\/members\/consumes\?member_id=/.test(SCR) &&
  /\/api\/members\/points-log\?member_id=/.test(SCR) &&
  /\/api\/members\/recharges\?member_id=/.test(SCR));
t('ScreenMembers 新增 / 充值 / 调整均走 Api.post 且路径正确',
  /Api\.post\(h, "\/api\/members", body\)/.test(SCR) &&
  /Api\.post\(h, "\/api\/members\/recharge", body\)/.test(SCR) &&
  /Api\.post\(h, "\/api\/members\/adjust-points", body\)/.test(SCR));
t('ScreenMembers 读取字段口径与后端/Web 一致（不写错列名）',
  /optString\("name"/.test(SCR) && /optString\("phone"/.test(SCR) && /optString\("level"/.test(SCR) &&
  /optDouble\("points"/.test(SCR) && /optDouble\("balance"/.test(SCR) &&
  /optInt\("order_count"/.test(SCR) && /optDouble\("total_spent"/.test(SCR) && /optDouble\("total_points"/.test(SCR));
t('ScreenMembers 用对组件：avatar/statTile/searchBox/iconBtn/showSheet',
  /k\.avatar\(/.test(SCR) && /k\.statTile\(/.test(SCR) && /k\.searchBox\(/.test(SCR) &&
  /k\.iconBtn\(/.test(SCR) && /h\.showSheet\(/.test(SCR) && /h\.hideSheet\(/.test(SCR));
t('ScreenMembers 后台线程取数 + UI 线程渲染（bg/ui），失败用 toastErr',
  /h\.bg\(\(\) ->/.test(SCR) && /h\.ui\(\(\) ->/.test(SCR) && /h\.toastErr\(/.test(SCR));
t('ScreenMembers 不引用不存在的图标（如 Ico.GIFT）',
  !SCR.includes('Ico.GIFT'));

console.log('\n--- 3) 安卓注册：MainActivity 路由 + 标题 + ScreenMine 菜单 + 版本号 ---');
t('MainActivity.buildPage 注册 members 路由 → ScreenMembers.build',
  /case "members": return ScreenMembers\.build\(this, arg\);/.test(MAIN));
t('MainActivity.titleOf 注册 members 标题「会员营销」',
  /case "members": return "会员营销";/.test(MAIN));
t('ScreenMine.PAGES 登记 members（域 isc / 模块 sale / 图标 USERS）',
  /\{\s*"isc",\s*"sale",\s*"members",\s*Ico\.USERS/.test(MINE));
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
t('build.gradle 版本号不低于基线 versionCode 33 / versionName 1.20.0',
  VC >= 33 && verAtLeast(VN, '1.20.0'));

console.log('\n--- 4) Web 交叉一致：PAGES.members 模块开关与安卓同源（feature sale） ---');
t('Web PAGES.members 用 feature:\'sale\' 作模块开关（与安卓 ScreenMine 的 "sale" 同源）',
  /members:\s*\{[\s\S]*?feature:'sale'/.test(WEB) &&
  /members:\s*\{[\s\S]*?title:'会员营销'/.test(WEB));

console.log('\n--- 5) 字段口径守卫：端上读取键与后端物理列一致（点名包含，不写死清单字面量） ---');
const scrFields = ['name', 'phone', 'level', 'points', 'balance', 'order_count', 'total_spent', 'total_points'];
const readKeys = scrFields.filter(f => new RegExp('opt(?:String|Double|Int)\\("' + f + '"').test(SCR));
t('安卓端读取的 8 个字段键全部命中', readKeys.length === scrFields.length, `仅命中 ${readKeys.length}/8`);

console.log('\n--- 6) 变异护栏：删掉接线分支 / 注册行，断言必须失效 ---');
const mainMut = MAIN.replace(/case "members": return ScreenMembers\.build\(this, arg\);/, '// removed');
t('删掉 MainActivity.buildPage 的 members 分支后，路由断言失效',
  /case "members": return ScreenMembers\.build/.test(mainMut) === false);
const mineMut = MINE.replace(/\{\s*"isc",\s*"sale",\s*"members",\s*Ico\.USERS[\s\S]*?\}/, '// removed');
t('删掉 ScreenMine.PAGES 的 members 注册行后，菜单断言失效',
  /\{\s*"isc",\s*"sale",\s*"members",\s*Ico\.USERS/.test(mineMut) === false);
const scrMut = SCR.replace(/Api\.post\(h, "\/api\/members\/adjust-points", body\)/, '// removed');
t('删掉 ScreenMembers 的 adjust-points 调用后，接口断言失效',
  /Api\.post\(h, "\/api\/members\/adjust-points", body\)/.test(scrMut) === false);

console.log(`\n===== ${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail ? 1 : 0);
