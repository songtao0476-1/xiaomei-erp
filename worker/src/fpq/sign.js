// ============================================================================
// 富掌柜接入模块 · 签名串拼装与报文签名 / 验签
// ----------------------------------------------------------------------------
// 富友规则：
//   1) 取报文中「除 sign 与 reserved* 开头字段以外」的所有字段（含值为空的非必填项），
//   2) 按字段名字典序排序，拼成 k1=v1&k2=v2&...（末尾不加 &），
//   3) 用 GBK 编码该串 → MD5WithRSA 签名（请求用商户私钥，验签用富友公钥）。
//   4) 后续富友新增的 reserved* 字段一律不参与验签，需提前兼容。
// ============================================================================

import { encodeGbk } from './gbk.js';
import { signMd5WithRsa, verifyMd5WithRsa } from './rsa.js';

/** 判断字段是否参与签名（排除 sign 与 reserved* 前缀） */
export function isSignedField(name) {
  if (name === 'sign') return false;
  if (/^reserved/i.test(name)) return false;
  return true;
}

/** 拼装待签原文（字典序，含空值字段，末尾不加 &） */
export function buildSignSource(params) {
  const keys = Object.keys(params || {})
    .filter(isSignedField)
    .filter(k => params[k] !== undefined && params[k] !== null)
    .sort();
  return keys.map(k => `${k}=${params[k]}`).join('&');
}

/** 对参数对象签名，返回 Base64 签名串 */
export function signParams(params, privKey) {
  const src = buildSignSource(params);
  return signMd5WithRsa(encodeGbk(src), privKey);
}

/** 校验参数对象签名（用于响应报文 / 异步通知） */
export function verifyParams(params, pubKey) {
  if (!params || !params.sign) return false;
  const src = buildSignSource(params);
  return verifyMd5WithRsa(encodeGbk(src), params.sign, pubKey);
}
