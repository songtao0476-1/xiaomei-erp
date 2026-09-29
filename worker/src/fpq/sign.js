// ============================================================================
// 富掌柜接入模块 · 签名串拼装与报文签名 / 验签
// ----------------------------------------------------------------------------
// 富友规则（主规则 default）：
//   1) 取报文中「除 sign 与 reserved* 开头字段以外」的所有字段（含值为空的非必填项），
//   2) 按字段名字典序排序，拼成 k1=v1&k2=v2&...（末尾不加 &），
//   3) 用 GBK 编码该串 → MD5WithRSA 签名（请求用商户私钥，验签用富友公钥）。
//   4) 后续富友新增的 reserved* 字段一律不参与验签，需提前兼容。
//
// ⚠ 无凭据期无法与富友真实报文比对，上述口径里有两处「文档未明确覆盖」的差异点：
//   A. 值为空的字段是否参与签名；B. reserved* 字段是否参与签名。
//   主规则（发出去的请求签名口径）保持既定口径不变；另提供 verifyVariants() 做诊断：
//   验签失败时把「能通过验签的变体名」记入 fpq_logs(kind='sign_diag')，沙箱首轮联调
//   即可反推富友真实口径，再据此改主规则（只需调整 SIGN_VARIANTS 里 default 一项）。
// ============================================================================

import { encodeGbk } from './gbk.js';
import { signMd5WithRsa, verifyMd5WithRsa } from './rsa.js';

/** 签名口径变体表；default 为主规则（请求签名固定用 default） */
export const SIGN_VARIANTS = [
  { name: 'default', excludeEmpty: false, excludeReserved: true },
  { name: 'skip_empty', excludeEmpty: true, excludeReserved: true },
  { name: 'keep_reserved', excludeEmpty: false, excludeReserved: false },
  { name: 'skip_empty+keep_reserved', excludeEmpty: true, excludeReserved: false },
];

/** 判断字段是否参与签名（默认排除 sign 与 reserved* 前缀） */
export function isSignedField(name, opt = {}) {
  const excludeReserved = opt.excludeReserved !== false;
  if (name === 'sign') return false;
  if (excludeReserved && /^reserved/i.test(name)) return false;
  return true;
}

/** 拼装待签原文（字典序，末尾不加 &）；默认口径：含空值字段、排除 reserved* */
export function buildSignSource(params, opt = {}) {
  const excludeEmpty = opt.excludeEmpty === true;
  const keys = Object.keys(params || {})
    .filter(k => isSignedField(k, opt))
    .filter(k => params[k] !== undefined && params[k] !== null)
    .filter(k => !(excludeEmpty && String(params[k]) === ''))
    .sort();
  return keys.map(k => `${k}=${params[k]}`).join('&');
}

/** 对参数对象签名，返回 Base64 签名串 */
export function signParams(params, privKey, opt) {
  const src = buildSignSource(params, opt);
  return signMd5WithRsa(encodeGbk(src), privKey);
}

/** 校验参数对象签名（主规则；用于响应报文 / 异步通知） */
export function verifyParams(params, pubKey) {
  if (!params || !params.sign) return false;
  const src = buildSignSource(params);
  return verifyMd5WithRsa(encodeGbk(src), params.sign, pubKey);
}

/**
 * 诊断用：返回所有能通过验签的变体名（按 SIGN_VARIANTS 顺序，default 在前）
 * 仅用于验签失败时反推富友真实签名口径，不参与业务判定。
 */
export function verifyVariants(params, pubKey) {
  const hit = [];
  if (!params || !params.sign || !pubKey) return hit;
  for (const v of SIGN_VARIANTS) {
    try {
      if (verifyMd5WithRsa(encodeGbk(buildSignSource(params, v)), params.sign, pubKey)) hit.push(v.name);
    } catch (e) { /* 单个变体异常不影响其它变体判定 */ }
  }
  return hit;
}
