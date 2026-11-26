// v3.35 前端冒烟：【打印单表头机型文案同源】+【电子单据响应式自适应】+【全屏水印签名弹窗(取消二次输姓名)】
// 运行：node test/node/v335_print_sign_smoke.mjs
// 覆盖三处同源：线上打印模板(web/index.html) → 离线预览(test/node/render_sale_print_preview.mjs) → 单测(本文件)
import { readFileSync } from 'node:fs';

const HTML = readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8');
const SHARE = readFileSync(new URL('../../worker/src/shareRender.js', import.meta.url), 'utf8');
const STORE = readFileSync(new URL('../../worker/src/store.js', import.meta.url), 'utf8');
const PREVIEW = readFileSync(new URL('./render_sale_print_preview.mjs', import.meta.url), 'utf8');

let pass = 0, fail = 0;
const t = (n, c, extra = '') => { if (c) { pass++; console.log(`  OK ${n}`); } else { fail++; console.log(`  FAIL ${n} ${extra}`); } };

// ===== [A] 打印单表头「机型」文案：三处同源 =====
console.log('\n[A] 打印单表头「规格」→「机型」纠错（三处同源）');
t('线上打印模板：机型号文案为「机型」', HTML.includes('机型：<b>${esc(d.machine_model_name)}</b>'));
t('线上打印模板：不再出现「规格：<b>${esc(d.machine_model_name)}」旧误写',
  !HTML.includes('规格：<b>${esc(d.machine_model_name)}</b>'));
t('线上打印模板：机型数据字段未变（仍取 machine_model_name）',
  /<div class="kv mach">[\s\S]{0,240}machine_model_name/.test(HTML));
t('线上打印模板：机号数据字段未变（machine_no）', HTML.includes('机号：<b>${esc(d.machine_no)}</b>'));
t('离线预览：机型号文案同为「机型」', PREVIEW.includes('机型：<b>'));
t('离线预览：不含「规格：<b>${esc(d.machine_model_name)}」旧误写',
  !PREVIEW.includes('规格：<b>${esc(d.machine_model_name)}</b>'));

// ===== [B] 表体既有语义未被误改（采购「规格」列 = 产品规格参数 spec）=====
console.log('\n[B] 表体列名与数据字段语义保持（不越权改动）');
t('销售/采购表头列仍为 单位/规格', HTML.includes("${isSale?'单位':'规格'}"));
t('销售列取 unit/base_unit', HTML.includes("isSale?(it.unit||it.base_unit||''):(it.spec||it.model||'')"));
t('采购列取 spec/model（产品规格参数）', HTML.includes("it.spec||it.model"));
t('打印模板机型信息块结构保留', HTML.includes('<div class="kv mach">'));

// ===== [C] 电子单据响应式自适应 =====
console.log('\n[C] 电子单据按浏览设备自适应（手机/电脑）');
t('保留 viewport 声明', SHARE.includes('name="viewport" content="width=device-width,initial-scale=1"'));
t('表格外层横向滚动容器（页面不被撑破）', SHARE.includes('.table-wrap{width:100%;overflow-x:auto'));
t('表格字号随设备自适应（clamp）', SHARE.includes('font-size:clamp(11px,3.2vw,13px)'));
t('列宽改为语义类（w-seq/w-code/w-unit/w-num/w-note）',
  SHARE.includes('th.w-seq{width:34px}') && SHARE.includes('th.w-num{width:76px}'));
t('小屏媒体查询（≤640px）收缩版式', /@media \(max-width:640px\)/.test(SHARE));
t('小屏下字号/内边距收缩', SHARE.includes('h1.co{font-size:17px') && SHARE.includes('.sheet{padding:14px 12px'));
t('小屏下键值区纵向排列（防错位）', SHARE.includes('.kv{flex-direction:column;gap:4px;font-size:12px'));
t('小屏下签字区单列', SHARE.includes('.sign-block{grid-template-columns:1fr}'));
t('小屏下打印按钮整行', SHARE.includes('.act-bar button{width:100%}'));
t('打印时恢复表格字号', SHARE.includes('.table-wrap{overflow:visible} table{font-size:12px}'));

// ===== [D] 全屏水印签名弹窗（取消二次输姓名）=====
console.log('\n[D] 单据「确认」→ 全屏水印签名弹窗，取消二次输入姓名');
t('签字区改为「确认」按钮', SHARE.includes('sig-confirm-btn') && SHARE.includes('>确认</button>'));
t('不再内嵌姓名输入框', !SHARE.includes('sig-name-input') && !SHARE.includes('sig-pad'));
t('全屏弹窗容器（fixed inset:0）', SHARE.includes('.sm-modal{position:fixed;inset:0'));
t('弹窗水印层平铺', SHARE.includes('.sm-wm{position:absolute') && SHARE.includes('background-repeat:repeat'));
t('随机水印串（CONFIRM-随机4-随机4）', SHARE.includes("'CONFIRM-' + randStr(4) + '-' + randStr(4)"));
t('水印含时间戳', SHARE.includes('var WM_TS = stamp();') && SHARE.includes("x.fillText(WM_TS, 0, 9)"));
t('手写 canvas（1000x340）+ 触摸/鼠标事件', SHARE.includes('PAD_W = 1000, PAD_H = 340') && SHARE.includes("addEventListener('touchmove', move"));
t('导出合成「水印 + 手写」', SHARE.includes('createPattern(wmTile') && SHARE.includes('drawImage(canvas, 0, 0)'));
t('超限兜底：退回无水印手写图', SHARE.includes('if (img.length > 115000) img = exportPng(false)'));
t('提交体不再携带姓名（仅 role + image_data）',
  SHARE.includes('JSON.stringify({ role: curRole, image_data: img })') && !SHARE.includes('name, image_data'));
t('提交成功刷新页面回显签名', SHARE.includes('location.reload()'));
t('后端签名姓名缺省兜底为角色名', STORE.includes('|| shareRoleLabel(role)'));
t('弹窗打印时隐藏', /@media print\{[^}]*\.sm-modal/.test(SHARE));

console.log(`\n==== v3.35 打印机型文案 / 电子单据响应式 / 全屏水印签名 冒烟：通过 ${pass}/${pass + fail} ====`);
if (fail) process.exit(1);
