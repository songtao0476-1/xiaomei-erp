// v3.56 前端接线自测：演示账号「一键进入」+ 行业模板自由切换（登录页下拉 / 应用内演示模式条）
// 运行： node test/node/v356_demo_frontend.mjs
// 手法：从 web/index.html 抽取真实函数源码，注入伪 DOM/伪 fetch 环境执行，断言真实接线行为。
import { readFileSync } from 'node:fs';

const HTML = readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8');
let pass = 0, fail = 0;
const t = (n, c, extra = '') => { if (c) { pass++; console.log(`  ✅ ${n}`); } else { fail++; console.log(`  ❌ ${n} ${extra}`); } };

function grab(name) {
  const lines = HTML.split('\n');
  const re = new RegExp(`^(?:async )?function\\s+${name}\\s*\\(`);
  const i = lines.findIndex((l) => re.test(l));
  if (i < 0) throw new Error('未找到函数 ' + name);
  const out = [lines[i]];
  for (let j = i + 1; j < lines.length; j++) { out.push(lines[j]); if (/^\}/.test(lines[j])) break; }
  return out.join('\n');
}

/* ---------------- 伪 DOM ---------------- */
const captured = {}; const els = {};
function makeEl(sel) {
  return {
    _sel: sel, hidden: true, value: '', textContent: '', disabled: false,
    style: {}, dataset: {}, options: [],
    set innerHTML(v) { captured[sel] = v; }, get innerHTML() { return captured[sel] || ''; },
    classList: { add() {}, remove() {}, toggle() {} },
    querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, focus() {}, click() {},
  };
}
const $ = (s) => (els[s] = els[s] || makeEl(s));
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------------- 环境 ---------------- */
const INDUSTRY_FALLBACK = ['工程机械', '汽配维修', '批发零售', '餐饮', '超市便利', '服装鞋帽', '电商', '其他'];
const INDUSTRIES = ['工程机械', '汽配维修', '批发零售', '餐饮', '超市便利', '服装鞋帽', '电商', '家居建材', '医药', '其他'];
const state = { demo: { enabled: false, industries: [], industry: '' }, user: null, token: '', wsName: '' };
const calls = []; let reloaded = 0; let alerts = []; let enteredApp = null; let meCalled = 0;
const store = { ls: {}, ss: {} };
const localStorage = { getItem: (k) => (k in store.ls ? store.ls[k] : null), setItem: (k, v) => { store.ls[k] = String(v); }, removeItem: (k) => { delete store.ls[k]; } };
const sessionStorage = { getItem: (k) => (k in store.ss ? store.ss[k] : null), setItem: (k, v) => { store.ss[k] = String(v); }, removeItem: (k) => { delete store.ss[k]; } };
const alert = (m) => { alerts.push(String(m)); };
const location = { reload: () => { reloaded++; } };
const enterApp = (d) => { enteredApp = d; };
const get = async (p) => {
  calls.push(['GET', p]);
  if (p === '/api/demo') return { ok: true, enabled: true, username: 'mbbm', industries: INDUSTRIES, default_industry: '工程机械', workspace_prefix: '演示账套' };
  if (p === '/api/me') { meCalled++; return { user: { username: 'mbbm', name: '演示账号' }, active_workspace_id: 7, role: 'owner', workspace: { id: 7, name: '演示账套 · 工程机械', industry: '工程机械' }, need_setup: false }; }
  return {};
};
const post = async (p, b) => {
  calls.push(['POST', p, b]);
  if (p === '/api/demo/enter') return { ok: true, username: 'mbbm', password: '1234', industry: (b && b.industry) || '工程机械', seeded: true, counts: { products: 8, sales: 3, vouchers: 5 } };
  if (p === '/api/auth/login') return { ok: true, token: 'tk_demo' };
  if (p === '/api/demo/industry') return { ok: true, industry: (b && b.industry), workspace_id: 7, seeded: true, counts: { products: 8, categories: 5, sales: 3, vouchers: 5 }, need_switch: false };
  if (p === '/api/workspaces/switch') return { ok: true };
  return { ok: true };
};

/* ---------------- 装配函数（全部函数置于同一作用域，保持互相调用可见） ---------------- */
const NAMES = ['demoIndustries', 'fillIndustrySelect', 'initDemoEntry', 'enterDemo', 'renderDemoBar', 'switchDemoIndustryUI', 'boot'];
const SRC = NAMES.map((n) => grab(n)).join('\n');
const fns = new Function(
  '$', 'get', 'post', 'esc', 'state', 'INDUSTRY_FALLBACK', 'enterApp', 'localStorage', 'sessionStorage', 'alert', 'location',
  SRC + '\n;return { ' + NAMES.join(', ') + ' };'
)($, get, post, esc, state, INDUSTRY_FALLBACK, enterApp, localStorage, sessionStorage, alert, location);

(async () => {
  console.log('===== v3.56 演示账号前端接线自测 =====');

  console.log('1. 页面结构（登录页演示卡 + 应用内演示模式条）');
  t('登录页含演示卡容器 #demoCard', HTML.includes('id="demoCard"'));
  t('登录页含行业下拉 #demoIndustry', HTML.includes('id="demoIndustry"'));
  t('登录页含一键进入按钮并绑定 enterDemo()', HTML.includes('onclick="enterDemo()"'));
  t('应用内含演示模式条 #demoBar 与行业下拉 #demoBarSel', HTML.includes('id="demoBar"') && HTML.includes('id="demoBarSel"'));
  t('演示条切换按钮绑定 switchDemoIndustryUI()', HTML.includes('onclick="switchDemoIndustryUI()"'));
  t('演示条位于 topbar 之后（content 之前）', HTML.indexOf('id="demoBar"') > HTML.indexOf('class="topbar"') && HTML.indexOf('id="demoBar"') < HTML.indexOf('id="content"'));
  t('演示入口文案保留手工登录 mbbm/1234', HTML.includes('>mbbm</b>') && HTML.includes('>1234</b>'));

  console.log('2. initDemoEntry：探测 /api/demo 并填充行业下拉');
  await fns.initDemoEntry();
  const card = $('#demoCard'), sel = $('#demoIndustry'), barSel = $('#demoBarSel');
  t('/api/demo 已请求', calls.some((c) => c[0] === 'GET' && c[1] === '/api/demo'));
  t('演示卡从隐藏变为可见', card.hidden === false);
  t(`登录页下拉填充 ${INDUSTRIES.length} 个行业模板`, (sel.innerHTML.match(/<option/g) || []).length === INDUSTRIES.length);
  t('默认行业「工程机械」预选中', sel.innerHTML.includes('value="工程机械" selected'));
  t('演示条下拉也已填充（登录后复用）', (barSel.innerHTML.match(/<option/g) || []).length === INDUSTRIES.length);
  t('state.demo 记录 enabled/行业清单', state.demo.enabled === true && state.demo.industries.length === INDUSTRIES.length);

  console.log('3. enterDemo：一键进入（enter → login → me → enterApp）');
  sel.value = '餐饮';
  await fns.enterDemo();
  const seq = calls.filter((c) => c[0] === 'POST' && ['/api/demo/enter', '/api/auth/login'].includes(c[1])).map((c) => c[1]);
  t('先调 /api/demo/enter 再调 /api/auth/login', seq.join('>') === '/api/demo/enter>/api/auth/login');
  t('enter 请求携带所选行业「餐饮」', calls.some((c) => c[1] === '/api/demo/enter' && c[2] && c[2].industry === '餐饮'));
  t('token 已写入 localStorage.erp_token', store.ls.erp_token === 'tk_demo');
  t('已拉取 /api/me 并进入应用（带 token）', meCalled > 0 && !!enteredApp && enteredApp.token === 'tk_demo');
  t('进入前写入行业提示（demo_flash）', String(store.ss.demo_flash || '').includes('餐饮'));
  t('进入过程无异常弹窗（成功路径不触发 alert）', alerts.length === 0);

  console.log('4. renderDemoBar：仅演示账号可见，展示当前行业');
  state.user = { username: 'mbbm' }; state.wsName = '演示账套 · 餐饮';
  sessionStorage.setItem('demo_flash', '已切换为「餐饮」');
  fns.renderDemoBar();
  const bar = $('#demoBar'), cur = $('#demoBarCur'), msg = $('#demoBarMsg');
  t('演示账号 → 演示条显示（flex）', bar.style.display === 'flex');
  t('当前行业取自账套名并去掉「演示账套 · 」前缀', cur.textContent === '餐饮');
  t('切换提示写入浮条并消费（sessionStorage 已清）', msg.textContent === '已切换为「餐饮」' && sessionStorage.getItem('demo_flash') === null);
  state.user = { username: 'zhangsan' }; state.wsName = '松涛商贸';
  fns.renderDemoBar();
  t('普通账号 → 演示条隐藏', bar.style.display === 'none');

  console.log('5. switchDemoIndustryUI：切换行业并重建演示数据');
  const before = calls.length;
  $('#demoBarSel').value = '超市便利';
  await fns.switchDemoIndustryUI();
  const postInd = calls.slice(before).find((c) => c[1] === '/api/demo/industry');
  t('调用 /api/demo/industry 且携带目标行业', !!postInd && postInd[2].industry === '超市便利');
  t('切换成功写入新提示', String(store.ss.demo_flash || '').includes('超市便利'));
  t('切换后刷新页面加载新行业数据', reloaded === 1);
  t('未出现失败提示', $('#demoBarMsg').textContent.indexOf('切换失败') < 0);

  console.log('6. boot：登录页（无 token）也能探测演示入口');
  state.token = ''; calls.length = 0; els['#demoCard'].hidden = true;
  await fns.boot();
  t('无 token 时调用 /api/demo 填充演示卡', calls.some((c) => c[1] === '/api/demo') && els['#demoCard'].hidden === false);
  t('无 token 时不请求 /api/me', !calls.some((c) => c[1] === '/api/me'));

  console.log(`\n===== 结果：通过 ${pass} / 失败 ${fail} =====`);
  process.exit(fail ? 1 : 0);
})();
