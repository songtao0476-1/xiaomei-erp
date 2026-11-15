// v3.103 全局命令面板：商品结果升为一等公民 + 发布门禁真编译
// 运行： node test/node/v3103_cmd_palette.test.mjs
//
// 缺口（v3.87 遗留）：商品结果是异步 appendChild 到 list 的 DOM 旁路，
// 只 push 进 items 却从不进 build()/render()。于是：
//   ① 按 ↑↓ 触发 render() 重建 innerHTML ⇒ 商品行全部消失、items 被重置 ⇒ 键盘永远选不中
//   ② 点任何商品都只 renderSearch(q) 换一页泛化结果，从来打不开「这个商品」
//   ③ 竞态只看 seq 不看输入框，过期响应会 append 到新关键词的结果里
// 本用例把整段 IIFE 放进 vm + DOM stub 里**真执行**，不是数字符串。
// 另附发布门禁：v3.102 之前主分支 Java 编不过而全量验收 80 文件全绿，
// 且 acceptance.sh 第 2~6 段只打印不判定 ⇒ 一并钉死（SKIP 不当绿灯）。
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

let pass = 0, fail = 0;
const t = (n, c, extra = '') => {
  if (c) { pass++; console.log(`  ✅ ${n}`); }
  else { fail++; console.log(`  ❌ ${n} ${String(extra).slice(0, 300)}`); }
};
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const HTML = read('../../web/index.html');
const m = HTML.match(/<script id="v387-cmd">([\s\S]*?)<\/script>/);
const SRC = m ? m[1] : '';
const GUARD = read('../../tools/android_build_guard.sh');
// 发布验收脚本属外部可选资源，路径由环境变量 XIAOMEI_ACCEPTANCE_SH 指定；
// 未提供时跳过依赖它的断言，避免把环境差异当成红灯。
const ACC = process.env.XIAOMEI_ACCEPTANCE_SH || '';
const ACC_SRC = ACC && existsSync(ACC) ? readFileSync(ACC, 'utf8') : '';
const accT = (n, c) => (ACC_SRC ? t(n, c) : console.log(`  ⏭  ${n}（未设置 XIAOMEI_ACCEPTANCE_SH，跳过）`));
const tick = () => new Promise((r) => setImmediate(r));

t('抽出 v387-cmd 脚本块（不是拿整份 HTML 糊弄）', SRC.length > 8000 && SRC.includes('function build('));

/* ---------------- DOM / 全局 stub：让整段 IIFE 真跑起来 ---------------- */
function makeEl(tag) {
  const L = {};
  return {
    tagName: tag, className: '', id: '', title: '', innerHTML: '', textContent: '', value: '',
    style: {}, type: '', children: [], _L: L,
    classList: { _s: new Set(), add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); }, contains(c) { return this._s.has(c); } },
    appendChild(c) { this.children.push(c); return c; },
    insertBefore(c) { this.children.unshift(c); return c; },
    addEventListener(ev, fn) { (L[ev] = L[ev] || []).push(fn); },
    fire(ev, e) { (L[ev] || []).forEach((fn) => fn(e)); },
    remove() {}, focus() {}, blur() {}, scrollIntoView() {},
    getAttribute() { return null; }, setAttribute() {}, querySelector() { return null; }, closest() { return null; },
  };
}

function makeHarness(src) {
  const calls = { showPage: [], material: [], search: [], get: [], toastErr: [] };
  const pendings = [];
  const inputEl = makeEl('input'), listEl = makeEl('div'), maskEl = makeEl('div');
  let timers = [], tid = 0;
  const docL = {};
  const document = {
    readyState: 'complete',
    head: makeEl('head'), body: makeEl('body'),
    createElement: (tag) => (tag === 'div' ? maskEl : makeEl(tag)),  // init 里的 mask 必须是我们装了 querySelector 的那个
    querySelector: () => null,               // 不建 trigger 按钮，聚焦面板本体
    addEventListener(ev, fn) { (docL[ev] = docL[ev] || []).push(fn); },
  };
  maskEl.querySelector = (sel) => sel === '#cmdInputV387' ? inputEl : (sel === '#cmdListV387' ? listEl : null);
  const PAGES = {
    dash: { title: '工作台', sub: '总览', icon: '🏠', pin: 1 },
    products: { title: '商品档案', sub: '货品', icon: '📦' },
    order: { title: '销售开单', sub: '开单', icon: '🧾' },
  };
  const ls = { _d: {}, getItem(k) { return this._d[k] || null; }, setItem(k, v) { this._d[k] = v; } };
  const escFn = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const sb = {
    console, document, localStorage: ls, encodeURIComponent,
    PAGES, NAV_GROUPS: [], PINNED_PAGES: ['dash'], PAGE_MOD: {},
    pageEnabled: () => true, can: () => true,
    esc: escFn,
    num: (v) => String(Number(v || 0)),
    money: (v) => '¥' + Number(v || 0).toFixed(2),
    catName: (id) => (Number(id) === 7 ? '轴承' : '—'),
    showPage: (id) => { calls.showPage.push(id); },
    openMaterialCard: (id) => { calls.material.push(id); return Promise.resolve(); },
    renderSearch: (q) => { calls.search.push(q); return Promise.resolve(); },
    toast: () => {}, toastErr: (e) => { calls.toastErr.push(String(e)); },
    get: (url) => { calls.get.push(url); return new Promise((res, rej) => pendings.push({ res, rej, url })); },
    setTimeout: (fn) => { timers.push({ id: ++tid, fn }); return tid; },
    clearTimeout: (id) => { timers = timers.filter((x) => x.id !== id); },
  };
  sb.window = sb;
  vm.createContext(sb);
  vm.runInContext(src, sb);

  const h = {
    sb, calls, pendings, inputEl, listEl, maskEl, ls,
    get html() { return listEl.innerHTML; },
    type(q) { inputEl.value = q; inputEl.fire('input'); },
    key(k) { inputEl.fire('keydown', { key: k, preventDefault() {}, ctrlKey: false, metaKey: false }); },
    ctrlK() { (docL.keydown || []).forEach((fn) => fn({ key: 'k', ctrlKey: true, metaKey: false, preventDefault() {} })); },
    clickI(i) {
      listEl.fire('click', { target: { closest: () => ({ getAttribute: (a) => (a === 'data-i' ? String(i) : null) }) } });
    },
    flush() { const due = timers; timers = []; due.forEach((x) => x.fn()); },
  };
  return h;
}

const P1 = { id: 11, name: '深沟球轴承 6205', material_code: 'A-6205', spec: '25×52×15', total_qty: 37, sale_price: 18.5, category_id: 7 };
const P2 = { id: 12, name: '圆锥滚子轴承 30205', sku: 'B-30205', model: '25×52×16', total_qty: 4, sale_price: 32, category_id: 7 };
const itemsIn = (html) => (html.match(/class="cmd-item[^"]*" data-i="\d+"/g) || []).length;

console.log('\n--- 1) 初始化与最近访问（真执行 IIFE） ---');
const h = makeHarness(SRC);
t('init 只装 DOM，未打开时列表为空（render 由 open 触发）', h.html === '');
h.ctrlK();
t('Ctrl+K 打开后渲染常用/全部功能分组', /常用功能/.test(h.html) && /全部功能/.test(h.html), h.html.slice(0, 160));
t('showPage 被包装且真的记录最近访问', (() => { h.sb.showPage('order'); return h.calls.showPage.includes('order') && /order/.test(h.ls.getItem('erpCmdRecent') || ''); })());
t('初始不发起商品请求', h.calls.get.length === 0);

console.log('\n--- 2) 商品结果进渲染模型（旧实现是 appendChild 旁路） ---');
h.type('轴');
t('单字不请求、只提示再输入', h.calls.get.length === 0 && /再输入 1 个字/.test(h.html));
h.type('轴承');
t('双字立即进入 loading 态', /搜索中/.test(h.html) && itemsIn(h.html) === 0);
h.flush();
t('debounce 后只发一次带 pageSize=5 的商品查询', h.calls.get.length === 1 && /q=/.test(h.calls.get[0]) && /pageSize=5/.test(h.calls.get[0]), h.calls.get[0]);
h.pendings[0].res({ rows: [P1, P2] });
await tick();
t('响应后 2 个商品行 + 1 个「全部结果」项（共 3 个可选）', itemsIn(h.html) === 3, `items=${itemsIn(h.html)}`);
t('组标题带商品命中数', /商品 · 2 项/.test(h.html));
t('商品专属字段：编码 / 规格 / 库存 / 售价 / 分类', /🔖 A-6205/.test(h.html) && /25×52×15/.test(h.html) && /库存 37/.test(h.html) && /¥18\.50/.test(h.html) && /轴承/.test(h.html));
t('每项都有「查看」动作键', (h.html.match(/>查看</g) || []).length === 2);
t('保留泛化搜索为明确一项', /查看「轴承」的全部搜索结果/.test(h.html));

console.log('\n--- 3) 键盘 / 点击真的可达（核心回归） ---');
h.key('Enter');
t('Enter 直达第一个商品的物料卡（不是泛化搜索）', h.calls.material.at(-1) === 11 && h.calls.search.length === 0, JSON.stringify(h.calls));
h.key('ArrowDown');
t('↑↓ 重绘后商品行不消失（旧实现在此全丢）', itemsIn(h.html) === 3, `items=${itemsIn(h.html)}`);
h.key('Enter');
t('↓ 后 Enter 命中第二个商品', h.calls.material.at(-1) === 12, JSON.stringify(h.calls.material));
h.key('ArrowDown'); h.key('Enter');
t('再 ↓ 后 Enter 才是泛化搜索结果页', h.calls.search.at(-1) === '轴承', JSON.stringify(h.calls.search));
h.clickI(0);
t('点击 data-i=0 也直达该商品（无 data-pi 旁路）', h.calls.material.at(-1) === 11);

console.log('\n--- 4) 竞态 / 错误 / 空结果 / 转义 ---');
h.type('轴承A'); h.flush();
h.type('轴承B'); h.flush();
const nBefore = h.pendings.length;
h.pendings[nBefore - 2].res({ rows: [{ id: 99, name: '旧关键词结果' }] });
await tick();
t('过期响应被丢弃，不混入新关键词', !/旧关键词结果/.test(h.html), h.html.slice(-200));
h.pendings[nBefore - 1].res({ rows: [{ id: 88, name: '新关键词结果' }] });
await tick();
t('最新响应正常回填', /新关键词结果/.test(h.html));
h.type('故障'); h.flush();
h.pendings.at(-1).rej(new Error('network'));
await tick();
t('请求失败给出「暂不可用」而不是留着 loading', /商品搜索暂不可用/.test(h.html));
h.type('无货'); h.flush();
h.pendings.at(-1).res({ rows: [] });
await tick();
t('空结果有明确空态', /没有匹配的商品/.test(h.html));
h.type('注入'); h.flush();
h.pendings.at(-1).res({ rows: [{ id: 1, name: '<img onerror=alert(1)>' }] });
await tick();
t('商品名走 esc，不注入原始标签', !/<img/.test(h.html) && /&lt;img/.test(h.html));
h.ctrlK(); h.ctrlK();   // 已开 → 关 → 重开
t('重开面板清掉上一轮商品，不闪旧结果', !/注入|&lt;img/.test(h.html) && /全部功能/.test(h.html));

console.log('\n--- 5) 源码契约（防「改回旁路」） ---');
t('不再 appendChild(box) / data-pi 属性 / hint.remove()', !/appendChild\(box\)/.test(SRC) && !/data-pi="/.test(SRC) && !/hint\.remove\(\)/.test(SRC));
t('不再在异步回调里 push product 到 items', !/items\.push\(\{ type: 'product'/.test(SRC));
t('商品项由 build() 的 productItem 产出', /prodRows\.forEach\(function \(p\) \{ out\.push\(productItem\(p\)\); \}\);/.test(SRC));
t('exec 里 product 走 openMaterialCard(it.id)', /if \(it\.type === 'product'\)[\s\S]{0,320}openMaterialCard\(it\.id\)/.test(SRC));
t('searchAll 保留 renderSearch 且独立于 product', /it\.type === 'searchAll'[\s\S]{0,320}renderSearch\(q\)/.test(SRC));
t('onInput 用 seq + clearTimeout 作废在飞响应', /seq\+\+; clearTimeout\(timer\)/.test(SRC));

/* ---------------- 变异自测：证明上面不是恒真断言 ---------------- */
console.log('\n--- 6) 变异自测（删掉关键实现，行为必须变坏） ---');
function mutate(label, from, to) {
  const mut = SRC.replace(from, to);
  t(`变异可命中：${label}`, mut !== SRC);
  return mut;
}
async function feed(src, rows) {
  const x = makeHarness(src);
  x.type('轴承'); x.flush();
  x.pendings[0].res({ rows }); await tick();
  return x;
}
{
  const src = mutate('商品项不进 build', 'prodRows.forEach(function (p) { out.push(productItem(p)); });', '/* removed */');
  const x = await feed(src, [P1, P2]);
  t('变异后商品行消失（证明第 2 段断言真在看 DOM）', itemsIn(x.html) < 3, `items=${itemsIn(x.html)}`);
}
{
  const src = mutate('异步响应不 render', "prodState = 'done';\n      render();", "prodState = 'done';");
  const x = await feed(src, [P1, P2]);
  t('变异后响应不刷新 DOM（证明回填断言有效）', !/深沟球轴承/.test(x.html));
}
{
  const src = mutate('直达被改回泛化搜索', 'openMaterialCard(it.id)', 'renderSearch(q)');
  const x = await feed(src, [P1]);
  x.key('Enter');
  t('变异后 Enter 不再打开物料卡（证明直达断言有效）', x.calls.material.length === 0 && x.calls.search.length === 1);
}
{
  // 只删 then 分支里的那道竞态守卫（catch 里的保留）
  const guard = 'if (my !== seq || input.value.trim() !== q) return;';
  const i = SRC.indexOf(guard);
  const src = SRC.slice(0, i) + '/* race removed */' + SRC.slice(i + guard.length);
  const x = makeHarness(src);
  x.type('轴承A'); x.flush();
  x.type('轴承B'); x.flush();
  const n = x.pendings.length;
  x.pendings[n - 2].res({ rows: [{ id: 99, name: '旧关键词结果' }] }); await tick();
  t('变异后过期响应混入结果（证明竞态断言有效）', /旧关键词结果/.test(x.html));
}

/* ---------------- 发布门禁：Java 真编译 + 各段真判定 ---------------- */
console.log('\n--- 7) 发布门禁（真执行 guard 的失败路径） ---');
const guardPath = fileURLToPath(new URL('../../tools/android_build_guard.sh', import.meta.url));
const runGuard = (env) => spawnSync('bash', [guardPath], {
  encoding: 'utf8', env: { ...process.env, ...env }, timeout: 30000,
});
const badJdk = runGuard({ JAVA_HOME: '/nonexistent-jdk', ANDROID_HOME: '/nonexistent-sdk' });
t('缺 JDK/SDK 直接非 0 退出（SKIP 不当绿灯）', badJdk.status === 1, `status=${badJdk.status} out=${badJdk.stdout}`);
// ⚠ 断言文案里不要写 ❌ 字面量：acceptance.sh 第 1 段按输出里的 ❌ 计失败数，会通过也变假红
t('失败信息是明确的门禁文案，不是 bash 报错', /❌/.test(badJdk.stdout) && /发布门禁不放行/.test(badJdk.stdout) && !/unbound variable/.test(badJdk.stderr + badJdk.stdout));
const badSdk = runGuard({ JAVA_HOME: '', ANDROID_HOME: '/nonexistent-sdk' });
t('只缺 SDK 同样不放行', badSdk.status === 1 && /ANDROID_HOME/.test(badSdk.stdout));
t('门禁脚本真调 compileDebugJavaWithJavac', /compileDebugJavaWithJavac/.test(GUARD));
t('门禁脚本对 sdk.dir 漂移做自愈', /sdk\.dir/.test(GUARD) && /自动改为/.test(GUARD));
t('门禁脚本变量一律 ${} 包裹（中文括号不再吞变量名）', !/\$JAVA_HOME（/.test(GUARD) && !/\$ANDROID_HOME（/.test(GUARD));
accT('acceptance.sh 存在且增第 8 段调用门禁', ACC_SRC.length > 0 && /\[8\/8\]/.test(ACC_SRC) && /android_build_guard\.sh/.test(ACC_SRC));
accT('acceptance.sh 第 2~6 段纳入 run_stage 判定', (ACC_SRC.match(/run_stage /g) || []).length >= 6 && /stage_fail/.test(ACC_SRC));
accT('acceptance.sh 结论把 stage_fail 计入退出码', /\[ "\$fail_files" = "0" \] && \[ "\$stage_fail" = "0" \] \|\| exit 1/.test(ACC_SRC));
accT('acceptance.sh 第 1 段只认行首失败标记（防断言文案假红）', /\^\[\[:space:\]\]\*❌/.test(ACC_SRC));
// 完整编译路径（约 13s）由 acceptance.sh 第 8 段每次发版真跑，此处不重复执行。

console.log(`\n通过 ${pass} / 失败 ${fail}`);
if (fail) process.exitCode = 1;
