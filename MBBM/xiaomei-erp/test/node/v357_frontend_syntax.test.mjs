// v3.57 前端内联脚本语法护栏（防回归）
// 背景：web/index.html 曾出现「模板串内多余反引号」导致 value 块出现 SyntaxError，
//       浏览器整块 script 拒绝执行（开单弹窗、扫码等一连串功能静默失效），
//       而 node --test 基线当时并不覆盖这一点。
// 本测试把该检查纳入 node --test：逐个内联 <script> 块做语法编译校验（不执行）。
// 运行： node --test test/node/   或   node test/node/v357_frontend_syntax.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TARGETS = [
  ['web/index.html', /<script([^>]*)>([\s\S]*?)<\/script>/g],
  ['web/_worker.js', null],
];

test('web/index.html 内联 script 块全部可编译（防模板串边界错位）', () => {
  const html = readFileSync(ROOT + 'web/index.html', 'utf8');
  const blocks = [];
  for (const m of html.matchAll(TARGETS[0][1])) {
    if (/src=/.test(m[1])) continue;
    if (!m[2].trim()) continue;
    blocks.push({ line: html.slice(0, m.index).split('\n').length + 1, body: m[2] });
  }
  assert.ok(blocks.length >= 15, `内联 script 块数量异常：${blocks.length}`);
  const broken = [];
  for (const b of blocks) {
    try {
      new vm.Script(b.body, { filename: `index.html:${b.line}` });
    } catch (e) {
      broken.push(`html:${b.line} → ${e.message}`);
    }
  }
  assert.deepEqual(broken, [], '存在无法编译的内联脚本块：\n' + broken.join('\n'));
});

test('web/index.html 内联脚本不存在「行首反引号包裹整行 HTML」的可疑边界', () => {
  const html = readFileSync(ROOT + 'web/index.html', 'utf8');
  const suspicious = [];
  html.split('\n').forEach((l, i) => {
    const t = l.trim();
    // 模板串正文里出现成对的整行反引号，多数是误插入的边界 => 会提前截断外层模板串
    if (t.startsWith('`') && t.endsWith('`') && t.length > 2 && t.includes('<')) {
      suspicious.push(`html:${i + 1} ${t.slice(0, 80)}`);
    }
  });
  assert.deepEqual(suspicious, [], '疑似多余的模板串边界：\n' + suspicious.join('\n'));
});

test('web/index.html 内联事件引用的自定义函数均有定义（防按钮点了没反应）', () => {
  const html = readFileSync(ROOT + 'web/index.html', 'utf8');
  const bodies = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)]
    .filter((m) => !/src=/.test(m[1])).map((m) => m[2]).join('\n');
  const defs = new Set();
  const add = (re) => { for (const m of bodies.matchAll(re)) defs.add(m[1]); };
  add(/\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g);
  add(/\bwindow\.([A-Za-z_$][\w$]*)\s*=/g);
  add(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*[^;\n]*?=>/g);
  add(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*[\w$.]+\s*\(/g);
  add(/^\s*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/gm);
  add(/^\s*([A-Za-z_$][\w$]*)\s*:\s*(?:async\s*)?(?:function|\()/gm);

  // 原生 / 成员方法调用：出现在事件表达式里属正常，不计入
  const NATIVE = new Set(['stopPropagation', 'preventDefault', 'Number', 'String', 'Boolean', 'Array',
    'Object', 'Set', 'Map', 'JSON', 'stringify', 'parse', 'replace', 'trim', 'slice', 'split',
    'join', 'forEach', 'map', 'filter', 'then', 'catch', 'finally', 'getElementById', 'querySelector',
    'alert', 'confirm', 'prompt', 'open', 'close', 'print', 'focus', 'blur', 'select', 'setTimeout',
    'setInterval', 'encodeURIComponent', 'decodeURIComponent', 'parseInt', 'parseFloat', 'isNaN', 'toFixed', 'push',
    // v3.80：内置构造器/对象（内联事件里出现 `new Date(...)` 属正常）
    'Date', 'Math', 'RegExp', 'Promise']);

  const refs = new Map();
  for (const m of html.matchAll(/on(?:click|change|input|keyup|keydown|submit|blur|focus|dblclick|mouseenter|mouseleave|load|error)\s*=\s*"([^"]+)"/g)) {
    // v3.80：只认「独立函数调用」——前面带 `.` 的是成员方法（Math.floor / this.getAttribute /
    // arr.splice / new Date().getTime），不是本项目需定义的自定义函数，旧正则把它们全误报成未定义。
    // 负向后顾同时排除标识符字符，避免把 `obj.fn(` 的 fn 抽出来。
    for (const f of m[1].matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(/g)) refs.set(f[1], (refs.get(f[1]) || 0) + 1);
  }
  const missing = [...refs.keys()].filter((k) => !defs.has(k) && !NATIVE.has(k)).sort((a, b) => refs.get(b) - refs.get(a));
  assert.deepEqual(missing, [], '内联事件引用了未定义函数（多为误删函数导致按钮/输入框静默失效）：' + missing.join(', '));
});

test('weapp 各页面 js/wxml 结构完好（标签配对 + 事件已定义）', async () => {
  const { readdirSync, statSync } = await import('node:fs');
  const { join } = await import('node:path');
  const WEAPP = join(ROOT, 'weapp');
  const VOID = new Set(['input', 'image', 'import', 'include', 'wxs', 'br']);
  const dirs = readdirSync(join(WEAPP, 'pages')).filter((d) => statSync(join(WEAPP, 'pages', d)).isDirectory());
  const errs = [];
  for (const dir of dirs) {
    let xml, js;
    try { xml = readFileSync(join(WEAPP, 'pages', dir, `${dir}.wxml`), 'utf8'); } catch { continue; }
    // v3.88：共享明细行编辑器 utils/tradeCreate.js 的方法经 Object.assign 并入 Page，
    // 故 wxml 事件处理器可能定义在共享模块；一并纳入校验。
    js = readFileSync(join(WEAPP, 'pages', dir, `${dir}.js`), 'utf8')
      + '\n' + readFileSync(join(WEAPP, 'utils/tradeCreate.js'), 'utf8');
    const stack = [];
    for (const m of xml.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*?)(\/?)>/g)) {
      const [, close, tag, , selfClose] = m;
      if (close) { const top = stack.pop(); if (top !== tag) errs.push(`${dir}: </${tag}> vs <${top}>`); }
      else if (!selfClose && !VOID.has(tag)) stack.push(tag);
    }
    if (stack.length) errs.push(`${dir}: 未闭合 ${stack.join(',')}`);
    for (const m of xml.matchAll(/(?:bind|catch)[a-zA-Z]*\s*=\s*"([^"{}]+)"/g)) {
      const fn = m[1].trim();
      if (!new RegExp(`(?<!["'\\w])${fn}\\s*\\(`).test(js)) errs.push(`${dir}: 缺少处理器 ${fn}()`);
    }
  }
  assert.deepEqual(errs, [], errs.join('\n'));
});
