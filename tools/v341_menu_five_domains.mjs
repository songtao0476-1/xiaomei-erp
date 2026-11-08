// v3.41 一级菜单固定 5 域（进销存/财务/人员/报表/系统）+ 功能自动归集 + 置顶快速开单 验收
//   通道：从 web/index.html 抽出菜单引擎真实代码段，在 vm 里真跑（非重写实现），
//         再对页面做字符串级接线核对。不依赖 jsdom（本机 jsdom 大文档会被系统回收）。
// 用法：node tools/v341_menu_five_domains.mjs [web/index.html]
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
// v3.80：v3.55 起 syncDerived() 依赖 MENU_GROUPS / PAGE_GROUP 等一批 PAGES 之前的常量，
// 旧提取段一个都没带 → vm 里 ReferenceError（PAGE_GROUP → MENU_GROUPS，逐个补是打地鼠）。
// 改为把「DOMAINS 起 → toggleSidebar 前」整段送进 vm：常量与引擎同源，今后加常量不会再漏。
const MENU_SRC = seg('const DOMAINS={', 'function toggleSidebar(){', '菜单引擎');
const ENGINE = seg('let NAV_GROUPS=[]', 'function toggleSidebar(){', '菜单引擎');
ok('菜单引擎代码段已提取', ENGINE.length > 2000, `icons=${ICONS_BLK.length} domains=${DOMAINS_BLK.length} pages=${PAGES_BLK.length} engine=${ENGINE.length}`);
ok('归集规则（FEATURE_DOMAIN/MOD_DOMAIN/DOMAIN_KEYWORDS）均在域定义段内',
  DOMAINS_BLK.includes('const FEATURE_DOMAIN=') && DOMAINS_BLK.includes('const MOD_DOMAIN=') && DOMAINS_BLK.includes('const DOMAIN_KEYWORDS='));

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

vm.runInContext(ICONS_BLK + '\n' + MENU_SRC + `
;globalThis.__api={PAGES,DOMAINS,FEATURE_DOMAIN,MOD_DOMAIN,DOMAIN_KEYWORDS,
  domainOfPage,syncDerived,registerPage,groupOfPage,pageEnabled,groupItemsVisible,renderNav,curPage,
  get NAV_GROUPS(){return NAV_GROUPS}, get PAGE_DOMAIN(){return PAGE_DOMAIN}, get PINNED_PAGES(){return PINNED_PAGES},
  get PAGE_META(){return PAGE_META}, get PAGE_MOD(){return PAGE_MOD}, get NAV(){return NAV}};
`, ctx);

const A = ctx.__api;
const ev = e => vm.runInContext(e, ctx);
// v3.55 起 NAV_GROUPS 是三级（域.groups[].pages），非 top 域的 g.pages 恒为空数组。
// 工具统一走 pagesOf() 取页，避免把「页面都在组里」误判成孤儿页。
const pagesOf = g => (g.groups && g.groups.length ? g.groups.flatMap(x => x.pages) : g.pages);
const navHTML = () => { ev('renderNav()'); return ctx.$('#sideNav').innerHTML; };

const EXPECT = {
  ai: 'ai', dash: 'home',
  // 进销存管理 31（v3.80 同步至 PAGES 真相源）
  sale: 'isc', approvals: 'isc', templates: 'isc', drafts: 'isc', pos: 'isc', combos: 'isc',
  promotions: 'isc', pickings: 'isc', products: 'isc', members: 'isc', purchase: 'isc', inventory: 'isc',
  reorder: 'isc', costing: 'isc', assemble: 'isc', borrows: 'isc', printq: 'isc', transfer: 'isc',
  stocktake: 'isc', batches: 'isc', serials: 'isc', warehouse: 'isc', racks: 'isc', models: 'isc',
  crm: 'isc', parties: 'isc', care: 'isc', mcard: 'isc', label: 'isc', racklabel: 'isc',
  quotes: 'isc',
  // 财务管理 8（v3.80 同步至 PAGES 真相源）
  finance: 'fin', vouchers: 'fin', accounts: 'fin', ledger: 'fin', balances: 'fin', bsheet: 'fin',
  fpq: 'fin', invoices: 'fin',
  // 人员管理 5（v3.80 同步至 PAGES 真相源）
  employees: 'hr', rbac: 'hr', service: 'hr', machines: 'hr', commission: 'hr',
  // 报表管理 9（v3.80 同步至 PAGES 真相源）
  reports: 'rpt', goals: 'rpt', cockpit: 'rpt', forecast: 'rpt', dues: 'rpt', alerts: 'rpt',
  brief: 'rpt', wreport: 'rpt', export: 'rpt',
  // 系统管理 10（v3.80 同步至 PAGES 真相源）
  printset: 'sys', modules: 'sys', sysparams: 'sys', docrules: 'sys', backup: 'sys', messages: 'sys',
  recycle: 'sys', output: 'sys', auditlogs: 'sys', fields: 'sys',
};
/* 页数常量一律由规划表推导：新增页面只需在上面登记一行，
   不必再改散落各处的 36 / 34 / 15（v3.48 曾因硬编码一次性红 10 条）。 */
const NP_ALL = Object.keys(EXPECT).length;                                        // 注册页总数
const NP_SUB = Object.values(EXPECT).filter(d => d !== 'ai' && d !== 'home').length; // 二级项总数（排除 2 个直达域）
const NP_ISC = Object.values(EXPECT).filter(d => d === 'isc').length;               // 进销存域项数
const NP_FIN = Object.values(EXPECT).filter(d => d === 'fin').length;
const NP_HR  = Object.values(EXPECT).filter(d => d === 'hr').length;
const NP_RPT = Object.values(EXPECT).filter(d => d === 'rpt').length;
const NP_SYS = Object.values(EXPECT).filter(d => d === 'sys').length;

/* ---------------- ③ 结构：固定 5 个一级菜单 ---------------- */
ok('PAGES 注册表登记 ' + NP_ALL + ' 页', Object.keys(A.PAGES).length === NP_ALL, '实际 ' + Object.keys(A.PAGES).length);
ok('DOMAINS = 2 直达域 + 5 业务域（共 7）', Object.keys(A.DOMAINS).length === 7, '实际 ' + Object.keys(A.DOMAINS).join(','));
ok('不存在独立的「其它功能」兜底域（misc）', !('misc' in A.DOMAINS) && !Object.values(A.PAGE_DOMAIN).includes('misc'));

ok('NAV_GROUPS 共 7 项（2 直达 + 5 一级）', A.NAV_GROUPS.length === 7, '实际 ' + A.NAV_GROUPS.length);
const lv1 = A.NAV_GROUPS.filter(g => !g.top);
ok('一级菜单恰 5 个', lv1.length === 5, '实际 ' + lv1.length);
ok('一级菜单 = 进销存管理 / 财务管理 / 人员管理 / 报表管理 / 系统管理',
  lv1.map(g => g.label).join(' / ') === '进销存管理 / 财务管理 / 人员管理 / 报表管理 / 系统管理',
  lv1.map(g => g.label).join(' / '));
ok('一级菜单 id = isc,fin,hr,rpt,sys（按 DOMAINS.order 自动排序）',
  lv1.map(g => g.id).join(',') === 'isc,fin,hr,rpt,sys', lv1.map(g => g.id).join(','));
ok('直达页 = ai + home', A.NAV_GROUPS.filter(g => g.top).map(g => g.id).join(',') === 'ai,home',
  A.NAV_GROUPS.filter(g => g.top).map(g => g.id).join(','));
ok('直达域无二级（pages 仅自身 1 项）', A.NAV_GROUPS.filter(g => g.top).every(g => g.pages.length === 1));
ok('每个功能域都带 label + icon + desc',
  Object.entries(A.DOMAINS).every(([, g]) => g.label && g.icon && typeof g.desc === 'string'));

/* ---------------- ④ 归集结果：逐页核对 ---------------- */

const wrong = Object.entries(EXPECT).filter(([id, d]) => A.PAGE_DOMAIN[id] !== d).map(([id, d]) => `${id}:${A.PAGE_DOMAIN[id]}≠${d}`);
ok(`${NP_ALL} 页归集结果与规划表逐页一致`, wrong.length === 0, wrong.join(' '));
ok('归集期望表覆盖全部注册页（无漏测）', Object.keys(EXPECT).length === Object.keys(A.PAGES).length);

const byDomain = {};
for (const g of lv1) byDomain[g.id] = pagesOf(g).map(p => p[0]);
ok('进销存管理 ' + NP_ISC + ' 项', byDomain.isc.length === NP_ISC, byDomain.isc.length + ':' + byDomain.isc.join(','));
ok('财务管理 ' + NP_FIN + ' 项', byDomain.fin.length === NP_FIN, byDomain.fin.length + ':' + byDomain.fin.join(','));
ok('人员管理 ' + NP_HR + ' 项', byDomain.hr.length === NP_HR, byDomain.hr.length + ':' + byDomain.hr.join(','));
ok('报表管理 ' + NP_RPT + ' 项', byDomain.rpt.length === NP_RPT, byDomain.rpt.length + ':' + byDomain.rpt.join(','));
ok('系统管理 ' + NP_SYS + ' 项', byDomain.sys.length === NP_SYS, byDomain.sys.length + ':' + byDomain.sys.join(','));
ok(`二级项合计 ${NP_SUB}（${NP_ALL} − 2 直达）`, lv1.reduce((n, g) => n + pagesOf(g).length, 0) === NP_SUB);

const flat = A.NAV.map(x => x.id);   // 引擎自带的全扁平展开（兼容三级结构）
const allIds = Object.keys(A.PAGES);
ok('菜单页数 = 注册页数（无遗漏）', flat.length === allIds.length, `菜单 ${flat.length} vs 注册 ${allIds.length}`);
ok('菜单无重复页 id', new Set(flat).size === flat.length);
ok('无「注册了页却没进菜单」的孤儿页', allIds.every(id => flat.includes(id)), '孤儿 ' + allIds.filter(id => !flat.includes(id)).join(','));

let orderBad = [];
for (const g of A.NAV_GROUPS) {
  // v3.55 三级：排序单位是「二级组内」，组与组之间按 MENU_GROUPS.order 排，
  // 所以把各组串成一条以后 order 本来就不该全局单调。逐组检查才是有意义的断言。
  const groups = g.groups && g.groups.length ? g.groups : [{ id: 'top', pages: g.pages }];
  for (const grp of groups) {
    const os = grp.pages.map(([id]) => (A.PAGES[id].order == null ? 99 : A.PAGES[id].order));
    if (os.some((v, i) => i > 0 && v < os[i - 1])) orderBad.push(g.id + '/' + (grp.id || 'top'));
  }
}
ok('每个二级组内按页面 order 升序自动排序（v3.55 三级结构）', orderBad.length === 0, '乱序组 ' + orderBad.join(','));
ok('一级菜单顺序随 DOMAINS.order 变化（改 order 即换序）', (() => {
  const saved = A.DOMAINS.isc.order; A.DOMAINS.isc.order = 99; ev('syncDerived()');
  const last = A.NAV_GROUPS.filter(g => !g.top).map(g => g.id).pop();
  A.DOMAINS.isc.order = saved; ev('syncDerived()');
  return last === 'isc';
})(), '');

/* ---------------- ⑤ 四层自动归集实证 ---------------- */
// ① 显式 domain 优先
ok('归集①显式 domain 优先（即使 feature 指向别的域）',
  A.PAGE_DOMAIN.mcard === 'isc' && A.PAGES.mcard.feature === 'products');
// ② feature 映射
ev("registerPage('zz_feat',{title:'XX',feature:'inventory'})");
ok('归集②只声明 feature → 按 FEATURE_DOMAIN 自动归位（inventory→isc）',
  A.PAGE_DOMAIN.zz_feat === 'isc' && pagesOf(A.NAV_GROUPS.find(g => g.id === 'isc')).some(p => p[0] === 'zz_feat'));
ev("PAGES['zz_feat2']={title:'YY',feature:'wreport'};syncDerived()");
ok('归集②只声明 feature → 跨域映射正确（wreport→rpt）', A.PAGE_DOMAIN.zz_feat2 === 'rpt');
delete A.PAGES.zz_feat2; ev('syncDerived()');
// ③ mod 映射
ev("registerPage('zz_mod',{title:'ZZ',mod:'reports'})");
ok('归集③只声明 mod → 按 MOD_DOMAIN 自动归位（reports→rpt）',
  A.PAGE_DOMAIN.zz_mod === 'rpt' && pagesOf(A.NAV_GROUPS.find(g => g.id === 'rpt')).some(p => p[0] === 'zz_mod'));
// ④ 关键词
ev("registerPage('zz_kw',{title:'季度经营看板',sub:'趋势大盘'})");
ok('归集④什么都没声明 → 标题关键词命中（看板/趋势→rpt）', A.PAGE_DOMAIN.zz_kw === 'rpt');
// 兜底
ev("registerPage('zz_none',{title:'qwerty 页',sub:'zzz'})");
ok('归集⑤全未命中 → 兜底落进「系统管理」（不再有独立其它功能域）',
  A.PAGE_DOMAIN.zz_none === 'sys' && pagesOf(A.NAV_GROUPS.find(g => g.id === 'sys')).some(p => p[0] === 'zz_none'));
delete A.PAGES.zz_feat; delete A.PAGES.zz_mod; delete A.PAGES.zz_kw; delete A.PAGES.zz_none; ev('syncDerived()');
// 注册一行 → 全链自动生成
ev("registerPage('zz_chain',{title:'连锁验证',feature:'purchase'})");
ok('注册一行 → 菜单 + 元信息 + 分发 + 归属 全链自动生成',
  pagesOf(A.NAV_GROUPS.find(g => g.id === 'isc')).some(p => p[0] === 'zz_chain')
  && A.PAGE_META.zz_chain[0] === '连锁验证'
  && A.PAGE_DOMAIN.zz_chain === 'isc');
ok('重复注册同一 id 被拒绝', ev("registerPage('zz_chain',{title:'x'})") === false);
delete A.PAGES.zz_chain; ev('syncDerived()');
ok(`清理后派生表精确还原（${NP_ALL} 页 / 5 一级 / ${NP_SUB} 二级）`,
  Object.keys(A.PAGES).length === NP_ALL && A.NAV_GROUPS.filter(g => !g.top).length === 5
  && A.NAV_GROUPS.filter(g => !g.top).reduce((n, g) => n + pagesOf(g).length, 0) === NP_SUB);

/* ---------------- ⑥ 置顶：快速开单 ---------------- */
ok('置顶项集合 = PAGES 中所有声明 pin 的页（含销售开单）',
  A.PINNED_PAGES.includes('sale') && A.PINNED_PAGES.length === Object.values(A.PAGES).filter(p => p.pin).length,
  A.PINNED_PAGES.join(','));
ok('置顶项展示名由 PAGES.sale.pin 声明 = 快速开单', A.PAGES.sale.pin === '快速开单');
const h1 = navHTML();
ok('renderNav 真实输出以置顶区开头', h1.trimStart().startsWith('<div class="nav-quick">'), h1.slice(0, 60));
ok('置顶区含「快速开单」', h1.includes('快速开单'));
ok('置顶项数 = PAGES 中 pin 的页数', (h1.match(/class="nav-quick-i/g) || []).length === A.PINNED_PAGES.length);
ok('置顶区位于 5 个一级菜单之前（真置顶）',
  h1.indexOf('nav-quick') < h1.indexOf('grp-label'));
ok('置顶点击进入销售开单页', /onclick="showPage\('sale'\)"/.test(h1));
// 受模块开关约束
ev("state.features=['finance']");
const h2 = navHTML();
ok('关闭 sale 模块后置顶项自动消失', !h2.includes('快速开单'));
ok('关闭 sale 模块后「销售开单」二级项同步消失', !h2.includes('销售开单'));
ev('state.features=null');

/* ---------------- ⑦ renderNav 真实渲染输出 ---------------- */
const h3 = navHTML();
ok('渲染出 5 个一级菜单标签', (h3.match(/class="grp-label"/g) || []).length === 5, String((h3.match(/class="grp-label"/g) || []).length));
ok('5 个一级菜单名称全部出现在侧栏', ['进销存管理', '财务管理', '人员管理', '报表管理', '系统管理'].every(n => h3.includes(n)));
ok('直达页（AI 助手 / 工作台）仍在侧栏', h3.includes('AI 助手') && h3.includes('工作台'));
/* v3.47 精简侧栏：一级域默认折叠 —— 首屏只剩「快速开单 + AI 助手 + 工作台 + 5 行域」 */
ok(`默认全部折叠（精简侧栏，首屏不再铺开 ${NP_SUB} 项二级）`,
  (h3.match(/class="nav-group open"/g) || []).length === 0, String((h3.match(/class="nav-group open"/g) || []).length));
ok('默认折叠态下不渲染任何二级项',
  (h3.match(/class="nav-item nav-sub/g) || []).length === 0, String((h3.match(/class="nav-item nav-sub/g) || []).length));
ok('折叠态仍显示 5 个域标题 + 各自条目数角标（不进也知道有几项）',
  (h3.match(/class="grp-n"/g) || []).length === 5 && h3.includes('<span class="grp-n">' + NP_ISC + '</span>'));
ok('逐域展开后二级项总数 = ' + NP_SUB + '（折叠只是收拢，功能一个没少）', (() => {
  let n = 0;
  for (const g of A.NAV_GROUPS.filter(x => !x.top)) {
    ev(`state.openGroups={${g.id}:true}`);
    n += (navHTML().match(/class="nav-item nav-sub/g) || []).length;
  }
  ev('state.openGroups={}');
  return n === NP_SUB;
})());
ok('展开进销存后渲染出全部 ' + NP_ISC + ' 项二级', (() => {
  ev('state.openGroups={isc:true}'); const h = navHTML(); ev('state.openGroups={}');
  return (h.match(/class="nav-item nav-sub/g) || []).length === NP_ISC && h.includes('货位管理');
})());
ok('手风琴：展开第二个域时第一个域自动收起（同时只开一个）', (() => {
  ev('state.openGroups={isc:true}'); ev("toggleGroup('fin')");
  const h = navHTML(); ev('state.openGroups={}');
  return (h.match(/class="nav-group open"/g) || []).length === 1
    && h.includes('明细账') && !h.includes('货位管理');
})());
ok('再次点击同一域 = 收起（回到精简首屏）', (() => {
  ev('state.openGroups={fin:true}'); ev("toggleGroup('fin')");
  const h = navHTML(); ev('state.openGroups={}');
  return (h.match(/class="nav-group open"/g) || []).length === 0;
})());
ok('当前页高亮：切到会计科目后「财务管理」内该项 active', (() => {
  ev("state.act='accounts';state.page='accounts'");
  const h = navHTML();
  return /nav-item nav-sub active[^>]*onclick="showPage\('accounts'\)"/.test(h);
})());
ok('当前页所在域恒展开（即使被折叠过）', (() => {
  ev("state.openGroups={fin:false};state.act='ledger';state.page='ledger'");
  const h = navHTML();
  ev("state.openGroups={};state.act='dash';state.page='dash'");
  return h.includes('明细账') && /nav-group open[^>]*>\s*<div class="nav-group-h" onclick="toggleGroup\('fin'\)"/.test(h);
})());
ok('折叠某一级域后其二级项不再渲染', (() => {
  ev("state.openGroups={isc:false}"); const h = navHTML(); ev("state.openGroups={}");
  return !h.includes('货位管理') && h.includes('财务管理');
})());

/* ---------------- ⑦′ 派生链完整性 ---------------- */
ok(`PAGE_META 键集 = PAGES 键集（${NP_ALL}）`, Object.keys(A.PAGE_META).length === NP_ALL, String(Object.keys(A.PAGE_META).length));
ok(`PAGE_MOD 键集 = PAGES 键集（${NP_ALL}）`, Object.keys(A.PAGE_MOD).length === NP_ALL, String(Object.keys(A.PAGE_MOD).length));
ok('PAGES 内每页都声明了 domain', Object.values(A.PAGES).every(p => p.domain),
  '缺 domain: ' + Object.entries(A.PAGES).filter(([, p]) => !p.domain).map(([id]) => id).join(','));

/* ---------------- ⑦″ 前后端白名单交叉校验（防模块开关失配） ---------------- */
let MODULE_IDS = [], RBAC_KEYS = [];
try {
  const st = fs.readFileSync('worker/src/store.js', 'utf-8');
  const mo = st.slice(st.indexOf('export const MODULES'), st.indexOf('export const MODULE_IDS'));
  MODULE_IDS = [...mo.matchAll(/id:\s*'([a-z_]+)'/g)].map(m => m[1]);
  const ri = st.indexOf('export const RBAC_MODULES');
  RBAC_KEYS = [...st.slice(ri, ri + 4000).matchAll(/\['([a-z_]+)',\s*'/g)].map(m => m[1]);
} catch (e) { /* 降级跳过 */ }
ok('后端模块白名单已解析（≥20）', MODULE_IDS.length >= 20, `实际 ${MODULE_IDS.length}`);
ok('RBAC 模块白名单已解析（≥10）', RBAC_KEYS.length >= 10, `实际 ${RBAC_KEYS.length}`);
const badFeat = allIds.filter(id => A.PAGES[id].feature && MODULE_IDS.length && !MODULE_IDS.includes(A.PAGES[id].feature));
ok('每页 feature 均为后端合法模块 id（防模块开关失配）', badFeat.length === 0,
  badFeat.map(id => `${id}:${A.PAGES[id].feature}`).join(' '));
const badMod = allIds.filter(id => A.PAGES[id].mod && RBAC_KEYS.length && !RBAC_KEYS.includes(A.PAGES[id].mod));
ok('每页 mod 均为后端合法 RBAC 模块', badMod.length === 0, badMod.map(id => `${id}:${A.PAGES[id].mod}`).join(' '));

/* ---------------- ⑧ 页面接线与旧痕迹 ---------------- */
ok('页面无旧兼容别名 drawInvModuleNav', !html.includes('function drawInvModuleNav'));
ok('showPage 内不再调用 drawModuleNav', !/drawModuleNav\s*\(/.test(html));
ok('moduleSubNav 字样仅存于「已下线」说明注释（≤1）', (html.match(/moduleSubNav/g) || []).length <= 1,
  String((html.match(/moduleSubNav/g) || []).length));
ok('页面无旧横向二级标签条元素 #moduleSubNav', !html.includes('id="moduleSubNav"'));
ok('页面无旧横向标签条函数 drawModuleNav', !html.includes('function drawModuleNav'));
ok('页面无旧 .modsub 样式类', !/\.modsub[\-{:]/.test(html));
ok('PAGES 内不再使用旧字段名 group:', !/^\s{2}\w+:\s*\{[^}]*\bgroup:'/m.test(PAGES_BLK));
ok('DOMAINS 内不再出现旧 6 域 id（oper/cust/biz/acct/print）',
  !/^\s{2}(oper|cust|biz|acct|print):/m.test(DOMAINS_BLK));
ok('侧栏精修样式在位（二级导轨 + 当前项竖标）',
  html.includes('.nav-group-bd::before') && html.includes('.nav-sub.active::before'));
ok('二级项缩进与横线连接样式在位',
  /\.nav-group-bd\{[^}]*padding-left:\d+px/.test(html) && /\.nav-sub::before\{[^}]*left:-\d+px/.test(html));
ok('侧栏二级样式无硬编码色（仅语义变量）', !/\.nav-sub[^}]*#[0-9a-fA-F]{3,6}/.test(html));
ok('折叠态无二级项渲染，且 5 个一级域标题恒在（域不会「消失」）', (() => {
  ev("state.openGroups={isc:false}"); const h = navHTML(); ev("state.openGroups={}");
  return (h.match(/class="nav-item nav-sub/g) || []).length === 0 && (h.match(/class="grp-label"/g) || []).length === 5;
})(), '');
ok('置顶样式走语义变量（无硬编码主色）',
  /\.nav-quick-i\{[^}]*var\(--red\)/.test(html) && /\.nav-quick-i\{[^}]*var\(--red-deep\)/.test(html));
ok('置顶样式仅用 #fff 作反白', (() => {
  const m = html.match(/\.nav-quick[\s\S]{0,400}?\n\.nav-ai\{/); if (!m) return false;
  const hex = m[0].match(/#[0-9a-fA-F]{3,6}/g) || [];
  return hex.every(x => x.toLowerCase() === '#fff');
})());

/* ---------------- ⑨ 输出 ---------------- */
let bad = 0;
const w = Math.max(...R.map(r => r.name.length));
for (const r of R) {
  if (!r.pass) bad++;
  console.log(`${r.pass ? '✅' : '❌'} ${r.name}${r.pass ? '' : '  →  ' + (r.extra || '')}`);
}
console.log('\n===== v3.41 一级菜单固定 5 域：' + (R.length - bad) + ' 通过 / ' + bad + ' 失败（共 ' + R.length + '）=====');
process.exit(bad ? 1 : 0);
