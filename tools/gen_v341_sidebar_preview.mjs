// v3.41 侧栏一二级菜单「真实渲染预览」生成器（固定 5 个一级菜单 + 置顶快速开单）
//   用 vm 真跑页面里的 renderNav()（真代码），抓出 #sideNav 的实际 HTML，
//   再套上 index.html 里真实的 <style>，产出可直接双击打开的效果预览页。
//   用途：在没有浏览器截图通道的机器上，客观核对菜单渲染结果。
// 用法：node tools/gen_v341_sidebar_preview.mjs [web/index.html]
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';

const HTML = process.argv[2] || 'web/index.html';
const html = fs.readFileSync(HTML, 'utf-8');
const OUT = 'store-shots/v341/sidebar-preview.html';

/* ---------- 提取真实样式 ---------- */
const styles = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1]).join('\n');

/* ---------- 提取菜单引擎并真跑 ---------- */
const seg = (a, b) => {
  const i = html.indexOf(a);
  const j = b ? html.indexOf(b, i + 1) : html.length;
  return html.slice(i, j);
};
const ICONS_BLK = html.slice(html.indexOf('const ICONS = {'), html.indexOf('};', html.indexOf('const ICONS = {')) + 2);
const DOMAINS_BLK = html.slice(html.indexOf('const DOMAINS={'), html.indexOf('const GROUPS=DOMAINS;') + 'const GROUPS=DOMAINS;'.length);
const PAGES_BLK = seg('const PAGES={', '/* —— 由 PAGES 自动聚合');
const ENGINE = seg('let NAV_GROUPS=[]', 'function toggleSidebar(){');

const els = {};
const mkEl = () => ({ innerHTML: '', textContent: '', style: {}, classList: { add() {}, remove() {}, toggle() {} } });
const ctx = {
  console, JSON, Math, Date, Object, Array, String, Number, Boolean, Set, Map, RegExp, Error, isNaN,
  esc: s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
  can: () => true, toast: () => {}, toastErr: () => {},
  get: async () => ({ rows: [] }), put: async () => ({}), post: async () => ({}),
  localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  document: { getElementById: () => null, querySelector: () => null },
  state: { features: null, perms: {}, openGroups: {}, act: 'stocktake', page: 'inventory', todoBadge: 3, lowCount: 4, svcOpenCount: 2, expireAlertCount: 6 },
  $: sel => (els[sel] || (els[sel] = mkEl())),
};
ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(ICONS_BLK + '\n' + DOMAINS_BLK + '\n' + PAGES_BLK + '\n' + ENGINE + `
;globalThis.__go=()=>{renderNav();return elsDump()};
function elsDump(){return null}`.replace('elsDump()', 'null'), ctx);
ctx.__go();
const sideHTML = els['#sideNav'].innerHTML;

/* ---------- 统计 ---------- */
const nSub = (sideHTML.match(/nav-item nav-sub/g) || []).length;
const nGrp = (sideHTML.match(/class="nav-group open"/g) || []).length;
const nPin = (sideHTML.match(/class="nav-quick-i/g) || []).length;

const doc = `<!doctype html>
<html lang="zh-CN" data-theme="dark"><head>
<meta charset="utf-8"><title>小莓ERP v3.41 · 侧栏一二级菜单（真实渲染预览）</title>
<style>
${styles}
body{margin:0;background:var(--bg);color:var(--txt);font-family:var(--font,PingFang SC,-apple-system,sans-serif)}
.pv-wrap{display:flex;gap:0;min-height:100vh}
.pv-side{width:224px;flex-shrink:0;border-right:1px solid var(--line);background:var(--bg);display:flex;flex-direction:column}
.pv-side .side-nav{flex:1;padding:12px 10px;overflow-y:auto}
.pv-main{flex:1;padding:34px 44px;min-width:0}
.pv-h1{font-size:26px;font-weight:700;margin:0 0 8px}
.pv-sub{color:var(--txt2);font-size:14.5px;line-height:1.9;margin:0 0 22px}
.pv-card{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:18px 22px;margin-bottom:14px}
.pv-card h3{margin:0 0 10px;font-size:16px}
.pv-k{display:inline-flex;align-items:center;gap:8px;background:var(--panel2);border:1px solid var(--line);border-radius:10px;padding:6px 12px;font-size:13.5px;color:var(--txt2);margin:0 8px 8px 0}
.pv-k b{color:var(--red-hi);font-family:var(--mono,monospace)}
.pv-note{color:var(--txt3);font-size:13px;line-height:1.95}
.pv-note code{font-family:var(--mono,monospace);color:var(--red-hi)}
</style></head>
<body>
<div class="pv-wrap">
  <aside class="pv-side">
    <div class="side-brand">
      <div style="display:flex;align-items:center;gap:10px">
        <div class="avatar">小</div>
        <div class="user-meta"><div class="user-name">小莓ERP系统</div><div class="user-biz">宏远机械配件</div></div>
      </div>
    </div>
    <nav class="side-nav" id="sideNav">${sideHTML}</nav>
  </aside>
  <main class="pv-main">
    <h1 class="pv-h1">侧栏一二级菜单 · 真实渲染预览（v3.41 · 固定 5 个一级菜单）</h1>
    <p class="pv-sub">本页的左侧菜单是 <code>renderNav()</code> 的<b>真实输出</b>——由页面里的菜单引擎在 Node vm 中执行后抓取，套用 <code>index.html</code> 的真实样式表渲染，非示意图。</p>
    <div class="pv-card">
      <h3>本次渲染实测</h3>
      <span class="pv-k">一级菜单（固定 5 个，全展开） <b>${nGrp}</b></span>
      <span class="pv-k">二级菜单项 <b>${nSub}</b></span>
      <span class="pv-k">置顶快捷入口 <b>${nPin}</b></span>
      <span class="pv-k">顶部横向标签条 <b>已下线</b></span>
      <span class="pv-k">当前页 <b>库存盘点</b>（二级项高亮）</span>
    </div>
    <div class="pv-card">
      <h3>层级表达方式</h3>
      <p class="pv-note">
        · 一级 = <b>固定 5 个</b>：📦 进销存管理 / 🧾 财务管理 / 👥 人员管理 / 📊 报表管理 / ⚙️ 系统管理<br>
        · 二级 = 域内页面，带左侧导轨 + 缩进 + 悬停显示页面说明<br>
        · 置顶 = <code>PAGES</code> 中声明 <code>pin</code> 的页面（⚡ 快速开单），恒在侧栏最顶部，受模块开关约束<br>
        · 当前页所在域自动展开并用主色竖标高亮（示例：库存盘点）<br>
        · 每页归属由 <code>domainOfPage()</code> 自动归集（四层）：显式 <code>domain</code> → <code>FEATURE_DOMAIN</code> → <code>MOD_DOMAIN</code> → 标题关键词 → <b>系统管理兜底</b>（不再有独立的「其它功能」域）
      </p>
    </div>
    <div class="pv-card">
      <h3>固定 5 个一级菜单 + 自动归集</h3>
      <p class="pv-note">
        一级菜单固定为 进销存管理 / 财务管理 / 人员管理 / 报表管理 / 系统管理 五个（<code>DOMAINS</code>，含 <code>order</code> 自动排序、空域自动隐藏）；
        页面只声明自己的归属，其余全部自动派生。新增页面即使什么都不声明，也会由关键词启发式落进这 5 个之一。
      </p>
    </div>
    <div class="pv-card">
      <h3>为什么去掉横向标签条</h3>
      <p class="pv-note">
        原 <code>#moduleSubNav</code> 会在页头再列一遍同组页面，与侧栏二级菜单重复占用垂直空间；
        v3.40 起删除该条（元素 / 样式 / <code>drawModuleNav()</code> 调用全部移除），层级只在侧栏表达一次。
      </p>
    </div>
  </main>
</div>
</body></html>`;

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, doc, 'utf-8');
console.log(`已生成 ${OUT}`);
console.log(`  一级菜单(展开)=${nGrp}  二级项=${nSub}  置顶项=${nPin}  sideHTML=${sideHTML.length}B`);
