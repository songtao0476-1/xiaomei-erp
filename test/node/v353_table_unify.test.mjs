// v3.53 全站表格统一居中 + 字段全站归一（商品编码 / 商品名称） 验收
// ---------------------------------------------------------------------------
// 需求（首长 2026-09-15）：「居中对齐，编码改成商品编码，物料名称改成商品名称，全部模块都统一字段」
// 拍板范围：① 居中 = 打印单 + 全站表格；② 字段 = 全站归一
// 覆盖四层：
//   ① 居中收口：主样式一条 !important 规则覆盖历史内联 right + .r/.l 类（逐处改 80+ 张表必漏）
//   ② 居中落到三个打印文档（盘点表 / 盘点差异报告 / 销售采购单）与对外分享单据
//   ③ 字段归一：所有「指向商品的列」一律 商品编码 / 商品名称
//   ④ 反例护栏：非商品字段（会计科目编码、往来单位名称）不得被误改
// 运行：node test/node/v353_table_unify.test.mjs
import { readFileSync } from 'node:fs';

const HTML = readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8');
const STORE = readFileSync(new URL('../../worker/src/store.js', import.meta.url), 'utf8');
const SHARE = readFileSync(new URL('../../worker/src/shareRender.js', import.meta.url), 'utf8');

let pass = 0, fail = 0;
function t(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name}${extra ? '  → ' + extra : ''}`); }
}

/* ---------------- ① 居中收口 ---------------- */
console.log('\n【① 全站表格居中 · 收口规则】');
{
  t('主样式存在「全站表格居中」收口规则',
    /table th,table td\{text-align:center!important\}/.test(HTML));
  // 收口必须用 !important —— 各表内联 style="text-align:right" 一大堆，普通声明赢不了内联
  t('收口规则带 !important（否则压不过内联 text-align）',
    /table th,\s*table td\s*\{[^}]*text-align\s*:\s*center\s*!important/.test(HTML));

  // 反证：内联 right 仍然大量存在 —— 说明「靠逐处改」不现实，收口是唯一正确解法
  const inlineRight = (HTML.match(/style="text-align:right/g) || []).length;
  t('内联 text-align:right 仍大量存在（故必须靠收口而非逐处改）', inlineRight >= 50,
    `实测 ${inlineRight} 处`);
}

/* ---------------- ② 三个打印文档 + 分享单据 ---------------- */
console.log('\n【② 打印文档 / 分享单据 居中】');
{
  // 三个打印文档的 th,td 都不得再写 text-align:left
  t('打印文档 th,td 不再写死 text-align:left',
    (HTML.match(/th,td\{[^}]*text-align:left[^}]*\}/g) || []).length === 0,
    JSON.stringify(HTML.match(/th,td\{[^}]*text-align:left[^}]*\}/g)));
  t('三个打印文档的 .c/.r/.l 全部收敛为居中',
    (HTML.match(/\.c,\.r,\.l\{text-align:center\}/g) || []).length === 3,
    String((HTML.match(/\.c,\.r,\.l\{text-align:center\}/g) || []).length));

  t('销售/采购单打印表头 class 恒为 c',
    /const headHtml=tHeads\.map\(h=>`<th class="c">/.test(HTML));
  t('销售/采购单打印表体已无 l/r 类单元格',
    HTML.indexOf('<td class="l">${esc(r[2])}') < 0 &&
    HTML.indexOf('cells.push(`<td class="r">') < 0);
  t('盘点表打印表头 class 恒为 c',
    /stHeads\.map\(h=>`<th class="c">/.test(HTML) &&
    HTML.indexOf("(i===0||i===3||i===8)?'c'") < 0);
  t('盘点差异报告表头 class 恒为 c',
    /const shHeadCls=\(\)=>'c';/.test(HTML) && /shHeads\.map\(h=>`<th class="\$\{shHeadCls\(h\)\}"/.test(HTML));
  t('盘点表打印表体已无 l/r 类单元格',
    HTML.indexOf('<td class="l">${esc(r[k++])}') < 0 &&
    !/cells\.push\(`<td class="r">\$\{esc\(r\[k\+\+\]\)\}/.test(HTML));
  // 盘点表打印（库 存 盘 点 差 异 报 告）：表头与表体都必须恒 'c'
  t("盘点表打印表体行恒 'c'（已无 l/r 混排）",
    /stData\.map\(r=>`<tr><td class="c">/.test(HTML) &&
    HTML.indexOf('<td class="l">${esc(r[2])}') < 0);
  // 物料卡是独立 iframe 文档，主样式收口管不到 → 必须在 mcardCSS 内单独居中
  // ⚠ 该 CSS 含 ${px(...)} 模板插值，`[^}]*` 会被插值的 `}` 截断，故取定长切片判读
  const sliceRule = (sel, n = 220) => {
    const i = HTML.indexOf(sel);
    return i < 0 ? '' : HTML.slice(i, i + n);
  };
  const dtRule = sliceRule('.dt th,.dt td{');
  const dtRRule = sliceRule('.dt .r{');
  t('物料卡数据表（.dt）居中（iframe 内收口管不到）',
    dtRule.includes('text-align:center') && dtRRule.includes('text-align:center'),
    JSON.stringify([dtRule.slice(0, 90), dtRRule.slice(0, 90)]));
  t('物料卡 KV 字段区仍左对齐（那是字段区不是数据表）',
    sliceRule('.kv th{').includes('text-align:left'));

  t('对外分享单据表格居中',
    /th,td\{[^}]*text-align:center[^}]*\}/.test(SHARE));
  t('对外分享单据 .c/.r 统一居中', /\.c,\.r\{text-align:center\}/.test(SHARE));
}

/* ---------------- ③ 字段全站归一 ---------------- */
console.log('\n【③ 字段归一：商品编码 / 商品名称】');
{
  t('打印单表体列名 = 序号/商品编码/商品名称',
    /const tHeads=\['序号','商品编码','商品名称'/.test(HTML));
  t('盘点表列名首列 = 商品编码', /const stHeads=\['#','商品编码','商品名称'/.test(HTML));
  t('盘点差异报告列名 = 商品编码', /showCode\?\['商品编码'\]:\[\]/.test(HTML));

  // 裸「编码」表头只允许留在会计科目语境（科目编码 ≠ 商品编码）
  const bareCode = [...HTML.matchAll(/<th[^>]*>编码<\/th>/g)]
    .map(m => HTML.slice(Math.max(0, m.index - 60), m.index + 170) + m[0])
    .filter(ctx => !/科目|项目|余额|明细账|acct|category/.test(ctx));
  t('裸「编码」表头仅存在于会计科目语境', bareCode.length === 0,
    JSON.stringify(bareCode.slice(0, 3)));
  for (const bad of ['<th>商品</th>', '<th>配件</th>', '<th>SKU</th>', '<th>编码/SKU</th>',
                     '<th>SKU/编码</th>', '<th>替代件名称</th>', '<th>压货商品</th>']) {
    const n = (HTML.match(new RegExp(bad.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) || []).length;
    t(`旧表头 ${bad} 已清零`, n === 0, `残留 ${n} 处`);
  }
  t('「物料名称」一词已从实现中消失',
    (HTML.match(/物料名称/g) || []).length === 1 &&   // 仅剩 v3.53 说明注释里的「原『编码 / 物料名称』已废」
    /原「编码 \/ 物料名称」已废/.test(HTML),
    String((HTML.match(/物料名称/g) || []).length));

  // 遍历所有 <th>：凡指向商品的列，只允许白名单词
  // 白名单 = 指向单件商品的列名 + 两个「聚合指标名」（v3.7x 新增，不是商品列，勿无差别改名）：
  //   商品种类 = 一张配货单里有几种商品；商品明细 = 单据摘要文本，二者都不是「商品名称」列。
  const ALLOW = new Set(['商品名称', '商品编码', '商品规格', '规格 / 机型型号', '规格', '单位', '序号',
                         '商品种类', '商品明细']);
  const seen = new Set();
  const bad = [];
  for (const m of HTML.matchAll(/<th[^>]*>([^<]{1,20})<\/th>/g)) {
    const lab = m[1].trim();
    seen.add(lab);
    // 精确等于商品名词、或以「商品」开头的表头，必须在白名单里
    if (lab === '商品' || lab === '配件' || lab.startsWith('商品')) {
      if (!ALLOW.has(lab)) bad.push(lab);
    }
  }
  t('所有以「商品」开头的表头都落在归一白名单内', bad.length === 0, JSON.stringify(bad));

  // 覆盖广度：归一后的词必须真的出现在多处（不是只改了打印单那一处）
  const nameCnt = (HTML.match(/商品名称/g) || []).length;
  const codeCnt = (HTML.match(/商品编码/g) || []).length;
  t('「商品名称」覆盖 ≥ 40 处（全站铺开）', nameCnt >= 40, String(nameCnt));
  t('「商品编码」覆盖 ≥ 25 处（全站铺开）', codeCnt >= 25, String(codeCnt));

  // 导出 / 分享口径同步
  t('后端导出表头：采购单明细列 = 商品名称',
    /headers=\['采购单号','日期','供应商','仓库','状态','商品名称','商品编码'/.test(STORE));
  t('后端导出表头：销售单明细列 = 商品名称',
    /headers=\['销售单号','日期','客户','仓库','状态','商品名称','商品编码'/.test(STORE));
  t('对外分享单据列名 = 商品编码 / 商品名称',
    /<th>商品名称<\/th>/.test(SHARE) && /商品编码<\/th>/.test(SHARE));
}

/* ---------------- ④ 反例护栏：非商品字段不得被误改 ---------------- */
console.log('\n【④ 反例护栏：非商品字段保持原样】');
{
  t('会计科目表仍是「编码」（科目编码 ≠ 商品编码）',
    (HTML.match(/<th[^>]*>编码<\/th>/g) || []).length >= 4 &&
    /科目编码 \*/.test(HTML) && /<th>科目名称<\/th>/.test(HTML));
  t('往来单位表仍是「名称」（客户/供应商名 ≠ 商品名称）',
    /<th>名称<\/th>/.test(HTML));
  t('提成报表的「配件」指标未被误改（指标名不是商品列）',
    /配件提成/.test(HTML) && /配件毛利×%/.test(HTML));
  t('机型表的「适配配件」计数列未被误改', /适配配件<\/th>/.test(HTML));
}

console.log(`\n===== v3.53 表格统一居中 + 字段归一：通过 ${pass} / 失败 ${fail} =====`);
if (fail) process.exit(1);
