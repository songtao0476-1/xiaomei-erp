// ============================================================================
// 富掌柜接入模块 · XML 报文构建 / 解析（纯 JS，不依赖 DOMParser）
// ----------------------------------------------------------------------------
// Workers 无 DOMParser / XMLSerializer，且富友报文是「一层平铺」的简单结构，
// 因此按 <tag>value</tag> 正则解析即可，同时处理 CDATA 与实体反转义。
// ============================================================================

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** XML 实体反转义 */
export function unescapeXml(s) {
  return String(s == null ? '' : s).replace(/&(#x?[0-9a-fA-F]+|amp|lt|gt|quot|apos);/g, (m, e) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : m;
    }
    return ENT[e] !== undefined ? ENT[e] : m;
  });
}

/** XML 实体转义（用于构建报文） */
export function escapeXml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

/**
 * 构建富友 XML 报文：<xml><k1>v1</k1><k2>v2</k2></xml>
 * 值统一做实体转义（避免 goods_detail 等含 & < 破坏报文）。
 */
export function buildXml(obj) {
  let body = '';
  for (const k of Object.keys(obj || {})) {
    const v = obj[k];
    if (v === undefined || v === null) continue;
    body += `<${k}>${escapeXml(v)}</${k}>`;
  }
  return `<xml>${body}</xml>`;
}

/**
 * 解析富友 XML 报文 → 扁平对象。
 * 兼容：<?xml ...?> 声明、CDATA、自闭合空标签、属性（忽略）、标签名大小写敏感保留。
 */
export function parseXml(str) {
  const out = {};
  if (!str) return out;
  let s = String(str).replace(/^\uFEFF/, '').replace(/<\?xml[\s\S]*?\?>/gi, '');
  // 去掉最外层 <xml> / <XML>（保留内部）
  const rootMatch = s.match(/^\s*<([A-Za-z_][\w.-]*)[^>]*>([\s\S]*)<\/\1>\s*$/);
  if (rootMatch) s = rootMatch[2];
  const re = /<([A-Za-z_][\w.-]*)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/g;
  let m;
  while ((m = re.exec(s)) !== null) {
    const key = m[1];
    let val = m[2];
    const cd = val.match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/);
    val = cd ? cd[1] : unescapeXml(val);
    out[key] = val;
  }
  // 自闭合标签 <k/> → 空串（富友一般不会用，兜底）
  const reEmpty = /<([A-Za-z_][\w.-]*)(?:\s[^>]*)?\/>/g;
  while ((m = reEmpty.exec(s)) !== null) {
    if (out[m[1]] === undefined) out[m[1]] = '';
  }
  return out;
}
