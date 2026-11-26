// v3.38 一二级菜单「单一数据源自动生成」验收：jsdom 真跑 web/index.html。
// 核心命题：PAGES 注册表是唯一真相源 —— 菜单结构 / 页面元信息 / 视图分发 / RBAC 模块 /
//           库存子导航 五张表全部由它自动聚合；注册一行即全链生效，杜绝手工维护漂移。
// 用法：NODE_PATH=<ws>/node_modules node tools/v338_menu_autogen.mjs web/index.html
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { JSDOM, VirtualConsole } = require('jsdom');

const HTML = process.argv[2] || 'web/index.html';
const html = fs.readFileSync(HTML, 'utf-8');

/* -------- 从后端 store.js 解析权威白名单（模块目录 / RBAC 模块），实现前后端交叉校验 -------- */
const STORE = 'worker/src/store.js';
let MODULE_IDS = [], RBAC_KEYS = [];
try {
  const st = fs.readFileSync(STORE, 'utf-8');
  const mo = st.slice(st.indexOf('export const MODULES'), st.indexOf('export const MODULE_IDS'));
  MODULE_IDS = [...mo.matchAll(/id:\s*'([a-z_]+)'/g)].map(m => m[1]);
  const rb = st.slice(st.indexOf('export const RBAC_MODULES'), st.indexOf('RBAC_MODULES.length') === -1 ? st.indexOf('export const RBAC_MODULES') + 2000 : st.indexOf('RBAC_MODULES.length'));
  RBAC_KEYS = [...rb.matchAll(/\['([a-z_]+)',\s*'/g)].map(m => m[1]);
} catch (e) { /* 解析失败时降级为跳过该组断言 */ }

const jserrs = [];
const vc = new VirtualConsole();
vc.on('jsdomError', e => jserrs.push(String(e.message || e).slice(0, 240)));
vc.on('error', (...a) => jserrs.push('console.error: ' + a.join(' ').slice(0, 240)));

const dom = new JSDOM(html, {
  runScripts: 'dangerously', url: 'https://erp.mbbm.asia/', pretendToBeVisual: true,
  virtualConsole: vc,
  beforeParse(w) {
    w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
    w.scrollTo = () => {};
    w.TextEncoder = TextEncoder;
    w.TextDecoder = TextDecoder;
    w.Response = class {
      constructor(b, i = {}) { this._b = b; this.status = i.status || 200; this.ok = this.status < 400; this.headers = { get: () => 'application/json' }; }
      async json() { return JSON.parse(this._b); }
      async text() { return String(this._b); }
    };
    w.fetch = async (url, opt = {}) => {
      const u = String(url);
      if (u.includes('/api/me')) return new w.Response(JSON.stringify({
        user: { id: 1, name: '演示用户', biz_name: '宏远机械配件' },
        workspace: { id: 1, name: '宏远机械配件' }, perms: {}, role: 'owner',
      }));
      if (u.includes('/api/racks')) return new w.Response(JSON.stringify({ rows: [] }));
      if (u.includes('/api/products')) return new w.Response(JSON.stringify({ rows: [], total: 0 }));
      if (u.includes('/api/categories') || u.includes('/api/warehouses')) return new w.Response(JSON.stringify({ rows: [] }));
      return new w.Response(JSON.stringify({ rows: [] }));
    };
    w.localStorage.setItem('erp_token', 'stub-token');
  },
});

const W = dom.window;
await new Promise(r => setTimeout(r, 400));

const R = [];
const ok = (name, cond, extra = '') => R.push({ name, pass: !!cond, extra });
const ev = e => W.eval(e);
const D = W.document;
const sideHTML = () => (D.querySelector('#sideNav') ? D.querySelector('#sideNav').innerHTML : '');

/* ================= A. 单一数据源结构 ================= */
const PAGES = ev('PAGES'), GROUPS = ev('GROUPS'), NG = ev('NAV_GROUPS');

ok('PAGES 注册表登记 34 页', Object.keys(PAGES).length === 34, '实际 ' + Object.keys(PAGES).length);
ok('GROUPS 共 8 组（2 直达 + 6 一级）', Object.keys(GROUPS).length === 8, '实际 ' + Object.keys(GROUPS).length);
ok('一/二级结构：NAV_GROUPS 共 8 项', NG.length === 8, '实际 ' + NG.length);

const lv1 = NG.filter(g => !g.top).map(g => g.id);
ok('6 个一级菜单组顺序正确', lv1.join(',') === 'oper,cust,biz,acct,print,sys', lv1.join(','));
ok('2 个直达页 = ai + dash', NG.filter(g => g.top).map(g => g.id).join(',') === 'ai,home', NG.filter(g => g.top).map(g => g.id).join(','));

// 每个 PAGES 页必须恰好出现在一个组里（无遗漏 / 无重复）
const flat = NG.flatMap(g => g.pages.map(([id]) => id));
const allIds = Object.keys(PAGES);
ok('NAV_GROUPS 页数 = PAGES 页数（无遗漏）', flat.length === allIds.length, `菜单 ${flat.length} vs 注册 ${allIds.length}`);
ok('菜单无重复页 id', new Set(flat).size === flat.length, '重复 ' + flat.filter((x, i) => flat.indexOf(x) !== i).join(','));
ok('无「注册了页却没进菜单」的孤儿页', allIds.every(id => flat.includes(id)), '孤儿 ' + allIds.filter(id => !flat.includes(id)).join(','));
ok('菜单里没有「未注册」的幽灵页', flat.every(id => !!PAGES[id]), '幽灵 ' + flat.filter(id => !PAGES[id]).join(','));

// 组归属一致性
const badGroup = NG.flatMap(g => g.pages.map(([id]) => ({ id, gid: g.id })))
  .filter(x => !GROUPS[x.gid] || PAGES[x.id].group !== x.gid);
ok('每页所在组与其 group 声明一致', badGroup.length === 0, JSON.stringify(badGroup));

// order 决定组内顺序：唯一且升序
const orderBad = NG.filter(g => g.pages.length > 1).filter(g => {
  const os = g.pages.map(([id]) => PAGES[id].order);
  return os.some(o => o == null) || new Set(os).size !== os.length || os.some((o, i) => i && o < os[i - 1]);
});
ok('每组内 order 唯一且升序（菜单顺序确定）', orderBad.length === 0, orderBad.map(g => g.id).join(','));

ok('每页都有标题与副标题', allIds.every(id => PAGES[id].title && PAGES[id].sub), allIds.filter(id => !PAGES[id].title || !PAGES[id].sub).join(','));
ok('每页都有图标', allIds.every(id => !!PAGES[id].icon), allIds.filter(id => !PAGES[id].icon).join(','));

// 五张派生表键集必须完全同源
const keysEq = (a, b) => a.length === b.length && a.every(k => b.includes(k));
ok('RENDER_MAP 键集 === PAGES 键集', keysEq(Object.keys(ev('RENDER_MAP')), allIds));
ok('PAGE_META 键集 === PAGES 键集', keysEq(Object.keys(ev('PAGE_META')), allIds));
ok('PAGE_MOD 键集 === PAGES 键集', keysEq(Object.keys(ev('PAGE_MOD')), allIds));
ok('INV_PAGE_IDS 与 PAGES 的 inv:true 同源', keysEq(ev('INV_PAGE_IDS'), allIds.filter(id => PAGES[id].inv)), ev('INV_PAGE_IDS').join(','));

// 分发器必须都能落地到真实函数
const badRender = allIds.filter(id => typeof W[ev(`RENDER_MAP['${id}']`)] !== 'function');
ok('每页 render 都指向已定义函数', badRender.length === 0, badRender.join(','));

// 前后端交叉校验：feature 必须是后端模块目录里的合法 id
if (MODULE_IDS.length) {
  const badFeat = allIds.filter(id => {
    const f = PAGES[id].feature;
    return f != null && f !== '' && !MODULE_IDS.includes(f);
  });
  ok(`每页 feature 均为后端模块目录合法 id（${MODULE_IDS.length} 个）`, badFeat.length === 0,
    badFeat.map(id => `${id}->${PAGES[id].feature}`).join(','));
  ok('wreport / export / racks 各自独立跟随同名模块', ['wreport', 'export', 'racks'].every(id => PAGES[id].feature === id),
    ['wreport', 'export', 'racks'].map(id => `${id}->${PAGES[id].feature}`).join(','));
} else {
  ok('（跳过）后端模块目录解析失败', false, '未读到 ' + STORE);
}
if (RBAC_KEYS.length) {
  const badMod = allIds.filter(id => { const m = PAGES[id].mod; return m != null && m !== '' && !RBAC_KEYS.includes(m); });
  ok(`每页 mod 均为后端 RBAC 模块合法 key（${RBAC_KEYS.length} 个）`, badMod.length === 0,
    badMod.map(id => `${id}->${PAGES[id].mod}`).join(','));
}

// 手写副本必须已被消灭
const src = html;
ok('源码已无手写 INV_SUBPAGES 数组', !/const\s+INV_SUBPAGES\s*=/.test(src));
ok('源码已无手写 PRINT_PAGES 数组', !/const\s+PRINT_PAGES\s*=/.test(src));
ok('源码已无手写 INV_MODULE 表', !/const\s+INV_MODULE\s*=/.test(src));
ok('源码已无手写 NAV_GROUPS 字面量（改为派生）', !/const\s+NAV_GROUPS\s*=\s*\[/.test(src));
ok('源码已无手写 PAGE_MOD 字面量（改为派生）', !/const\s+PAGE_MOD\s*=\s*\{/.test(src));
ok('源码已无逐页 if(id===) 角标分支', !/id==='inventory'&&state\.lowCount/.test(src));

/* ================= B. 模块开关守卫语义 ================= */
const setF = v => ev(`state.features=${v}`);
const on = id => ev(`pageEnabled('${id}')`);

setF('null');
ok('未配置模块清单 → 全页可用', allIds.every(id => on(id)));
setF('["products"]');
ok('打印四页跟随 products 模块开关', ['mcard', 'label', 'racklabel', 'output'].every(on));
ok('未启用的模块被正确拦截（employees）', !on('employees'));
ok('racks 不再错误地跟随 inventory（独立开关）', !on('racks') && on('inventory') === false);
setF('["inventory"]');
ok('库存五子页跟随 inventory 开关', ['inventory', 'transfer', 'stocktake', 'batches', 'warehouse'].every(on));
setF('["racks"]');
ok('racks 跟随自身模块开关（不再被 inventory 连坐）', on('racks') && !on('inventory'));
setF('["reports"]');
ok('reports 开 · wreport 关 · export 关（三者互不连坐）', on('reports') && !on('wreport') && !on('export'));
setF('["wreport"]');
ok('wreport 开 · reports 关', on('wreport') && !on('reports'));
setF('["export"]');
ok('export 开 · reports 关', on('export') && !on('reports'));
setF('["finance"]');
ok('在线收款 fpq 跟随 finance 模块', on('fpq'));
setF('["sale"]');
ok('在线收款不跟随 sale（错配回归）', !on('fpq'));
ok('AI / 工作台 / 功能模块页恒可用（防关多了无法自助开回）', on('ai') && on('dash') && on('modules'));
setF('null');

/* ================= C. 自动生成：注册一行 → 全链生效 ================= */
const bizBefore = ev('NAV_GROUPS').find(g => g.id === 'biz').pages.length;
const reg = ev(`registerPage('zzz_demo',{group:'biz',title:'演示页',sub:'自动生成验证',icon:'🧪',render:'renderDash',order:99,feature:'products'})`);
ok('registerPage 注册成功返回 true', reg === true, String(reg));

const biz = ev('NAV_GROUPS').find(g => g.id === 'biz');
ok('① 菜单结构自动多出该页（一级组内二级项 +1）', biz.pages.length === bizBefore + 1, `${bizBefore} → ${biz.pages.length}`);
ok('② 该页自动落进声明的组且排在 order 最末', biz.pages[biz.pages.length - 1][0] === 'zzz_demo', JSON.stringify(biz.pages.map(p => p[0])));
ok('③ 页面元信息 PAGE_META 自动生成', JSON.stringify(ev("PAGE_META['zzz_demo']")) === JSON.stringify(['演示页', '自动生成验证']), JSON.stringify(ev("PAGE_META['zzz_demo']")));
ok('④ 视图分发 RENDER_MAP 自动登记', ev("RENDER_MAP['zzz_demo']") === 'renderDash', String(ev("RENDER_MAP['zzz_demo']")));
ok('⑤ 权限模块 PAGE_MOD 自动同步', ev("PAGE_MOD['zzz_demo']") === '', JSON.stringify(ev("PAGE_MOD['zzz_demo']")));
ok('⑥ 页→组映射 groupOfPage 自动可解析', ev("groupOfPage('zzz_demo')") === 'biz');
ok('⑦ 模块开关守卫自动生效（跟随 products）', (() => { setF('["products"]'); const a = on('zzz_demo'); setF('["sale"]'); const b = on('zzz_demo'); setF('null'); return a && !b; })());

// DOM 实证：侧栏真的渲染出来了
ev("openGroupOf('zzz_demo');renderNav()");
ok('⑧ 侧栏 DOM 真实渲染出该二级项', sideHTML().includes('演示页'), '');
ev("setTitle('zzz_demo')");
ok('⑨ 页头标题自动联动（元信息实证）', D.querySelector('#pageTitle').textContent === '演示页', D.querySelector('#pageTitle').textContent);

// 幂等 / 防御
ok('⑩ 重复注册同名页被拒绝（不覆盖既有页）', ev("registerPage('zzz_demo',{group:'sys'})") === false);
ok('⑪ 注册到不存在的组 → 不进任何菜单（防御）', (() => {
  ev("registerPage('zzz_orphan',{group:'no_such_group',title:'孤儿页',sub:'x',icon:'x',render:'renderDash',order:1})");
  const inMenu = ev('NAV_GROUPS').flatMap(g => g.pages.map(p => p[0])).includes('zzz_orphan');
  delete PAGES['zzz_orphan']; ev('syncDerived()');
  return !inMenu;
})());

// 库存子导航同源
ok('⑫ 注册 inv:true 页 → 库存子导航自动纳入', (() => {
  ev("registerPage('zzz_inv',{group:'biz',title:'临时库存页',sub:'x',icon:'x',render:'renderDash',order:98,inv:true})");
  const has = ev('INV_PAGE_IDS').includes('zzz_inv');
  delete PAGES['zzz_inv']; ev('syncDerived()');
  return has;
})());

ok('⑬ 清理后派生表精确还原（无残留）', (() => {
  delete PAGES['zzz_demo']; ev('syncDerived()');
  const ids = Object.keys(ev('PAGES'));
  return ids.length === 34
    && keysEq(Object.keys(ev('RENDER_MAP')), ids)
    && keysEq(Object.keys(ev('PAGE_META')), ids)
    && !ev('NAV_GROUPS').flatMap(g => g.pages.map(p => p[0])).includes('zzz_demo');
})());

/* ================= 无脚本异常 ================= */
ok('页面加载与交互全程无 JS 异常', jserrs.length === 0, jserrs.slice(0, 3).join(' | '));

/* ================= 输出 ================= */
const pass = R.filter(x => x.pass).length;
for (const x of R) console.log(`${x.pass ? 'PASS' : 'FAIL'}  ${x.name}${x.extra ? '  — ' + x.extra : ''}`);
console.log(`\n${pass}/${R.length} passed`);
process.exit(pass === R.length ? 0 : 1);
