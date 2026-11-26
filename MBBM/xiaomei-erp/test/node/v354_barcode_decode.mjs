/**
 * v3.54 摄像头扫码 · 解码链真实验证
 * ----------------------------------------------------------------------------
 * 这是本版最关键的一条用例：不做「函数存在性」断言，而是**真解码**。
 *
 * 链路 = web/index.html 里那套 code128Modules（物料卡 / 标签实际打印用的编码器）
 *        → 渲染成位图 → 交给 web/vendor/zxing.min.js（摄像头扫到的画面走的同一个解码器）
 *        → 断言解出的文本与原文一字不差。
 *
 * 为什么必须这么测：条码是「读错一个字符 = 发错货」的东西。
 * 只断言 "ZXing 加载成功" 毫无意义 —— 编码表抄错、静区不足、模块宽算错，
 * 任何一处都会让现场扫码枪/摄像头读到错码，而单元测试若不解码就全都发现不了。
 *
 * 覆盖：Code128-C 长数字（物料编码主场景）/ Code128-B 短码与混合码 /
 *       二维码 / 静区不足负例 / 低分辨率负例 / 模糊+噪声鲁棒性。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const require = createRequire(import.meta.url);

// —— 断言小工具 ——
let pass = 0, fail = 0;
const bad = [];
function t(name, ok, extra = '') {
  if (ok) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; bad.push(name); console.log(`  ❌ ${name}${extra ? '  → ' + extra : ''}`); }
}
function section(s) { console.log(`\n—— ${s} ——`); }

// —— 取被测对象 ——
const { code128Modules, C128_PATTERNS } = await import(path.join(ROOT, 'temp/code128.mjs'));
const ZX = require(path.join(ROOT, 'web/vendor/zxing.min.js'));
const zxPath = path.join(ROOT, 'web/vendor/zxing.min.js');

section('0. 自托管解码库本体');
t('web/vendor/zxing.min.js 存在', fs.existsSync(zxPath));
const libSize = fs.statSync(zxPath).size;
t('解码库体积合理（< 600KB）', libSize > 50_000 && libSize < 600_000, `${libSize} B`);
t('UMD 导出 BrowserMultiFormatReader', typeof ZX.BrowserMultiFormatReader === 'function');
t('UMD 导出低层 MultiFormatReader', typeof ZX.MultiFormatReader === 'function');
t('支持 Code128（一维码主场景）', ZX.BarcodeFormat.CODE_128 != null);
t('支持 QR_CODE', ZX.BarcodeFormat.QR_CODE != null);
// 0..105 共 106 项；106（Stop）在编码器里是硬编码的 [2,3,3,1,1,1,2]，故不需要表项
t('C128_PATTERNS 表完整（106 项：0..105）', Array.isArray(C128_PATTERNS) && C128_PATTERNS.length === 106,
  `实际 ${C128_PATTERNS.length}`);

// —— 渲染：模块序列 → 灰度位图 ——
// 🔴 关键坑：ZXing 的 RGBLuminanceSource 按 BYTES_PER_ELEMENT 分派 ——
//    传 Int32Array(4字节) 会把每个元素当 0xRRGGBB 再算灰度；
//    传 Uint8ClampedArray(1字节) 则「已假定就是灰度」，每元素即一个像素。
//    若把 RGBA 交错的 Uint8ClampedArray 直接喂进去，宽高就对不上，表现为「什么都解不出」
//    （连标准二维码也解不出），极易误判成条码生成有问题。故这里统一走灰度数组。
/**
 * @param {number[]} mods 模块宽序列（黑/白交替，从黑开始）
 * @param {object} o { modulePx, height, quiet }
 * @returns {{lum:Uint8ClampedArray,w:number,h:number}} 灰度：0=黑 255=白
 */
function renderModules(mods, o = {}) {
  const mw = o.modulePx || 3, H = o.height || 80, quiet = o.quiet == null ? 10 : o.quiet;
  const total = mods.reduce((a, b) => a + b, 0);
  const w = (total + quiet * 2) * mw;
  const lum = new Uint8ClampedArray(w * H).fill(255);
  let px = quiet * mw, on = true;
  for (const m of mods) {
    if (on) {
      for (let y = 0; y < H; y++) {
        const row = y * w;
        for (let x = px; x < px + m * mw; x++) lum[row + x] = 0;
      }
    }
    px += m * mw; on = !on;
  }
  return { lum, w, h: H };
}

/** 用与组件同一套解码器解一次（灰度入参，与前端组件口径一致） */
function decodeGray({ lum, w, h }, formats = [ZX.BarcodeFormat.CODE_128, ZX.BarcodeFormat.CODE_39, ZX.BarcodeFormat.EAN_13, ZX.BarcodeFormat.QR_CODE]) {
  const hints = new Map();
  hints.set(ZX.DecodeHintType.POSSIBLE_FORMATS, formats);
  hints.set(ZX.DecodeHintType.TRY_HARDER, true);
  const reader = new ZX.MultiFormatReader();
  reader.setHints(hints);
  const src = new ZX.RGBLuminanceSource(lum, w, h);
  const bmp = new ZX.BinaryBitmap(new ZX.HybridBinarizer(src));
  try {
    return { text: reader.decode(bmp).getText() };
  } catch (e) {
    return { text: null, err: String((e && e.name) || e) };
  }
}

/** 在灰度位图上叠加「手机拍摄感」：模糊 + 噪点 + 亮度偏移 + 缩放 */
function degrade({ lum, w, h }, { blur = 0, noise = 0, scale = 1, bright = 0 } = {}) {
  let src = lum, sw = w, sh = h;
  if (blur > 0) {
    const out = new Uint8ClampedArray(src.length);
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        let acc = 0, n = 0;
        for (let dy = -blur; dy <= blur; dy++) {
          for (let dx = -blur; dx <= blur; dx++) {
            const yy = y + dy, xx = x + dx;
            if (yy < 0 || yy >= sh || xx < 0 || xx >= sw) continue;
            acc += src[yy * sw + xx]; n++;
          }
        }
        out[y * sw + x] = acc / n;
      }
    }
    src = out;
  }
  if (noise > 0) {
    const out = new Uint8ClampedArray(src);
    for (let i = 0; i < out.length; i++) out[i] = src[i] + (Math.random() * 2 - 1) * noise;
    src = out;
  }
  if (bright !== 0) {
    const out = new Uint8ClampedArray(src);
    for (let i = 0; i < out.length; i++) out[i] = src[i] + bright;
    src = out;
  }
  if (scale !== 1) {
    const dw = Math.max(1, Math.round(sw * scale)), dh = Math.max(1, Math.round(sh * scale));
    const out = new Uint8ClampedArray(dw * dh);
    for (let y = 0; y < dh; y++) {
      const sy = Math.min(sh - 1, (y / scale) | 0);
      for (let x = 0; x < dw; x++) {
        const sx = Math.min(sw - 1, (x / scale) | 0);
        out[y * dw + x] = src[sy * sw + sx];
      }
    }
    src = out; sw = dw; sh = dh;
  }
  return { lum: src, w: sw, h: sh };
}

section('1. 一维码真解码（工程自家编码器 → ZXing）');
const codes = [
  { txt: '1031002785', why: '物料编码（10 位纯数字 → 走 Code128-C 分段）' },
  { txt: '10310027', why: '8 位纯数字（Code128-C 边界下限）' },
  { txt: '10000001', why: '8 位纯数字' },
  { txt: 'SN001', why: '短码（走 Code128-B）' },
  { txt: 'AV13X1155Li', why: '型号混合大小写（Code128-B）' },
  { txt: 'MBBM-ERP-2026', why: '含连字符' },
];
for (const c of codes) {
  const mods = code128Modules(c.txt);
  t(`编码器可出码 ${c.txt}（${c.why}）`, !!mods && mods.length > 20, mods ? `${mods.length} 模块` : 'null');
  if (!mods) continue;
  const r = decodeGray(renderModules(mods, { modulePx: 3, height: 80, quiet: 10 }));
  t(`真解码还原 ${c.txt}`, r.text === c.txt, r.text == null ? `解码失败(${r.err})` : `解出「${r.text}」`);
}

section('2. 奇数位数字（Code128-C 切 B 收尾）');
const odd = '10310027851'; // 11 位 → C 段 + 切 B 尾
const modsOdd = code128Modules(odd);
t('编码器可出码（奇数位）', !!modsOdd);
{
  const r = decodeGray(renderModules(modsOdd, { modulePx: 3, height: 80, quiet: 10 }));
  t(`真解码还原 ${odd}`, r.text === odd, r.text == null ? `解码失败(${r.err})` : `解出「${r.text}」`);
}

section('3. 二维码真解码（qrcode.js 出码 → ZXing 解回）');
{
  const qrcode = require(path.join(ROOT, 'web/qrcode.js'));
  const payload = 'ERP-P-1031002785';
  const qr = qrcode(0, 'M');
  qr.addData(payload); qr.make();
  const n = qr.getModuleCount(), cell = 4, margin = 4;
  const size = n * cell + margin * 2;
  const lum = new Uint8ClampedArray(size * size).fill(255);
  for (let r0 = 0; r0 < n; r0++) {
    for (let c0 = 0; c0 < n; c0++) {
      if (!qr.isDark(r0, c0)) continue;
      for (let y = r0 * cell + margin; y < (r0 + 1) * cell + margin; y++) {
        for (let x = c0 * cell + margin; x < (c0 + 1) * cell + margin; x++) lum[y * size + x] = 0;
      }
    }
  }
  const r = decodeGray({ lum, w: size, h: size }, [ZX.BarcodeFormat.QR_CODE]);
  t('真解码还原二维码内容', r.text === payload, r.text == null ? `解码失败(${r.err})` : `解出「${r.text}」`);
}

section('4. 手机拍摄条件鲁棒性（模糊 / 噪点 / 缩放 / 偏亮偏暗）');
{
  const txt = '1031002785';
  const base = renderModules(code128Modules(txt), { modulePx: 4, height: 100, quiet: 10 });
  const cases = [
    { name: '轻微模糊（半径 1）', opt: { blur: 1 } },
    { name: '高斯噪点 ±12', opt: { noise: 12 } },
    { name: '缩放到 70%', opt: { scale: 0.7 } },
    { name: '缩放到 50%（远距离）', opt: { scale: 0.5 } },
    { name: '整体偏暗 -40', opt: { bright: -40 } },
    { name: '整体偏亮 +40', opt: { bright: 40 } },
    { name: '模糊1 + 噪点10 + 缩放0.8（组合）', opt: { blur: 1, noise: 10, scale: 0.8 } },
  ];
  for (const c of cases) {
    const r = decodeGray(degrade(base, c.opt));
    t(`扛得住 ${c.name}`, r.text === txt, r.text == null ? `解码失败(${r.err})` : `解出「${r.text}」`);
  }

  // —— 模块宽度决定抗模糊能力（这条是 UI 上「请靠近些 / 放大取景框」提示的理论依据）——
  // 同一张条码，模块宽 4px 时半径 2 的模糊仍不可解，模块宽 8px 时同样的模糊即可解。
  // 说明现场扫不出不是「码不对」，而是「像素太少」——放大取景（或调大打印模块宽）才有用。
  const wide = renderModules(code128Modules(txt), { modulePx: 8, height: 160, quiet: 10 });
  const rWide = decodeGray(degrade(wide, { blur: 2 }));
  t('模块宽 8px 时扛得住半径 2 模糊（印证「放大取景」有效）', rWide.text === txt,
    rWide.text == null ? `解码失败(${rWide.err})` : `解出「${rWide.text}」`);

  const thin = renderModules(code128Modules(txt), { modulePx: 1, height: 40, quiet: 10 });
  const rThin = decodeGray(degrade(thin, { blur: 1 }));
  t('模块宽 1px 时半径 1 模糊即失败（像素不足是硬约束）', rThin.text !== txt,
    rThin.text == null ? '如预期失败' : `竟然解出了「${rThin.text}」`);
}

section('5. 负例：这些应当解不出（防假阳性）');
{
  const txt = '1031002785';
  // 条码被裁掉右侧 35%：真实场景 = 取景框只框到半截码。必须解不出。
  // （不用「静区=0」当负例：ZXing 二值化会在图像边界外自行 padding，静区=0 仍可能解出，那样断言就恒真了）
  const full = renderModules(code128Modules(txt), { modulePx: 3, height: 80, quiet: 10 });
  const cutW = Math.round(full.w * 0.65);
  const cut = { lum: full.lum.subarray(0, cutW * full.h), w: cutW, h: full.h };
  const r1 = decodeGray(cut);
  t('条码被截断 35% 时解不出（负例有效，非恒真）', r1.text !== txt,
    r1.text == null ? '如预期解不出' : `竟然解出了「${r1.text}」`);

  // 纯白图不应解出任何内容
  const blank = { lum: new Uint8ClampedArray(300 * 100).fill(255), w: 300, h: 100 };
  const r2 = decodeGray(blank);
  t('纯白图不产生假码', r2.text == null, r2.text ? `假阳性「${r2.text}」` : '如预期无结果');

  // 纯噪点图不应解出内容
  const noiseImg = { lum: new Uint8ClampedArray(400 * 120), w: 400, h: 120 };
  for (let i = 0; i < noiseImg.lum.length; i++) noiseImg.lum[i] = Math.random() * 255;
  const r3 = decodeGray(noiseImg);
  t('纯噪点图不产生假码', r3.text == null, r3.text ? `假阳性「${r3.text}」` : '如预期无结果');
}

section('6. 前端接入面（组件与落点都必须真实存在）');
{
  const html = fs.readFileSync(path.join(ROOT, 'web/index.html'), 'utf8');
  t('定义 openScan 组件', /function\s+openScan\s*\(/.test(html));
  t('定义 closeScan 停流函数', /function\s+closeScan\s*\(/.test(html));
  t('定义 ensureScanLib 懒加载', /function\s+ensureScanLib\s*\(/.test(html));
  t('解码库走自托管路径（禁 CDN）', html.includes('/vendor/zxing.min.js') && !/zxing[^"']*cdn\./i.test(html),
    '不允许出现外部 CDN 引用');
  t('引用原生 BarcodeDetector 作首选解码', html.includes('BarcodeDetector'));
  t('首选环境后置摄像头', /facingMode[^}]*environment/.test(html));
  t('开单扫码条挂上摄像头入口', /openScanForOrder\s*\(/.test(html));
  t('复用既有 oiScanInput 落点（不重复实现业务）', /oiScanInput\s*\(/.test(html));
  t('有摄像头权限被拒的降级提示', html.includes('NotAllowedError'));
  t('有非 HTTPS 场景的降级提示', /isSecureContext|https:/.test(html));
  t('关闭时释放摄像头轨道（stop）', /getTracks\(\)[\s\S]{0,60}stop\(\)/.test(html));
}

console.log(`\n=========== v354 条码解码：${pass} 通过 / ${fail} 失败 ===========`);
if (fail) { console.log('失败项：\n  - ' + bad.join('\n  - ')); process.exit(1); }
