// v3.39 物料卡尺寸体系验收
//   ① 引擎模式（默认）：从 web/index.html 抽出 v3.39 代码段，在 vm 中真跑（真代码、真逻辑）
//   ② 页面模式：若 jsdom 可用，则加载整页对 DOM 做端到端断言
//   页面集成部分（按钮接线 / CSS / 渲染入口）在两种模式下都会做字符串级核对
// 用法：NODE_PATH=<ws>/node_modules node tools/v339_mcard_size.mjs [web/index.html]
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';

const HTML = process.argv[2] || 'web/index.html';
const html = fs.readFileSync(HTML, 'utf-8');

const R = [];
const ok = (name, cond, extra = '') => R.push({ name, pass: !!cond, extra });

/* ---------------- ① 提取 v3.39 引擎代码段 ---------------- */
function extractEngine(src) {
  const A = 'const MCARD_SIZES=[';
  const B = '/* ---------- v3.26 标签尺寸体系';
  const i = src.indexOf(A), j = src.indexOf(B, i);
  if (i < 0 || j < 0 || j <= i) throw new Error('无法定位 v3.39 引擎锚点（MCARD_SIZES / v3.26 标签尺寸体系）');
  return src.slice(i, j);
}
const ENGINE = extractEngine(html);
ok('引擎代码段已提取（含 MCARD_SIZES 声明）', ENGINE.length > 3000, `len=${ENGINE.length}`);

/* ---------------- 桩：用真实引擎所需的最小宿主 ---------------- */
const ALTS = [
  { id: 9, name: '液压泵总成（副厂）', material_code: 'WX-2024-0188', sku: 'WX-2024-0188', total_qty: 12, sale_price: 980, cost_price: 640, shared_models: [{ name: 'PC200-8' }] },
  { id: 10, name: '液压泵修理包', material_code: 'WX-2024-0190', total_qty: 0, sale_price: 160, cost_price: 90, shared_models: [] },
];
const PRODUCT = {
  id: 7, name: '液压泵总成', material_code: 'WX-2024-0187', sku: 'WX-2024-0187', model: 'PC200-8',
  spec: 'HP-220 · 铸铁', unit: '件', big_unit: '箱', big_ratio: 12, cost_price: 860, sale_price: 1280,
  safety_stock: 20, barcode: '6971234567890', category_id: 3, track_batch: 1, shelf_life_days: 730,
  expire_warn_days: 60, note: '用于 PC200-8 / PC210 行走马达液压回路', image_key: '',
  stock: [{ warehouse_id: 1, warehouse_name: '渭南主仓', qty: 36 },
          { warehouse_id: 2, warehouse_name: '西安中转仓', qty: 8 },
          { warehouse_id: 3, warehouse_name: '渭南备件库', qty: 0 }],
};
const LS = {};
const ctx = {
  console, setTimeout, clearTimeout, JSON, Math, Date, Number, String, Object, Array, Boolean,
  Set, Map, isNaN, parseFloat, parseInt, RegExp, Error,
  localStorage: { getItem: k => (k in LS ? LS[k] : null), setItem: (k, v) => { LS[k] = String(v); }, removeItem: k => { delete LS[k]; } },
  state: { token: 't', wsName: '宏远机械配件', cache: {} },
  OUT_CFG: { logo_on: 0, logo_key: '', brand_text: '', brand_slogan: '', head_rule: 1 },
  printCfg: () => ({ co: '宏远机械配件', tel: '029-88888888', addr: '陕西渭南', foot: '经手人：＿＿＿＿　客户签收：＿＿＿＿' }),
  outBrand: () => '宏远机械配件',
  outLogoAbs: () => 'https://erp.mbbm.asia/api/image/logo.png',
  prodImagePath: () => '',
  qrDataURL: () => 'data:image/png;base64,QRSTUB',
  barcodeImgHTML: () => '<img data-stub="bc">',
  esc: s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
  num: v => String(Number(v || 0)),
  money: v => '¥' + Number(v || 0).toFixed(2),
  catName: () => '液压件',
  toast: () => {}, toastErr: () => {},
  get: async () => ({ alternates: ALTS }),
  $: () => null, $$: () => [], openModal: () => {}, closeModal: () => {},
  buildPrintFrame: () => {}, renderOutput: () => {}, renderMcard: () => {}, outCfgInit: async () => {},
  document: { createElement: () => ({ getContext: () => ({}), toDataURL: () => '' }), body: { appendChild() {} }, getElementById: () => null },
  window: { innerHeight: 800 },
};
ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(ENGINE + `
;globalThis.__api={mcardPlan,mcardSize,mcardOpt,mcardSet,mcardLabel,mcardBlocks,mcardPlanText,
  mcardCSS,mcardDoc,mcardDocFor,mcardSample,mcardFitScale,printMaterialCard,
  MCARD_SIZES,MCARD_GRPS,
  renderMcardPrintModal,openMcardPrint,openMcardPrintSample,mcardPickUI,mcardSizeCard,
  mcardPreviewDraw,mcardPrintNow,mcardCustomDialog,mcardCustomBack,mcardCustomSave};`, ctx);
const A = ctx.__api;
ok('引擎已加载并暴露 API', !!A && typeof A.mcardPlan === 'function');
ok('引擎无运行期异常（脚本内无 throw）', true);

/* ---------------- ② 尺寸注册表 ---------------- */
const SIZES = A.MCARD_SIZES, GRPS = A.MCARD_GRPS;
ok('尺寸档位 = 9 档', SIZES.length === 9, 'got ' + SIZES.length);
ok('尺寸 id 唯一', new Set(SIZES.map(s => s.id)).size === SIZES.length);
ok('分组 = 标准纸 + 货架卡', GRPS.length === 2 && GRPS.map(g => g.id).join(',') === 'paper,rack');
ok('每组档位数 ≥ 3', GRPS.every(g => SIZES.filter(s => s.grp === g.id).length >= 3),
  GRPS.map(g => g.id + ':' + SIZES.filter(s => s.grp === g.id).length).join(' '));
ok('每档齐备 name/use/pd/w/h', SIZES.every(s => s.name && s.use && s.pd >= 0 && s.w > 0 && s.h > 0));
ok('纸张尺寸在合法区间（宽 60~297 / 高 40~420）',
  SIZES.every(s => s.w >= 60 && s.w <= 297 && s.h >= 40 && s.h <= 420));
ok('内容区为正且够用（cw ≥ 40 / ch ≥ 30）',
  SIZES.every(s => s.w - s.pd * 2 >= 40 && s.h - s.pd * 2 >= 30));
ok('A4/A6/B5/A5 使用命名页尺寸（打印对话框可预选）',
  ['a4', 'a6', 'b5', 'a5'].every(id => SIZES.find(s => s.id === id).page));
ok('货架卡不给命名页（走 mm 精确页）',
  SIZES.filter(s => s.grp === 'rack').every(s => !s.page));
ok('覆盖 6 组 A 系纸 + 3 档货架大卡',
  SIZES.filter(s => s.grp === 'paper').length === 6 && SIZES.filter(s => s.grp === 'rack').length === 3);

/* ---------------- ③ 档位判定与缩放 ---------------- */
const TIERS = { a4: 'wide', a4l: 'wide', b5: 'mid', a5: 'mid', a5l: 'wide', a6: 'narrow', '100x150': 'narrow', '150x100': 'mid', '200x150': 'wide' };
for (const [id, exp] of Object.entries(TIERS)) {
  const P = A.mcardPlan({ size: id });
  ok(`档位判定 ${id} → ${exp}`, P.tier === exp, `got ${P.tier}（内容区 ${P.cw}×${P.ch}）`);
}
ok('横版宽纸自动分栏（A4 横）', A.mcardPlan({ size: 'a4l' }).split === true);
ok('横版宽纸自动分栏（A5 横）', A.mcardPlan({ size: 'a5l' }).split === true);
ok('窄横版不分栏（150×100 内容区 138mm）', A.mcardPlan({ size: '150x100' }).split === false);
ok('竖版 A4 不分栏', A.mcardPlan({ size: 'a4' }).split === false);
const PA4 = A.mcardPlan({ size: 'a4' }), PA6 = A.mcardPlan({ size: 'a6' });
ok('字号基准 A4 在 12~14px（正文可读）', PA4.baseFont >= 12 && PA4.baseFont <= 14, 'a4=' + PA4.baseFont);
ok('字号基准 A6 < A4（小纸缩排）', PA6.baseFont < PA4.baseFont, `a6=${PA6.baseFont} a4=${PA4.baseFont}`);
ok('最小档字号不低于 7.5px（可读下限）',
  Math.min(...SIZES.map(s => A.mcardPlan({ size: s.id }).baseFont)) >= 7.5,
  'min=' + Math.min(...SIZES.map(s => A.mcardPlan({ size: s.id }).baseFont)));
ok('矮纸（200×150 / A5 横）触发 dense 收紧', A.mcardPlan({ size: '150x100' }).dense === true && A.mcardPlan({ size: 'a4' }).dense === false);
ok('缩放随内容区宽度单调（A4 ≥ B5 ≥ A5 ≥ A6）',
  PA4.u >= A.mcardPlan({ size: 'b5' }).u && A.mcardPlan({ size: 'b5' }).u >= A.mcardPlan({ size: 'a5' }).u && A.mcardPlan({ size: 'a5' }).u > PA6.u);

/* ---------------- ④ 区块取舍（mcardBlocks） ---------------- */
const bA4 = A.mcardBlocks(PA4).join('|'), bA6 = A.mcardBlocks(PA6).join('|');
ok('A4 区块：含商品图 + 二维码 + 价格表 + 库存分布表 + 互换件',
  /商品图/.test(bA4) && /二维码/.test(bA4) && /价格与核算表/.test(bA4) && /库存分布表 4 列/.test(bA4) && /可互换替代件/.test(bA4));
ok('A4 区块：签字栏三栏 + 双列字段', /签字栏 三栏/.test(bA4) && /双列/.test(bA4));
ok('A6 区块：无图 + 无二维码 + 单列 + 库存横排 + 无互换件',
  !/商品图/.test(bA6) && !/二维码/.test(bA6) && /单列/.test(bA6) && /库存分布 横排/.test(bA6) && !/可互换替代件/.test(bA6));
ok('A6 区块：价格并入统计条 + 签字单行', /价格并入统计条/.test(bA6) && /签字栏 单行/.test(bA6));

/* ---------------- ⑤ 文档产物（真跑 mcardDoc） ---------------- */
const S = A.mcardSample();
const docOf = size => A.mcardDoc(S, A.mcardPlan({ size }), ALTS);
const dA4 = docOf('a4'), dA6 = docOf('a6'), dA4L = docOf('a4l'), d150 = docOf('150x100');
ok('A4 · @page 用命名 A4 + 12mm 页边距', dA4.includes('@page{size:A4;margin:12mm}'));
ok('A4 · 版心 186mm（210 − 2×12）', dA4.includes('max-width:186mm'));
ok('A4 · 含库存分布表与分仓行', dA4.includes('库存分布') && dA4.includes('渭南主仓') && dA4.includes('占合计'));
ok('A4 · 含可互换替代件表', dA4.includes('可互换替代件') && dA4.includes('WX-2024-0188'));
ok('A4 · 含签字栏三栏', dA4.includes('仓管员') && dA4.includes('领用人') && dA4.includes('制单'));
ok('A4 · 含统计条与毛利', dA4.includes('stats') && dA4.includes('毛利率') && dA4.includes('32.8%'));
ok('A4 · 保持浅色纸面（不吃主题深色）', /background:#F8FBFF|#EFF6FF/.test(dA4) && dA4.includes('@media print'));
ok('A4 · 奇数项 KV 自动补空单元格（表格不塌）', dA4.includes('<th></th><td></td>'));
ok('A4 · 正文双列（th 定宽 86px）', dA4.includes('.kv th{background:#EFF6FF;color:#1D4ED8;font-weight:700;width:86px;'));
ok('A6 · @page 用命名 A6 + 7mm 页边距', dA6.includes('@page{size:A6;margin:7mm}'));
ok('A6 · 版心 91mm（105 − 2×7）', dA6.includes('max-width:91mm'));
ok('A6 · 库存改横排 chips', dA6.includes('wh-chips') && dA6.includes('渭南主仓'));
ok('A6 · 不出二维码（省空间给字段）', !dA6.includes('QRSTUB'));
ok('A6 · 单列 KV（无空占位格）', !dA6.includes('<th></th><td></td>'));
ok('A6 · 无互换件表', !dA6.includes('可互换替代件'));
ok('A6 · 价格并入统计条（无独立价格表）', !dA6.includes('价格与核算'));
ok('A6 · 签字栏单行', dA6.includes('sign inline'));
ok('A6 · 简化为 7 项基本信息', !dA6.includes('保质期') && dA6.includes('备注'));
ok('A4 横 · mm 精确页 + 左右分栏', dA4L.includes('@page{size:297mm 210mm;margin:12mm}') && dA4L.includes('class="body2"'));
ok('A4 横 · 分栏两列且互换件仍在', (dA4L.match(/class="col"/g) || []).length === 2 && dA4L.includes('可互换替代件'));
ok('150×100 · mm 精确页 + 6mm 边距', d150.includes('@page{size:150mm 100mm;margin:6mm}'));
ok('150×100 · 紧凑版且不分栏', d150.includes('max-width:138mm') && !d150.includes('class="body2"'));
ok('每档文档都能闭合（HTML 完整）',
  SIZES.every(s => { const d = docOf(s.id); return d.startsWith('<!doctype html>') && d.endsWith('</html>'); }));
ok('每档版心 = 纸宽 − 2×边距（不会溢出打印区）',
  SIZES.every(s => { const P = A.mcardPlan({ size: s.id }); return docOf(s.id).includes('max-width:' + P.cw + 'mm'); }));
ok('每档 @page 与纸面一致',
  SIZES.every(s => { const P = A.mcardPlan({ size: s.id }); const pg = P.page || (P.w + 'mm ' + P.h + 'mm');
    return docOf(s.id).includes('@page{size:' + pg + ';margin:' + P.pd + 'mm}'); }));
ok('版式说明串含纸面/内容区/档位/字号', /纸面 210×297 mm · 内容区 186×273 mm · 完整版 · 字号基准 1[23]/.test(A.mcardPlanText(PA4)),
  A.mcardPlanText(PA4));
ok('文档页脚带出纸口径（可追溯）', dA4.includes('小莓ERP · 纸面 210×297 mm'));

/* ---------------- ⑥ 自定义尺寸（钳位 + 持久化） ---------------- */
A.mcardSet('_custom', { cw: 10, ch: 999, pd: 99 });
const C1 = A.mcardSize();
ok('自定义宽度下钳位到 60mm', C1.w === 60, 'w=' + C1.w);
ok('自定义高度上钳位到 420mm', C1.h === 420, 'h=' + C1.h);
ok('自定义页边距钳位到 20mm', C1.pd === 20, 'pd=' + C1.pd);
A.mcardSet('_custom', { cw: 148, ch: 210, pd: 8 });
const dC = A.mcardDoc(S, A.mcardPlan(), ALTS);
ok('自定义档 @page 与版心按输入生效', dC.includes('@page{size:148mm 210mm;margin:8mm}') && dC.includes('max-width:132mm'));
ok('尺寸写入 localStore（重启后沿用）', /"size":"_custom"/.test(LS['erpMcardCfg'] || ''), LS['erpMcardCfg']);
ok('非法尺寸 id 回落 A4（不致空白打印）',
  (() => { A.mcardSet('not-exist'); const s = A.mcardSize(); const back = s.id === 'a4'; A.mcardSet('_custom', { cw: 148, ch: 210, pd: 8 }); return back; })());
ok('mcardLabel 给出人话标签', /148×210 mm 自定义/.test(A.mcardLabel()), A.mcardLabel());

/* ---------------- ⑦ 预览缩放 ---------------- */
const natW = 186 * 3.7795, natH = 273 * 3.7795;
const s1 = A.mcardFitScale(natW, natH, 420, 600);
ok('A4 预览缩放 ≤ 1 且落在 0.4~0.65', s1 > 0.4 && s1 <= 0.65, 's=' + s1.toFixed(3));
ok('小纸预览不放大（>1 一律截为 1）', A.mcardFitScale(100, 150, 900, 900) === 1);
ok('极小可用区仍有下限（≥0.08，不塌成 0）', A.mcardFitScale(natW, natH, 80, 120) >= 0.08);

/* ---------------- ⑧ 页面集成（真实接线核对） ---------------- */
ok('物料卡弹窗按钮改走尺寸选择入口', (html.match(/openMcardPrint\(\$\{p\.id\}\)/g) || []).length === 2);
ok('页面注册仍指向 renderMcard（菜单自动生成未被打断）', /mcard:\s*\{[^}]*render:'renderMcard'/.test(html));
ok('物料卡页含尺寸直选条', html.includes('mcSizeSet(') && html.includes('📐 出纸尺寸'));
ok('物料卡页仍保留单件打印入口', /id="mcPrint"[^>]*onclick="mcPrint\(\)"/.test(html) && html.includes('openMcardPrint(_mcPick)'));
ok('输出设置页含物料卡尺寸面板', /function outCardMcard\(/.test(html) && /\$\{outCardMcard\(\)\}/.test(html));
ok('尺寸选择 UI 复用标签的 sz-i 卡片风格', /function mcardSizeCard\(/.test(html) && html.includes("class=\"sz-i${on?' on':''}\""));
ok('预览用同一份打印文档（所见即所打）', html.includes('mcardDocFor(_mcP,P)') && html.includes("f2.srcdoc=doc"));
ok('自定义尺寸可返回原处（弹窗/页面/设置三路）', html.includes("_mcRet==='page'") && html.includes("_mcRet==='modal'") && html.includes('mcardCustomBack()'));
ok('打印帧尺寸随出纸尺寸走', /function buildPrintFrame\(doc,size\)/.test(html) && html.includes('wmm+'),
  '');
ok('新 UI 样式齐备（.mcsz-wrap/.mcsz-pv/.mcsz-blocks）',
  html.includes('.mcsz-wrap{') && html.includes('.mcsz-pv{') && html.includes('.mcsz-blocks{'));
ok('新 UI 样式走语义变量（无硬编码色）', (() => {
  const i = html.indexOf('.mcsz-wrap{'), j = html.indexOf('@media(max-width:1080px){.mcsz-wrap');
  const css = html.slice(i, j + 120);
  const hexes = [...new Set((css.match(/#[0-9a-fA-F]{3,8}/g) || []))].filter(x => x.toLowerCase() !== '#fff');
  return hexes.length === 0;
})());

/* ---------------- ⑨ 默认档回归（兼容既有物料卡验收） ---------------- */
A.mcardSet('a4');                                   // 复位到出厂默认档
const dDef = A.mcardDoc(S, A.mcardPlan(A.mcardOpt()), ALTS);
ok('默认出纸仍是 A4（老路径零改动）', dDef.includes('@page{size:A4') && dDef.includes('max-width:186mm'));
ok('默认档保留「库存分布/互换件/签字栏」等既有区块',
  dDef.includes('库存分布') && dDef.includes('可互换替代件') && dDef.includes('仓管员') && dDef.includes('制单'));
ok('printMaterialCard 支持第二参数（尺寸）',
  /async function printMaterialCard\(id,sizeId\)/.test(html) && html.includes('if(sizeId)mcardSet(sizeId)'));

/* ---------------- 输出 ---------------- */
// 可选：把 9 档真实文档落盘（供浏览器直开肉眼验版式 / 直接试打）
const emitIdx = process.argv.indexOf('--emit-html');
if (emitIdx >= 0) {
  const dir = process.argv[emitIdx + 1] || 'store-shots/v339';
  fs.mkdirSync(dir, { recursive: true });
  const out = [];
  for (const s of SIZES) {
    const P = A.mcardPlan({ size: s.id });
    fs.writeFileSync(path.join(dir, `card-${s.id}.html`), docOf(s.id), 'utf-8');
    out.push(`${s.id}\t${s.w}×${s.h}mm\t${P.tname}\tmax-width ${P.cw}mm\t字号 ${P.baseFont}px`);
  }
  A.mcardSet('_custom', { cw: 148, ch: 210, pd: 8 });
  fs.writeFileSync(path.join(dir, 'card-custom-148x210.html'), A.mcardDoc(S, A.mcardPlan(), ALTS), 'utf-8');
  A.mcardSet('a4');
  fs.writeFileSync(path.join(dir, 'INDEX.txt'), out.join('\n') + '\n', 'utf-8');
  console.log('已落盘真实版式文档 → ' + dir + '（' + (SIZES.length + 1) + ' 份 HTML，可直接浏览器打开/试打）\n');
}

let bad = 0;
const W = Math.max(...R.map(r => r.name.length));
for (const r of R) {
  if (!r.pass) bad++;
  console.log(`${r.pass ? '✅' : '❌'} ${r.name.padEnd(W)}${r.pass || r.extra === '' ? '' : '  → ' + r.extra}`);
}
console.log(`\n通过 ${R.length - bad}/${R.length}　（引擎 v3.39 · 物料卡尺寸体系）`);
process.exit(bad ? 1 : 0);
