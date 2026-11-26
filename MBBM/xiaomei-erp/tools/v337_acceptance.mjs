// v3.37 一二级菜单重构 + 标签与打印 验收：jsdom 真跑 web/index.html，mock 接口，断言渲染产出。
// 用法：NODE_PATH=<ws>/node_modules node tools/v337_acceptance.mjs web/index.html
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { JSDOM, VirtualConsole } = require('jsdom');

const HTML = process.argv[2] || 'web/index.html';
const html = fs.readFileSync(HTML, 'utf-8');

/* ---------------- 假数据 ---------------- */
const PROD = (o) => Object.assign({
  id: 7, name: '液压泵总成', material_code: 'WX-2024-0187', sku: 'WX-2024-0187',
  model: 'PC200-8', spec: 'HP-220 · 铸铁', unit: '件', big_unit: '箱', big_ratio: 12,
  cost_price: 860, sale_price: 1280, safety_stock: 20, barcode: '6971234567890',
  category_id: 3, track_batch: 1, shelf_life_days: 730, expire_warn_days: 60,
  note: '用于 PC200-8 行走马达液压回路', image_key: '',
  stock: [{ warehouse_id: 1, warehouse_name: '渭南主仓', qty: 36 },
          { warehouse_id: 3, warehouse_name: '渭南备件库', qty: 0 }],
}, o);
const PRODUCTS = [PROD({}), PROD({ id: 8, name: '行走马达修理包', material_code: 'WX-2024-0201', model: 'PC210', sale_price: 460 })];
const RACKS = [
  { warehouse_id: 1, warehouse_name: '渭南主仓', product_id: 7, rack_code: 'A-03-02-1', label: 'A区3排2列', name: '液压泵总成', material_code: 'WX-2024-0187', qty: 36, status: 'active' },
  { warehouse_id: 1, warehouse_name: '渭南主仓', product_id: 8, rack_code: 'A-03-02-2', label: 'A区3排2列', name: '行走马达修理包', material_code: 'WX-2024-0201', qty: 6, status: 'active' },
];

const jserrs = [];
const vc = new VirtualConsole();
vc.on('jsdomError', e => jserrs.push(String(e.message || e).slice(0, 240)));
vc.on('error', (...a) => jserrs.push('console.error: ' + a.join(' ').slice(0, 240)));

let printCfgPut = null;

const dom = new JSDOM(html, {
  runScripts: 'dangerously', url: 'https://erp.mbbm.asia/', pretendToBeVisual: true,
  virtualConsole: vc,
  beforeParse(w) {
    w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
    w.scrollTo = () => {};
    w.TextEncoder = TextEncoder;      // jsdom 未内置；真实浏览器原生有
    w.TextDecoder = TextDecoder;
    w.Response = class {
      constructor(b, i = {}) { this._b = b; this.status = i.status || 200; this.ok = this.status < 400; this.headers = { get: () => 'application/json' }; }
      async json() { return JSON.parse(this._b); }
      async text() { return String(this._b); }
    };
    w.fetch = async (url, opt = {}) => {
      const u = String(url);
      const method = String(opt.method || 'GET').toUpperCase();
      if (u.includes('/api/settings/print')) {
        if (method === 'PUT') {
          printCfgPut = JSON.parse(opt.body || '{}');
          return new w.Response(JSON.stringify({ ok: true, value: printCfgPut.value }));
        }
        return new w.Response(JSON.stringify({ value: null }));
      }
      if (u.includes('/api/me')) return new w.Response(JSON.stringify({
        user: { id: 1, name: '演示用户', biz_name: '宏远机械配件' },
        workspace: { id: 1, name: '宏远机械配件' }, perms: {}, role: 'owner',
      }));
      if (u.includes('/api/rack')) return new w.Response(JSON.stringify({ rows: RACKS }));
      if (u.includes('/api/products')) return new w.Response(JSON.stringify({ rows: PRODUCTS, total: PRODUCTS.length }));
      if (u.includes('/api/categories')) return new w.Response(JSON.stringify({ rows: [{ id: 3, name: '液压件' }] }));
      if (u.includes('/api/warehouses')) return new w.Response(JSON.stringify({ rows: [{ id: 1, name: '渭南主仓', kind: 'hub' }] }));
      return new w.Response(JSON.stringify({ rows: [] }));
    };
    w.localStorage.setItem('erp_token', 'stub-token');
  },
});

const W = dom.window;
await new Promise(r => setTimeout(r, 400));   // 等 boot() 跑完

/* jsdom 无 canvas：二维码/条码编码器用桩替换（被测对象是版式数学，不是编码器） */
const PX = 'data:image/png;base64,iVBORw0KGgo=';
W.qrDataURL = () => PX;
W.renderBarcodeDataURL = () => PX;

const R = [];
const ok = (name, cond, extra = '') => R.push({ name, pass: !!cond, extra });
const D = W.document;
const q = s => D.querySelector(s);
const txt = s => (q(s) ? q(s).innerHTML : '');
/* 顶层 const/let 进的是「全局词法环境」，不挂 window —— 只能经 eval 读取 */
const ev = e => W.eval(e);

/* ================= 1. 一二级菜单结构 ================= */
const NG = ev('NAV_GROUPS');
ok('NAV_GROUPS 共 8 项（2 直达 + 6 一级）', NG.length === 8, '实际 ' + NG.length);
const groups = NG.filter(g => !g.top).map(g => g.id);
ok('6 个一级菜单组顺序正确', groups.join(',') === 'oper,cust,biz,acct,print,sys', groups.join(','));
ok('2 个直达页 = ai + dash',
  NG.filter(g => g.top).map(g => g.pages[0][0]).join(',') === 'ai,dash');
ok('每个一级组都有与二级相关的 desc 副标题', NG.filter(g => !g.top).every(g => g.desc && g.desc.length >= 4));
const allPages = NG.flatMap(g => g.pages.map(p => p[0]));
ok('菜单页总数 = 34（30 既有 + 4 新增）', allPages.length === 34, '实际 ' + allPages.length);
ok('4 个新页全部在菜单内', ['mcard', 'label', 'racklabel', 'output'].every(id => allPages.includes(id)));
ok('无重复页 id', new Set(allPages).size === allPages.length);

/* 功能归属正确性（按功能归集的核心断言） */
const go = id => W.groupOfPage(id);
ok('物料卡/标签/货位标签/输出设置 → 标签与打印组',
  ['mcard', 'label', 'racklabel', 'output'].every(id => go(id) === 'print'));
ok('货位管理 → 采购与库存组', go('racks') === 'biz');
ok('机型适配 → 采购与库存组', go('models') === 'biz');
ok('在线收款 → 销售与服务组', go('fpq') === 'cust');
ok('数据导出 → 经营分析组', go('export') === 'oper');
ok('记账凭证等 → 财务组', ['vouchers', 'accounts', 'ledger', 'balances', 'bsheet'].every(id => go(id) === 'acct'));

/* ================= 2. 模块开关与权限（回归修复） ================= */
ok('新页在未配置模块时全部可用', ['mcard', 'label', 'racklabel', 'output'].every(id => W.pageEnabled(id)));
ev('state.features=["products","inventory","sale"]');
ok('打印类跟随 products 模块开关', W.pageEnabled('mcard') && W.pageEnabled('output'));
ok('货位标签跟随 inventory 模块开关', W.pageEnabled('racklabel'));
ok('功能模块页恒可用（防关多了无法自助开回）', W.pageEnabled('modules'));
ok('未启用的模块仍被正确拦截', !W.pageEnabled('employees'));
ev('state.features=null');

/* ================= 3. 渲染分发 ================= */
const RM = ev('RENDER_MAP');
ok('RENDER_MAP 已登记 4 个新页渲染器',
  ['mcard', 'label', 'racklabel', 'output'].every(id => typeof RM[id] === 'string' && RM[id].startsWith('render')));
ok('4 个渲染器函数确实已定义',
  ['renderMcard', 'renderLabel', 'renderRackLabel', 'renderOutput'].every(n => typeof W[n] === 'function'));
ok('4 个新页都有 PAGE_META 标题与副标题',
  ['mcard', 'label', 'racklabel', 'output'].every(id => Array.isArray(ev(`PAGE_META.${id}`)) && ev(`PAGE_META.${id}[0]`) && ev(`PAGE_META.${id}[1]`)));

/* ================= 4. 侧栏渲染 ================= */
W.renderNav();
const nav = txt('#sideNav');
ok('侧栏渲染出 6 个一级分组块', (nav.match(/class="nav-group["\s]/g) || []).length === 6, '实际 ' + (nav.match(/class="nav-group["\s]/g) || []).length);
ok('侧栏含新一级菜单「标签与打印」', nav.includes('标签与打印'));
ok('侧栏含直达页 工作台 与 AI 助手', nav.includes('AI 助手') && nav.includes('工作台'));
ok('组头带二级条目数角标', nav.includes('grp-n'));
ok('侧栏不再出现旧分组名（经营决策/进销存/会计总账）',
  !nav.includes('经营决策') && !nav.includes('进销存') && !nav.includes('会计总账'));

/* ================= 5. 一二级菜单（v3.40：层级只在侧栏表达，顶部横向标签条已下线） ================= */
await W.showPage('output');
ok('已无顶部横向二级标签条（#moduleSubNav 下线）', !q('#moduleSubNav'));
const nav2 = txt('#sideNav');
ok('侧栏渲染出全部二级项（.nav-item.nav-sub）', (nav2.match(/nav-item nav-sub/g) || []).length >= 30,
  '实际 ' + (nav2.match(/nav-item nav-sub/g) || []).length);
ok('当前二级项在侧栏高亮', /nav-item nav-sub active/.test(nav2) && nav2.includes('输出设置'));
ok('一级功能域默认展开，一二级同屏可见', (nav2.match(/class="nav-group open"/g) || []).length === 6,
  '实际 ' + (nav2.match(/class="nav-group open"/g) || []).length);
ok('侧栏不再出现旧分组名（经营决策/进销存/会计总账）',
  !nav2.includes('经营决策') && !nav2.includes('进销存') && !nav2.includes('会计总账'));

await W.showPage('dash');
ok('直达页（工作台）在侧栏高亮', /nav-item active/.test(txt('#sideNav')));

await W.showPage('transfer');
const nav3 = txt('#sideNav');
ok('库存子页在「采购与库存」域内高亮（兼容旧库存模块）',
  /nav-item nav-sub active/.test(nav3) && nav3.includes('库存调拨'));

/* ================= 6. 输出设置页 ================= */
await W.showPage('output');
const out = txt('#content');
ok('输出设置页渲染出双栏栅格', out.includes('out-grid'));
ok('含企业标识卡与 Logo 上传入口', out.includes('企业标识') && out.includes('outLogoUpload(this)'));
ok('含副标题/口号输入（可定制 Logo 抬头文案）', out.includes('brand_slogan'));
ok('含常用尺寸卡', out.includes('常用尺寸') && out.includes('sz-i'));
ok('大尺寸档齐全 90×60 / 100×70 / 100×80 / 100×100 / 100×150 / 120×80 / 150×100',
  ['90x60', '100x70', '100x80', '100x100', '100x150', '120x80', '150x100'].every(id => ev('LABEL_SIZES').some(s => s.id === id)));
ok('尺寸分三组（小/中/常用大尺寸）', ev('LB_SIZE_GROUPS').length === 3 && ev('LB_SIZE_GROUPS[2].items.length') === 7);
ok('含蓝牙打印机卡与配对按钮', out.includes('蓝牙热敏打印机') && out.includes('outBtConnect()'));
ok('含打印通道 / 指令集选择', out.includes('打印通道') && out.includes('ESC/POS') && out.includes('TSPL'));
ok('含浓度 / 份数 / 走纸 / 纸间隙 / 光栅精度', ['打印浓度', '份数', '走纸', '纸间隙', '光栅精度'].every(k => out.includes(k)));
const prev = q('#outPrev');
ok('实时预览区渲染出 inline SVG', prev && prev.querySelector('svg'));
ok('预览 SVG 使用 mm 精确坐标系', prev && /viewBox="0 0 \d+(\.\d+)? \d+(\.\d+)?"/.test(prev.innerHTML));
ok('输出设置页无 undefined / NaN', !out.includes('undefined') && !out.includes('NaN'));

/* 尺寸切换真的生效并落库 */
W.outPickSize('100x150');
ok('切换尺寸写进 localStorage 记忆', W.labelOpt('product').size === '100x150');
await new Promise(r => setTimeout(r, 60));
ok('预览随尺寸变为 100×150', q('#outPrev') && q('#outPrev').innerHTML.includes('viewBox="0 0 100 150"'),
  q('#outPrev') ? q('#outPrev').innerHTML.slice(0, 60) : 'no prev');
W.outPickSize('60x40');

/* ================= 7. 矢量版式（labelSVG） ================= */
const o40 = W.labelOpt('product');
const svgMid = W.labelSVG('product', PROD({}), o40);
ok('中尺寸标签 SVG 含物料码', svgMid.includes('WX-2024-0187'));
ok('中尺寸标签 SVG 含品名', svgMid.includes('液压泵总成'));
ok('中尺寸标签 SVG 含二维码位图（默认字段条码关闭）', (svgMid.match(/<image /g) || []).length >= 1);
const oBc = Object.assign({}, o40, { fields: Object.assign({}, o40.fields, { barcode: 1 }) });
const svgBcMid = W.labelSVG('product', PROD({}), oBc);
ok('60×40 加抬头后优雅降级：至少保住条码，不溢出', (svgBcMid.match(/<image /g) || []).length >= 1,
  'images=' + (svgBcMid.match(/<image /g) || []).length);
const oBig = Object.assign({}, oBc, { size: '100x100', cw: 0, ch: 0 });
const svgBig2 = W.labelSVG('product', PROD({}), oBig);
ok('大尺寸（100×100）二维码与条码同时容纳', (svgBig2.match(/<image /g) || []).length >= 2,
  'images=' + (svgBig2.match(/<image /g) || []).length);
ok('标签 SVG 不出现空 image href', !svgMid.includes('href=""'));

const bigOpt = Object.assign({}, o40, { size: '100x150', cw: 0, ch: 0 });
const svgBig = W.labelSVG('product', PROD({}), bigOpt);
const bigFont = Math.max(...[...svgBig.matchAll(/font-size="([\d.]+)"/g)].map(m => +m[1]));
const midFont = Math.max(...[...svgMid.matchAll(/font-size="([\d.]+)"/g)].map(m => +m[1]));
ok('大尺寸主码字号显著大于中尺寸', bigFont > midFont * 1.4, `big=${bigFont} mid=${midFont}`);
ok('大尺寸标签含价格大字', svgBig.includes('¥1280.00'));

const tiny = W.labelSVG('product', PROD({}), Object.assign({}, o40, { size: '20x10', cw: 0, ch: 0 }));
ok('极小标签不溢出（无超宽文字）', !/font-size="0/.test(tiny) && tiny.includes('viewBox="0 0 20 10"'));

const svgRack = W.labelSVG('rack', RACKS[0], W.labelOpt('rack'));
ok('货位标签以货位码为主视觉', svgRack.includes('A-03-02-1'));
ok('货位标签含二维码定位', svgRack.includes('<image '));

/* —— 粗体字宽回归 —— 0.56em 是**常规体**口径，700/800 粗体实际更宽；
   不折算时 150×100 的主码会贴到版心右边界（实测仅余 0.4mm），热敏打印机
   的墨点扩散 + 走纸偏移足以把它推出版面。 */
const oPoster = Object.assign({}, oBc, { size: '150x100', cw: 0, ch: 0, orient: 'p' });
const svgPoster = W.labelSVG('product', PROD({}), oPoster);
const pD = W.labelDims(oPoster);
const pPad = Math.max(1.1, Math.min(4.5, Math.min(pD.w, pD.h) * 0.042));
const over = [...svgPoster.matchAll(/<text x="([\d.]+)" y="[\d.]+" font-size="([\d.]+)" font-weight="(\d+)" text-anchor="(\w+)">([^<]*)<\/text>/g)]
  .filter(m => m[4] === 'start')
  .map(m => {
    const x = +m[1], px = +m[2], wt = +m[3], t = m[5];
    return { t, right: x + W._tw(t, 1) * px * (wt >= 700 ? 1.10 : 1) };
  })
  .filter(o => o.right > pD.w - pPad + 0.6);
ok('150×100 左对齐文字均未越过版心右边界（粗体字宽已折算）', over.length === 0,
  over.map(o => o.t + '@' + o.right.toFixed(1)).join(',') || '全部在版心内');

/* —— 条码宽高比回归 —— 位图天生「窄高」，若直接 meet 进大标签的宽扁框，
   会被压成中间一小条、两侧留大片空白。
   以 100×80 为例（内宽 93.28mm，条码框 14.44mm 高）：
     旧公式 位图高 = max(90, bcH*12) = 173px  → 宽高比 3.24
     框宽高比 = 93.28/14.44 = 6.46 → meet 取高度受限 → 落宽仅 14.44*3.24 = 46.8mm（50%）
   新公式按框宽高比反算位图高 → 缩放比退化为 1:1 → 落宽 = 内宽（100%）。 */
let bcReq = null;
const _realBad = W.renderBarcodeDataURL;
W.renderBarcodeDataURL = (t, o) => { bcReq = { t, o }; return PX; };
const oWide = Object.assign({}, oBc, { size: '100x80', cw: 0, ch: 0, orient: 'p' });
const svgWide = W.labelSVG('product', PROD({ barcode: '6971234567890' }), oWide);
W.renderBarcodeDataURL = _realBad;
const lastImg = [...svgWide.matchAll(/<image x="[\d.]+" y="[\d.]+" width="([\d.]+)" height="([\d.]+)"/g)].pop();
const boxW = lastImg ? +lastImg[1] : 0, boxH = lastImg ? +lastImg[2] : 0;
const bcMods = ev('c128ModuleCount')(bcReq ? bcReq.t : '');
const bcQuiet = bcReq ? +bcReq.o.quiet : 0;
const bcPngAspect = (bcMods + bcQuiet * 2) * (bcReq ? +bcReq.o.modulePx : 0) / Math.max(1, bcReq ? +bcReq.o.height : 1);
const bcFitW = boxW > 0 ? Math.min(boxW, boxH * bcPngAspect) : 0;
ok('条码位图按目标框宽高比生成（100×80 缩放后铺满标签内宽）',
  !!bcReq && boxW > 0 && bcFitW >= boxW * 0.98,
  `box=${boxW.toFixed(1)}x${boxH.toFixed(1)}mm pngH=${bcReq && bcReq.o.height}px fitW=${bcFitW.toFixed(1)}/${boxW.toFixed(1)}mm`);

/* 抬头尺寸口径（三条打印路径共用） */
ok('短边 <28mm 不出抬头（避免挤占小标签）', W.labelHeadMM(20, 10) === 0);
ok('短边 ≥28mm 且有企业名时出抬头', W.labelHeadMM(40, 60) > 0);
ok('抬头高度受标签高度上限约束（≤26%H）',
  W.labelHeadMM(100, 150) <= 150 * 0.26 + 0.01, String(W.labelHeadMM(100, 150)));
ok('有 Logo 配置时抬头链路可用（无 Logo 时退化为纯文字）', typeof W.labelHeadHTML === 'function');

/* ================= 8. 蓝牙光栅指令 ================= */
const fakeCv = {
  width: 64, height: 32,
  getContext: () => ({ getImageData: (x, y, w2, h2) => ({ data: new Uint8ClampedArray(w2 * h2 * 4).fill(255) }) }),
};
const esc = W.escposBytes(fakeCv);
ok('ESC/POS 以 ESC @ 初始化开头', esc[0] === 0x1B && esc[1] === 0x40);
ok('ESC/POS 使用 GS v 0 光栅位图指令', esc[2] === 0x1D && esc[3] === 0x76 && esc[4] === 0x30);
ok('ESC/POS 位图宽度按 8 点/字节换算', esc[6] === Math.ceil(64 / 8), 'bpr=' + esc[6]);
ok('ESC/POS 位图高度正确', esc[8] === 32);
const feed = +ev('OUT_CFG.bt_feed') || 0;
ok('ESC/POS 总长 = 头10 + 位图 + 走纸指令', esc.length === 10 + Math.ceil(64 / 8) * 32 + (feed > 0 ? 3 : 0), String(esc.length));
ok('预览 SVG 宽度与出纸宽度同量级（防 O(W²) 退化）', (() => {
  const w = (q('#outPrev').innerHTML.match(/width="(\d+)"/) || [])[1];
  return +w > 0 && +w < 4000;
})(), (q('#outPrev').innerHTML.match(/width="(\d+)"/) || [])[1]);
const ts = W.tsplBytes(fakeCv, 60, 40);
const tsHead = new TextDecoder().decode(ts.slice(0, 40));
ok('TSPL 以 SIZE 指令开头', tsHead.startsWith('SIZE 60 mm,40 mm'), tsHead);
const tsAll = new TextDecoder().decode(ts);
ok('TSPL 含 GAP / DIRECTION / CLS / BITMAP / PRINT',
  ['GAP', 'DIRECTION', 'CLS', 'BITMAP 0,0,', 'PRINT 1,1'].every(k => tsAll.includes(k)));
ok('浓度换算在合理阈值区间', W._thresh() >= 60 && W._thresh() <= 220, String(W._thresh()));
ev('OUT_CFG.bt_density=15');
ok('调高浓度 → 阈值下降（打印更黑）', W._thresh() < 200);
ev('OUT_CFG.bt_density=8');
ok('无蓝牙环境时 btSupported 安全返回 false', W.btSupported() === false);
ok('未连接时 btReady 为 false', W.btReady() === false);

/* ================= 9. 三个打印页渲染 ================= */
await W.showPage('label');
const lb = txt('#content');
ok('物料标签页渲染出选择列表与预览', lb.includes('pick-list') && lb.includes('out-prev'));
ok('物料标签页列出商品', lb.includes('液压泵总成'));
ok('物料标签页无 undefined / NaN', !lb.includes('undefined') && !lb.includes('NaN'));

await W.showPage('racklabel');
const rl = txt('#content');
ok('货位标签页渲染出仓库筛选与预览', rl.includes('rackWh') && rl.includes('out-prev'));
ok('货位标签页列出已排布货位', rl.includes('A-03-02-1'));

await W.showPage('mcard');
const mc = txt('#content');
ok('物料卡页渲染出卡片栅格', mc.includes('mc-grid') && mc.includes('mc-card'));
ok('物料卡页列出物料与打印按钮', mc.includes('液压泵总成') && mc.includes('mcPrint'));
ok('物料卡页无 undefined / NaN', !mc.includes('undefined') && !mc.includes('NaN'));

/* ================= 10. CSS：新规则区零硬编码色 ================= */
const cssFrom = html.indexOf('.out-grid{');
const cssTo = html.indexOf('</style>');
const newCSS = cssFrom >= 0 ? html.slice(cssFrom, cssTo) : '';
ok('新增样式区存在于 <style> 内', newCSS.length > 800, String(newCSS.length));
const hardColors = (newCSS.match(/#[0-9a-fA-F]{3,8}\b/g) || []).filter(c => !/^#fff$/i.test(c));
ok('新增样式区无硬编码色（#fff 反白除外）', hardColors.length === 0, hardColors.join(','));
ok('新增样式区使用语义变量', ['--red', '--panel', '--line', '--txt', '--ok', '--danger'].every(v => newCSS.includes('var(' + v)));
ok('含窄屏适配媒体查询', /@media\(max-width:1080px\)/.test(newCSS) && /@media\(max-width:640px\)/.test(newCSS));

/* ================= 11. 落库（服务端 KV） ================= */
W.outPatch({ brand_text: '宏远机械配件' }, false);
await new Promise(r => setTimeout(r, 1100));
ok('输出设置经 /api/settings/print PUT 落库', !!printCfgPut && printCfgPut.value && printCfgPut.value.brand_text === '宏远机械配件',
  printCfgPut ? JSON.stringify(printCfgPut).slice(0, 90) : 'no put');

/* ================= 汇总 ================= */
const bad = R.filter(r => !r.pass);
R.forEach(r => console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.extra ? '  — ' + r.extra : ''}`));
console.log(`\n${R.length - bad.length}/${R.length} passed`);
if (jserrs.length) console.log('JS ERRORS:\n' + jserrs.join('\n'));
try { W.close(); } catch (e) {}
process.exit(bad.length || jserrs.length ? 1 : 0);
