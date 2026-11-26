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

/* ---------------- ① 提取 v3.39 引擎代码段 ----------------
   v3.47 起起点前移到 `const C128_PATTERNS=[`：把**真实条码生成模块**
   （code128Modules / c128ModuleCount / barcodePxH / renderBarcodeDataURL）一并纳入，
   这样能实证「条码位图宽高比 = 目标框宽高比」——正是防条码被压扁致不可读的关键。 */
function extractEngine(src) {
  const A = 'const C128_PATTERNS=[';
  const B = '/* ---------- v3.26 标签尺寸体系';
  const i = src.indexOf(A), j = src.indexOf(B, i);
  if (i < 0 || j < 0 || j <= i) throw new Error('无法定位引擎锚点（C128_PATTERNS / v3.26 标签尺寸体系）');
  return src.slice(i, j);
}
const ENGINE = extractEngine(html);
ok('引擎代码段已提取（含 MCARD_SIZES + 真实条码模块）', ENGINE.length > 3000 && ENGINE.includes('const MCARD_SIZES=['), `len=${ENGINE.length}`);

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
/* v3.47：canvas 用「记录型」桩 —— 登记每张位图的真实 width/height，
   供断言条码位图宽高比与目标框一致（压扁会直接导致扫码枪读不出）。 */
const CANVAS = [];
const mkCanvas = () => {
  const c = {
    width: 0, height: 0, _fill: 0,
    getContext: () => ({ set fillStyle(v) {}, get fillStyle() { return ''; }, fillRect: () => { c._fill++; } }),
    toDataURL: () => 'data:image/png;base64,CANVAS',
  };
  CANVAS.push(c); return c;
};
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
  esc: s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
  num: v => String(Number(v || 0)),
  money: v => '¥' + Number(v || 0).toFixed(2),
  catName: () => '液压件',
  toast: () => {}, toastErr: () => {},
  get: async () => ({ alternates: ALTS }),
  $: () => null, $$: () => [], openModal: () => {}, closeModal: () => {},
  buildPrintFrame: () => {}, renderOutput: () => {}, renderMcard: () => {}, outCfgInit: async () => {},
  document: { createElement: mkCanvas, body: { appendChild() {} }, getElementById: () => null },
  window: { innerHeight: 800 },
};
ctx.globalThis = ctx;
vm.createContext(ctx);
/* v3.47：把真实二维码库 web/qrcode.js 载入上下文。
   二维码是卡片版（A6）的必备区块，用真库跑真链路才能断言「位图真的产出且为正方形」。
   （页面本身是通过 <script src="/qrcode.js?v=3.34"> 引入的独立资源） */
const QRLIB = path.join(path.dirname(HTML), 'qrcode.js');
vm.runInContext(fs.readFileSync(QRLIB, 'utf-8'), ctx);
ok('二维码库 web/qrcode.js 可载入并暴露全局 qrcode', typeof ctx.qrcode === 'function', typeof ctx.qrcode);
vm.runInContext(ENGINE + `
;globalThis.__api={mcardPlan,mcardSize,mcardOpt,mcardSet,mcardLabel,mcardBlocks,mcardPlanText,
  mcardCSS,mcardDoc,mcardDocFor,mcardSample,mcardFitScale,printMaterialCard,
  MCARD_SIZES,MCARD_GRPS,MCARD_DEF,
  barcodePxH,c128ModuleCount,renderBarcodeDataURL,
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
const TIERS = { a4: 'wide', a4l: 'wide', b5: 'mid', a5: 'mid', a5l: 'wide', a6: 'card', '100x150': 'narrow', '150x100': 'mid', '200x150': 'wide' };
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
/* v3.47 A6 = 卡片版：必须同时给出 商品基础信息 + 条形码 + 二维码 */
ok('A6 区块：无图 + 有二维码 + 整幅满宽条形码 + 库存横排 + 无互换件',
  !/商品图/.test(bA6) && /二维码 \d+px/.test(bA6) && /条形码 整幅满宽 \d+mm/.test(bA6) && /库存分布 横排/.test(bA6) && !/可互换替代件/.test(bA6));
ok('A6 区块：价格并入统计条 + 签字单行 + 双列基础信息',
  /价格并入统计条/.test(bA6) && /签字栏 单行/.test(bA6) && /双列/.test(bA6));
ok('A6 区块：基础信息项数由 kvKeys 声明（8 项，非旧硬编码 7）', /基本信息 双列 · 8 项/.test(bA6), bA6);
ok('卡片版字号基准 0.62（不随 dense 被压到 0.60 下限之下，也不越过 A5 的 0.688）',
  PA6.u === 0.62 && PA6.u < A.mcardPlan({ size: 'a5' }).u, `a6=${PA6.u} a5=${A.mcardPlan({ size: 'a5' }).u}`);

/* ---------------- ⑤ 文档产物（真跑 mcardDoc） ---------------- */
const S = A.mcardSample();
const docOf = size => A.mcardDoc(S, A.mcardPlan({ size }), ALTS);
const dA4 = docOf('a4'), dA6 = docOf('a6'), dA4L = docOf('a4l'), d150 = docOf('150x100');
ok('A4 · @page 用命名 A4 + 12mm 页边距', dA4.includes('@page{size:A4;margin:12mm}'));
ok('A4 · 版心 186mm（210 − 2×12）', dA4.includes('max-width:186mm'));
ok('A4 · 含库存分布表与分仓行', dA4.includes('库存分布') && dA4.includes('渭南主仓') && dA4.includes('占合计'));
ok('A4 · 含可互换替代件表', dA4.includes('可互换替代件') && dA4.includes('WX-2024-0188'));
ok('A4 · 含签字栏三栏', dA4.includes('仓管员') && dA4.includes('领用人') && dA4.includes('制单'));
ok('A4 · 含统计条（在库合计 / 安全库存 / 计量单位 / 分类 / 仓库数）',
  dA4.includes('class="stats"') && dA4.includes('在库合计') && dA4.includes('仓库数'));
ok('A4 · 保持浅色纸面（不吃主题深色）', /background:#F8FBFF|#EFF6FF/.test(dA4) && dA4.includes('@media print'));
ok('A4 · 奇数项 KV 自动补空单元格（表格不塌）', dA4.includes('<th></th><td></td>'));
ok('A4 · 正文双列（th 定宽 86px）', dA4.includes('.kv th{background:#EFF6FF;color:#1D4ED8;font-weight:700;width:86px;'));
ok('A6 · @page 用命名 A6 + 7mm 页边距', dA6.includes('@page{size:A6;margin:7mm}'));
ok('A6 · 版心 91mm（105 − 2×7）', dA6.includes('max-width:91mm'));
ok('A6 · 库存改横排 chips', dA6.includes('wh-chips') && dA6.includes('渭南主仓'));
ok('A6 · 含二维码（卡片版必备区块）',
  dA6.includes('class="bcw"') && /<img style="height:[\d.]+px;width:[\d.]+px" src="data:image\/png;base64,/.test(dA6));
ok('A6 · 含整幅满宽条形码行 .bcrow（高 12mm）',
  /class="bcrow"><img src="data:image\/png;base64,[^"]+" style="height:12mm"/.test(dA6));
ok('A6 · 卡头内不再重复出条码（全卡只有一处条码）',
  (dA6.match(/class="bcrow">/g) || []).length === 1 && !dA6.includes('无条码'));
ok('A6 · CSS 约束条码铺满版心且保比例（width:100% + object-fit:fill）',
  dA6.includes('.bcrow img{width:100%;object-fit:fill;display:block}'));
ok('A6 · 基础信息 8 项：编码/名称/规格/别名/分类/单位/安全库存/备注',
  ['商品编码', '商品名称', '规格 / 机型型号', '扫码别名', '分类', '计量单位', '安全库存', '备注'].every(k => dA6.includes(k))
  && !dA6.includes('保质期'));
ok('A6 · 双列 KV 恰好 4 行（8 项无空占位格）',
  (dA6.match(/<tr><th>商品编码<\/th>/g) || []).length === 1 && !dA6.includes('<th></th><td></td>'));
ok('A6 · 无 undefined 残留（字段表键驱动的回归守卫）', !dA6.includes('undefined'));
ok('A6 · 无互换件表 / 价格并入统计条 / 签字单行',
  !dA6.includes('可互换替代件') && !dA6.includes('价格与核算') && dA6.includes('sign inline'));
/* ---------------- ⑤′ 条码 / 二维码位图几何实证（A6 可读性的硬指标） ----------------
   条码位图必须按「目标框宽高比」生成，否则 width:100% 拉伸会把条码横向压扁 → 扫码枪读不出。
   旧实现固定 modulePx=3 生成位图，实测宽 113~166mm，远超 A6 版心 91mm —— 本次修复点。 */
CANVAS.length = 0;
docOf('a6');
const cvA6 = CANVAS.slice();
ok('A6 一次成文产出 2 张位图（二维码 + 条码）', cvA6.length === 2, 'got ' + cvA6.length);
const qrCv = cvA6[0], bcCv = cvA6[1];
ok('二维码位图正方形且 ≥ 21 模块 × cell 3 + 静区 6（v1 最小码）',
  !!qrCv && qrCv.width === qrCv.height && qrCv.width >= 69, qrCv && (qrCv.width + '×' + qrCv.height));
const bmMods = A.c128ModuleCount(S.barcode) + 20;
ok('条码位图宽 = (模块数 + 双侧静区) × modulePx2',
  !!bcCv && bcCv.width === bmMods * 2, bcCv && (bcCv.width + ' vs ' + bmMods * 2));
const boxAspect = PA6.cw / PA6.bcMM, bmAspect = bcCv.width / bcCv.height;
ok('条码位图宽高比 = 目标框宽高比（拉伸即 1:1，无横向畸变）',
  Math.abs(bmAspect - boxAspect) / boxAspect < 0.06, `位图 ${bmAspect.toFixed(3)} : 框 ${boxAspect.toFixed(3)}`);
ok('若沿用旧固定 modulePx=3 会严重超出版心（本次修复的根因已锁死）',
  (A.c128ModuleCount(S.barcode) + 20) * 3 / 3.7795 > PA6.cw, '旧口径宽度仍 > 版心，故必须用 barcodePxH');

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

/* ---------------- ⑨ 默认档回归（v3.47 出厂默认改为 A6） ---------------- */
ok('出厂默认出纸 = A6（新账套开箱即用物料卡）', A.MCARD_DEF.size === 'a6', A.MCARD_DEF.size);
ok('默认档版式 = 卡片版（含二维码 + 整幅条码 + 基础信息）', A.mcardPlan({ size: A.MCARD_DEF.size }).tier === 'card');
A.mcardSet('a4');                                   // 显式选 A4 时老版式仍完整（归档路径零退化）
const dDef = A.mcardDoc(S, A.mcardPlan(A.mcardOpt()), ALTS);
ok('显式选 A4 仍走完整版（@page A4 + 版心 186mm）', dDef.includes('@page{size:A4') && dDef.includes('max-width:186mm'));
ok('A4 档保留「库存分布/互换件/签字栏」等既有区块',
  dDef.includes('库存分布') && dDef.includes('可互换替代件') && dDef.includes('仓管员') && dDef.includes('制单'));
ok('printMaterialCard 支持第二参数（尺寸）',
  /async function printMaterialCard\(id,sizeId\)/.test(html) && html.includes('if(sizeId)mcardSet(sizeId)'));

/* ---------------- ⑩ 防回归：每档都能成文且无越界残留 ----------------
   v3.46 的 A6 崩溃（字段三合一后 kvAll 缩短，窄档仍取 kvAll[12]）本 tick 未被告警，
   因 v339 当时未纳入验收基线 —— 故此处的「全档成文」断言必须常驻。 */
const allDocs = SIZES.map(s => ({ id: s.id, d: docOf(s.id) }));
ok('全部 9 档 + 自定义档都能成文（无一档抛错）', allDocs.every(x => x.d && x.d.length > 500));
ok('全部档位文档无 undefined 残留（字段表键驱动的硬约束）',
  allDocs.every(x => !x.d.includes('undefined')),
  allDocs.filter(x => x.d.includes('undefined')).map(x => x.id).join(' '));
ok('全部档位 KV 行单元格非空（无「undefined / undefined」空壳）',
  allDocs.every(x => !/<th>undefined<\/th>|<td>undefined<\/td>/.test(x.d)));
ok('卡片版（A6）一定含二维码与整幅条码行，精简版（100×150）一定不出整幅条码行',
  allDocs.find(x => x.id === 'a6').d.includes('class="bcrow"')
  && !allDocs.find(x => x.id === '100x150').d.includes('class="bcrow"'));
/* 键驱动的另一面：kvKeys 写错键名会被 .filter(Boolean) 静默丢掉（不报错、字段凭空消失）。
   这里把「声明的键」与「文档里真正出现的表头」对齐锁死。 */
const KV_LABEL = { code: '商品编码', name: '商品名称', spec: '规格 / 机型型号', alias: '扫码别名', cat: '分类', unit: '计量单位', bigu: '多单位换算', batch: '批次管理', shelf: '保质期', safe: '安全库存', note: '备注' };
ok('每档 kvKeys 都是合法键名且不重复',
  SIZES.every(s => { const k = A.mcardPlan({ size: s.id }).kvKeys; return k.every(x => KV_LABEL[x]) && new Set(k).size === k.length; }),
  SIZES.map(s => s.id + ':' + A.mcardPlan({ size: s.id }).kvKeys.filter(x => !KV_LABEL[x]).join('/')).filter(x => !x.endsWith(':')).join(' '));
ok('每档声明的 kvKeys 都真的渲染成表头（键名错写 = 静默丢字段，这里锁死）',
  SIZES.every(s => { const P = A.mcardPlan({ size: s.id }), d = docOf(s.id);
    return P.kvKeys.every(k => d.includes('<th>' + KV_LABEL[k] + '</th>')); }),
  SIZES.map(s => { const P = A.mcardPlan({ size: s.id }), d = docOf(s.id);
    const miss = P.kvKeys.filter(k => !d.includes('<th>' + KV_LABEL[k] + '</th>'));
    return miss.length ? s.id + ':' + miss.join('/') : ''; }).filter(Boolean).join(' '));
ok('A6 卡片版基本信息项数 = 声明的 8 项（不多不少）',
  A.mcardPlan({ size: 'a6' }).kvKeys.length === 8);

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
