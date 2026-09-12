// v3.30 前端冒烟：单据隐藏单价、物料卡/标签/货位打印预览确认、对账二维码复制链接、分享二维码下载、分享页打印按钮
import { readFileSync } from 'node:fs';
const HTML = readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8');
const SHARE = readFileSync(new URL('../../worker/src/shareRender.js', import.meta.url), 'utf8');
let pass = 0, fail = 0;
const t = (n, c, extra = '') => { if (c) { pass++; console.log(`  OK ${n}`); } else { fail++; console.log(`  FAIL ${n} ${extra}`); } };

// 1) 单据表头/表体 showPrice 生效
t('单据表头单价列按 showPrice 条件渲染',
  HTML.includes("${showPrice?`<th class=\"c\" style=\"width:72px\">单价</th>`:''}"),
  '表头缺少 showPrice 条件');
t('单据表体单价单元格按 showPrice 条件渲染',
  HTML.includes("${showPrice?`<td class=\"c\">${Number(it.price).toFixed(2)}</td>`:''}"),
  '表体缺少 showPrice 条件');
t('showPrice 默认保持显示（false 才隐藏）',
  HTML.includes('const showPrice=cfg.showPrice!==false;'),
  '缺少 showPrice 默认值定义');

// 2) 物料卡打印预览确认
// v3.39 重构收敛：物料卡打印由 openDocPrintPreview 升级为专用「出纸尺寸 + 真实预览」弹窗
// （物料卡入口 openMcardPrint → renderMcardPrintModal → mcardPrintNow），同属打印前预览确认，能力等价且更强。
t('物料卡打印具备预览确认（v3.39 专用尺寸预览弹窗）',
  HTML.includes('function renderMcardPrintModal()')
  && HTML.includes('onclick="openMcardPrint(${p.id})"')
  && HTML.includes('onclick="mcardPrintNow()"'),
  '物料卡未启用打印预览');
// 3) 标签打印预览确认（selected+all）
t('选中标签打印走预览',
  HTML.includes("openDocPrintPreview(buildProductLabelDoc(items,labelOpt('product')),'物料标签','label',0);"),
  '选中标签未启用预览');
const labelPreviewCount = (HTML.match(/openDocPrintPreview\(buildProductLabelDoc\(items,labelOpt\('product'\)\),'物料标签','label',0\);/g)||[]).length;
t('标签 selected/all 两处均启用预览', labelPreviewCount===2, `预览处数=${labelPreviewCount}`);
// 4) 货位打印预览确认
t('货位打印走预览',
  HTML.includes("openDocPrintPreview(buildRackLabelDoc(rows,labelOpt('rack')),'货位标签','rack',0);"),
  '货位标签未启用预览');

// 5) 对账二维码弹窗复制链接
t('对账二维码弹窗含复制链接按钮',
  HTML.includes('onclick="copyPpQrUrl()"'),
  '缺少复制链接按钮');
t('copyPpQrUrl 函数已定义',
  /function copyPpQrUrl\(\)\{/.test(HTML),
  '缺少 copyPpQrUrl');

// 6) 分享弹窗二维码下载
t('分享弹窗含下载二维码按钮',
  HTML.includes('onclick="downloadShareQr()"'),
  '缺少下载二维码按钮');
t('downloadShareQr 函数已定义',
  /function downloadShareQr\(\)\{/.test(HTML),
  '缺少 downloadShareQr');

// 7) 客户侧分享页打印按钮与打印样式
t('shareRender 含打印按钮',
  SHARE.includes('window.print()') && SHARE.includes('🖨 打印本单 / 存为 PDF'),
  'shareRender 缺少打印按钮');
t('shareRender 含打印隐藏样式',
  /@media print\{[^}]*\.act-bar[^}]*display:none/.test(SHARE),
  'shareRender 缺少 @media print 样式');

console.log(`\nresult: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
