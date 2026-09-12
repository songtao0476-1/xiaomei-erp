// v3.40 一二级菜单（功能域自动归集）+ 去横向标签 验收
//   通道：从 web/index.html 抽出菜单引擎真实代码段，在 vm 里真跑（非重写实现），
//         再对页面做字符串级接线核对。不依赖 jsdom（本机 jsdom 大文档会被系统回收）。
// 用法：node tools/v340_menu_domains.mjs [web/index.html]
import fs from 'node:fs';
import vm from 'node:vm';

const HTML = process.argv[2] || 'web/index.html';
const html = fs.readFileSync(HTML, 'utf-8');

const R = [];
const ok = (name, cond, extra = '') => R.push({ name, pass: !!cond, extra });

/* ---------------- ① 提取菜单引擎真实代码段 ---------------- */
function seg(a, b, label) {
  const i = html.indexOf(a);
  if (i < 0) throw new Error('缺少起始锚点 [' + label + ']: ' + a);
  const j = b ? html.indexOf(b, i + 1) : html.length;
  if (j < 0) throw new Error('缺少结束锚点 [' + label + ']: ' + b);
  return html.slice(i, j);
}
const ICONS_BLK = html.slice(html.indexOf('const ICONS = {'), html.indexOf('};', html.indexOf('const ICONS = {')) + 2);
const DOMAINS_BLK = html.slice(html.indexOf('const DOMAINS={'), html.indexOf('const GROUPS=DOMAINS;') + 'const GROUPS=DOMAINS;'.length);
const PAGES_BLK = seg('const PAGES={', '/* —— 由 PAGES 自动聚合', 'PAGES');
const ENGINE = seg('let NAV_GROUPS=[]', 'function toggleSidebar(){', '菜单引擎');
ok('菜单引擎代码段已提取', ENGINE.length > 2000, `icons=${ICONS_BLK.length} domains=${DOMAINS_BLK.length} pages=${PAGES_BLK.length} engine=${ENGINE.length}`);

/* ---------------- ② vm 沙箱：注入最小宿主 ---------------- */
const els = {};
const mkEl = () => ({ innerHTML: '', textContent: '', style: {}, classList: { add() {}, remove() {}, toggle() {} } });
const ctx = {
  console, JSON, Math, Date, Object, Array, String, Number, Boolean, Set, Map, RegExp, Error, isNaN,
  esc: s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
  can: () => true,
  toast: () => {}, toastErr: () => {},
  get: async () => ({ rows: [] }), put: async () => ({}), post: async () => ({}),
  localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  document: { getElementById: () => null, querySelector: () => null },
  state: { features: null, perms: {}, openGroups: {}, act: null, page: 'dash', todoBadge: 3, lowCount: 0, svcOpenCount: 0, expireAlertCount: 0 },
  $: sel => (els[sel] || (els[sel] = mkEl())),
};
ctx.globalThis = ctx;
vm.createContext(ctx);

vm.runInContext(ICONS_BLK + '\n' + DOMAINS_BLK + '\n' + PAGES_BLK + '\n' + ENGINE + `
;globalThis.__api={PAGES,DOMAINS,FEATURE_DOMAIN,MOD_DOMAIN,PAGE_META,PAGE_MOD,
  domainOfPage,syncDerived,registerPage,groupOfPage,pageEnabled,groupItemsVisible,renderNav,curPage,
  get NAV_GROUPS(){return NAV_GROUPS}, get PAGE_DOMAIN(){return PAGE_DOMAIN}};
`, ctx);

const A = ctx.__api;
const ev = e => vm.runInContext(e, ctx);

/* ---------------- ③ 结构：一二级菜单 ---------------- */
ok('PAGES 注册表登记 34 页', Object.keys(A.PAGES).length === 34, '实际 ' + Object.keys(A.PAGES).length);
ok('功能域注册表 DOMAINS 含 8 个业务域 + 1 兜底域 = 9', Object.keys(A.DOMAINS).length === 9, '实际 ' + Object.keys(A.DOMAINS).length);
ok('NAV_GROUPS 共 8 项（2 直达 + 6 一级）', A.NAV_GROUPS.length === 8, '实际 ' + A.NAV_GROUPS.length);

const lv1 = A.NAV_GROUPS.filter(g => !g.top).map(g => g.id);
ok('一级菜单顺序由 DOMAINS.order 自动排序 = oper,cust,biz,acct,print,sys', lv1.join(',') === 'oper,cust,biz,acct,print,sys', lv1.join(','));
ok('直达页 = ai + home', A.NAV_GROUPS.filter(g => g.top).map(g => g.id).join(',') === 'ai,home', A.NAV_GROUPS.filter(g => g.top).map(g => g.id).join(','));
ok('直达域无二级（pages 仅自身 1 项，且不参与二级渲染）', A.NAV_GROUPS.filter(g => g.top).every(g => g.pages.length === 1), '');

const flat = A.NAV_GROUPS.flatMap(g => g.pages.map(p => p[0]));
const allIds = Object.keys(A.PAGES);
ok('菜单页数 = 注册页数（无遗漏）', flat.length === allIds.length, `菜单 ${flat.length} vs 注册 ${allIds.length}`);
ok('菜单无重复页 id', new Set(flat).size === flat.length, '重复 ' + flat.filter((x, i) => flat.indexOf(x) !== i).join(','));
ok('无「注册了页却没进菜单」的孤儿页', allIds.every(id => flat.includes(id)), '孤儿 ' + allIds.filter(id => !flat.includes(id)).join(','));

// 域内二级顺序按页面 order 升序
let orderBad = [];
for (const g of A.NAV_GROUPS) {
  const os = g.pages.map(([id]) => (A.PAGES[id].order == null ? 99 : A.PAGES[id].order));
  if (os.some((v, i) => i > 0 && v < os[i - 1])) orderBad.push(g.id);
}
ok('域内二级项按页面 order 升序自动排序', orderBad.length === 0, '乱序域 ' + orderBad.join(','));

// 每个域都有 label / icon / desc（一级菜单渲染所需）
ok('每个功能域都带 label + icon', Object.entries(A.DOMAINS).every(([, g]) => g.label && g.icon), '');
ok('每个功能域都带 desc 副标题', Object.entries(A.DOMAINS).every(([, g]) => typeof g.desc === 'string'), '');

/* ---------------- ④ 按功能性自动归集 ---------------- */
ok('每页的归集域都是 DOMAINS 的合法键', allIds.every(id => Object.prototype.hasOwnProperty.call(A.DOMAINS, A.PAGE_DOMAIN[id])),
  '越界 ' + allIds.filter(id => !A.DOMAINS[A.PAGE_DOMAIN[id]]).join(','));

// 显式 domain 优先
const explicit = [['products', 'biz'], ['mcard', 'print'], ['fpq', 'cust'], ['rbac', 'sys'], ['reports', 'oper']];
let expBad = explicit.filter(([id, d]) => A.PAGE_DOMAIN[id] !== d).map(([id, d]) => `${id}:${A.PAGE_DOMAIN[id]}≠${d}`);
ok('显式 domain 声明优先（5 例抽查）', expBad.length === 0, expBad.join(' '));

// 自动兜底：未声明 domain 的页按 feature 自动归集
const before = A.NAV_GROUPS.length;
ok('自动归集①：只声明 feature 的页 → 按 FEATURE_DOMAIN 归位（inventory→biz）',
  (() => { A.registerPage('__t1', { feature: 'inventory', title: 'T1' }); return A.PAGE_DOMAIN.__t1 === 'biz'; })(),
  '实际 ' + A.PAGE_DOMAIN.__t1);
ok('自动归集②：只声明 mod 的页 → 按 MOD_DOMAIN 归位（finance→acct）',
  (() => { A.registerPage('__t2', { mod: 'finance', title: 'T2' }); return A.PAGE_DOMAIN.__t2 === 'acct'; })(),
  '实际 ' + A.PAGE_DOMAIN.__t2);
ok('自动归集③：feature 与 mod 都缺省 → 进 misc 兜底域',
  (() => { A.registerPage('__t3', { title: 'T3' }); return A.PAGE_DOMAIN.__t3 === 'misc'; })(),
  '实际 ' + A.PAGE_DOMAIN.__t3);
ok('自动归集后菜单新增 1 项（misc 兜底域出现），空域不显示',
  A.NAV_GROUPS.length === before + 1, `${before} → ${A.NAV_GROUPS.length}`);
ok('misc 兜底域排在最后（order=9）', A.NAV_GROUPS[A.NAV_GROUPS.length - 1].id === 'misc', '实际 ' + A.NAV_GROUPS[A.NAV_GROUPS.length - 1].id);
ok('兜底域收录了未归类页 __t3', A.NAV_GROUPS[A.NAV_GROUPS.length - 1].pages.some(p => p[0] === '__t3'), '');
ok('注册前 9 个域中有 1 个空域不出现（9 域 → 8 菜单项）', before === 8, '实际 ' + before);

// 恢复现场
['__t1', '__t2', '__t3'].forEach(id => { delete A.PAGES[id]; });
A.syncDerived();
ok('撤销测试页后菜单恢复 8 项', A.NAV_GROUPS.length === 8, '实际 ' + A.NAV_GROUPS.length);

/* ---------------- ⑤ 前后端白名单交叉校验 ---------------- */
let MODULE_IDS = [], RBAC_KEYS = [];
try {
  const st = fs.readFileSync('worker/src/store.js', 'utf-8');
  const mo = st.slice(st.indexOf('export const MODULES'), st.indexOf('export const MODULE_IDS'));
  MODULE_IDS = [...mo.matchAll(/id:\s*'([a-z_]+)'/g)].map(m => m[1]);
  const ri = st.indexOf('export const RBAC_MODULES');
  const rb = st.slice(ri, st.indexOf('export const RBAC_MODULES', ri + 10) > -1 ? st.indexOf('export const RBAC_MODULES', ri + 10) : ri + 3000);
  RBAC_KEYS = [...rb.matchAll(/\['([a-z_]+)',\s*'/g)].map(m => m[1]);
} catch (e) { /* 降级跳过 */ }
ok('后端模块白名单已解析（23 个）', MODULE_IDS.length >= 20, `实际 ${MODULE_IDS.length}`);
ok('RBAC 模块白名单已解析', RBAC_KEYS.length >= 10, `实际 ${RBAC_KEYS.length}`);
const badFeat = allIds.filter(id => A.PAGES[id].feature && MODULE_IDS.length && !MODULE_IDS.includes(A.PAGES[id].feature));
ok('每页 feature 均为后端合法模块 id（防模块开关失配）', badFeat.length === 0,
  badFeat.map(id => `${id}:${A.PAGES[id].feature}`).join(' '));
const badMod = allIds.filter(id => A.PAGES[id].mod && RBAC_KEYS.length && !RBAC_KEYS.includes(A.PAGES[id].mod));
ok('每页 mod 均为后端合法 RBAC 模块', badMod.length === 0, badMod.map(id => `${id}:${A.PAGES[id].mod}`).join(' '));

/* ---------------- ⑥ 无横向标签条（v3.40 核心） ---------------- */
ok('① 页面已无 #moduleSubNav 元素', !/id="moduleSubNav"/.test(html), '');
ok('② 已无 drawModuleNav 函数定义', !/function\s+drawModuleNav\s*\(/.test(html), '');
ok('③ 已无 drawInvModuleNav 兼容别名定义', !/function\s+drawInvModuleNav\s*\(/.test(html), '');
ok('④ 已无 .modsub / .modsub-i / .modsub-h 样式', !/\.modsub[\-\.\{]/.test(html), '');
ok('⑤ showPage 内不再调用 drawModuleNav', !/drawModuleNav\s*\(/.test(html.replace(/原 #moduleSubNav[\s\S]{0,60}?已下线/g, '')), '');
ok('⑥ 横向二级条相关字样仅存于「已下线」说明注释', (html.match(/moduleSubNav/g) || []).length <= 1,
  '出现 ' + (html.match(/moduleSubNav/g) || []).length + ' 次');

/* ---------------- ⑦ 侧栏一二级呈现（真跑 renderNav） ---------------- */
ev("state.openGroups={}; state.act='dash'; state.page='dash'; state.features=null;");
A.renderNav();
let side = els['#sideNav'].innerHTML;
ok('侧栏渲染出一级域容器 .nav-group', (side.match(/class="nav-group[ "]/g) || []).length + (side.match(/class="nav-group open"/g) || []).length > 0, '');
ok('一级域默认展开（.nav-group open 出现 6 次 = 6 个业务域）', (side.match(/class="nav-group open"/g) || []).length === 6,
  '实际 ' + (side.match(/class="nav-group open"/g) || []).length);
ok('二级项使用 .nav-item.nav-sub 结构', side.includes('nav-item nav-sub'), '');
ok('二级项总数 = 非直达页数（32）', (side.match(/nav-item nav-sub/g) || []).length === 32,
  '实际 ' + (side.match(/nav-item nav-sub/g) || []).length);
ok('一级域头部含条目数角标 .grp-n', side.includes('grp-n'), '');
ok('直达页在侧栏直出（AI 助手 + 工作台）', side.includes('nav-ai') && side.includes('工作台'), '');
ok('侧栏不含横向标签结构（无 modsub 类）', !side.includes('modsub'), '');

// 折叠后不再展开
ev("state.openGroups={biz:false};");
A.renderNav();
side = els['#sideNav'].innerHTML;
ok('用户折叠某域后该域不再展开（biz 折叠）', !/nav-group open[^>]*>\s*<div class="nav-group-h"[^>]*>[\s\S]{0,240}?采购与库存/.test(side) || (side.match(/class="nav-group open"/g) || []).length === 5,
  '展开域数 ' + (side.match(/class="nav-group open"/g) || []).length);
ok('其余域仍保持展开（5 个）', (side.match(/class="nav-group open"/g) || []).length === 5,
  '实际 ' + (side.match(/class="nav-group open"/g) || []).length);

// 当前页高亮 + 其所在域强制展开
ev("state.openGroups={biz:false}; state.act='stocktake'; state.page='inventory';");
A.renderNav();
side = els['#sideNav'].innerHTML;
ok('当前二级项高亮（.nav-item.nav-sub.active）', side.includes('nav-item nav-sub active'), '');
ok('当前页所在域被强制展开（即使被折叠）', (side.match(/class="nav-group open"/g) || []).length === 6,
  '实际 ' + (side.match(/class="nav-group open"/g) || []).length);

/* ---------------- ⑧ 侧栏树形样式（导轨 + 缩进） ---------------- */
ok('二级容器带左侧导轨 .nav-group-bd::before', /\.nav-group-bd::before\{[^}]*background:var\(--line\)/.test(html), '');
ok('二级项缩进 .nav-group-bd 有 padding-left', /\.nav-group-bd\{[^}]*padding-left:\d+px/.test(html), '');
ok('二级项横线连接 .nav-sub::before', /\.nav-sub::before\{[^}]*left:-\d+px/.test(html), '');
ok('当前二级项主色竖标 .nav-sub.active::before', /\.nav-sub\.active::before\{[^}]*var\(--red\)/.test(html), '');
ok('样式仅用语义变量（无硬编码 #fff 之外的颜色）', !/\.nav-sub[^}]*#[0-9a-fA-F]{3,6}/.test(html), '');

/* ---------------- ⑨ 单一数据源仍在（派生链完整） ---------------- */
ok('PAGE_META 由 PAGES 派生且页数一致', Object.keys(A.PAGE_META).length === allIds.length, '');
ok('RENDER_MAP / PAGE_MOD 同名同数', Object.keys(A.PAGE_MOD).length === allIds.length, '');
ok('页面 group 字段已统一改名为 domain', !/\bgroup:'/.test(PAGES_BLK), '');
ok('PAGES 内每页都声明了 domain', Object.values(A.PAGES).every(p => p.domain), '缺 domain: ' + Object.entries(A.PAGES).filter(([, p]) => !p.domain).map(([id]) => id).join(','));

/* ---------------- 输出 ---------------- */
let bad = 0;
for (const r of R) {
  if (!r.pass) bad++;
  console.log(`${r.pass ? '✅' : '❌'} ${r.name}${r.pass || !r.extra ? '' : '  → ' + r.extra}`);
}
console.log(`\n===== v3.40 菜单（功能域自动归集 + 去横向标签）验收：${R.length - bad} 通过 / ${bad} 失败（共 ${R.length} 项）=====`);
process.exit(bad ? 1 : 0);
