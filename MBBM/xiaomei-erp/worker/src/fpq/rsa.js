// ============================================================================
// 富掌柜接入模块 · RSA 签名 / 验签（纯 JS，MD5WithRSA / PKCS#1 v1.5 / 1024bit）
// ----------------------------------------------------------------------------
// 富友开放平台要求：请求报文用商户私钥签名、响应与异步通知用富友公钥验签，
// 算法 MD5WithRSA（即 PKCS#1 v1.5 + MD5 DigestInfo），密钥 1024bit，结果 Base64。
// Workers 无 Node crypto（crypto.createSign）且 Web Crypto 无法导入 RSA 私钥做
// 私钥运算，故此处自带 DER 解析 + BigInt 模幂实现。
// 依赖：md5.js（摘要）、gbk.js（调用方负责把待签串编成 GBK 字节）
// ============================================================================

import { md5Bytes } from './md5.js';

// MD5 的 DigestInfo（RFC 3447 A.2.4）：3020300c06082a864886f70d020505000410
const MD5_DIGEST_INFO = new Uint8Array([
  0x30, 0x20, 0x30, 0x0c, 0x06, 0x08, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x02, 0x05, 0x05, 0x00, 0x04, 0x10,
]);

// ---------------------------------------------------------------- Base64 工具

export function b64ToBytes(b64) {
  const s = String(b64 || '').replace(/[\s\r\n]+/g, '');
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToB64(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** 归一化密钥：去 PEM 头尾与空白，返回纯 Base64 */
export function normalizeKeyPem(pem) {
  return String(pem || '')
    .replace(/-----BEGIN [^-]+-----/g, '')
    .replace(/-----END [^-]+-----/g, '')
    .replace(/[\s\r\n]+/g, '');
}

// ---------------------------------------------------------------- DER 解析

function readTLV(b, pos) {
  const tag = b[pos];
  let len = b[pos + 1];
  let p = pos + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    len = 0;
    for (let i = 0; i < n; i++) len = (len << 8) | b[p + i];
    p += n;
  }
  return { tag, start: p, len, end: p + len };
}

function walkTlv(b, start, end) {
  const list = [];
  let p = start;
  while (p < end) {
    const t = readTLV(b, p);
    list.push(t);
    p = t.end;
  }
  return list;
}

function bytesToBigInt(b, start, end) {
  let h = '';
  for (let i = start; i < end; i++) h += b[i].toString(16).padStart(2, '0');
  return h ? BigInt('0x' + h) : 0n;
}

function i2osp(x, len) {
  const out = new Uint8Array(len);
  let v = x;
  for (let i = len - 1; i >= 0; i--) { out[i] = Number(v & 0xffn); v >>= 8n; }
  return out;
}

function keySize(n) { return (n.toString(2).length + 7) >> 3; }

// ---------------------------------------------------------------- 密钥解析

function rsaPrivateFromPkcs1(der, top) {
  const ints = walkTlv(der, top.start, top.end);
  if (ints.length < 4) throw new Error('bad_rsa_private_key');
  const n = bytesToBigInt(der, ints[1].start, ints[1].end);
  const e = bytesToBigInt(der, ints[2].start, ints[2].end);
  const d = bytesToBigInt(der, ints[3].start, ints[3].end);
  return { n, e, d, size: keySize(n) };
}

/**
 * 解析商户私钥（支持 PKCS#8 `-----BEGIN PRIVATE KEY-----` 与 PKCS#1 `BEGIN RSA PRIVATE KEY`）
 * @returns {{n:bigint,e:bigint,d:bigint,size:number}}
 */
export function parsePrivateKey(pem) {
  const der = b64ToBytes(normalizeKeyPem(pem));
  const top = readTLV(der, 0);
  if (top.tag !== 0x30) throw new Error('bad_private_key_der');
  // 区分 PKCS#8 与 PKCS#1：看 SEQ 内第 2 个 TLV 的 tag
  //   PKCS#8: SEQ { INTEGER(ver), SEQUENCE(alg), OCTET STRING(key) } → 第 2 个是 0x30
  //   PKCS#1: SEQ { INTEGER(n), INTEGER(e), ... }                  → 第 2 个是 0x02
  const first = readTLV(der, top.start);
  const second = readTLV(der, first.end);
  if (second.tag === 0x30) {
    const oct = readTLV(der, second.end);
    if (oct.tag !== 0x04) throw new Error('bad_pkcs8_key');
    const inner = readTLV(der, oct.start);
    return rsaPrivateFromPkcs1(der, inner);
  }
  return rsaPrivateFromPkcs1(der, top);
}

/**
 * 解析富友公钥（支持 X.509 SubjectPublicKeyInfo 与 PKCS#1）
 * @returns {{n:bigint,e:bigint,size:number}}
 */
export function parsePublicKey(pem) {
  const der = b64ToBytes(normalizeKeyPem(pem));
  const top = readTLV(der, 0);
  if (top.tag !== 0x30) throw new Error('bad_public_key_der');
  if (der[top.start] === 0x02) {
    const ints = walkTlv(der, top.start, top.end);
    const n = bytesToBigInt(der, ints[0].start, ints[0].end);
    const e = bytesToBigInt(der, ints[1].start, ints[1].end);
    return { n, e, size: keySize(n) };
  }
  // SPKI: SEQ { algSeq, BIT STRING(RSAPublicKey) }
  const alg = readTLV(der, top.start);
  const bit = readTLV(der, alg.end);
  const seq = readTLV(der, bit.start + 1);
  const ints = walkTlv(der, seq.start, seq.end);
  const n = bytesToBigInt(der, ints[0].start, ints[0].end);
  const e = bytesToBigInt(der, ints[1].start, ints[1].end);
  return { n, e, size: keySize(n) };
}

// ---------------------------------------------------------------- 模幂运算

function modPow(base, exp, mod) {
  let result = 1n;
  let b = base % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return result;
}

// ---------------------------------------------------------------- 签名 / 验签

/**
 * MD5WithRSA 签名
 * @param {Uint8Array} data 待签字节（GBK 编码后的待签串）
 * @param {{n,e,d,size}} key parsePrivateKey 结果
 * @returns {string} Base64 签名
 */
export function signMd5WithRsa(data, key) {
  const k = key.size;
  const t = new Uint8Array(MD5_DIGEST_INFO.length + 16);
  t.set(MD5_DIGEST_INFO, 0);
  t.set(md5Bytes(data), MD5_DIGEST_INFO.length);
  // EM = 0x00 || 0x01 || PS(0xFF...) || 0x00 || T
  const em = new Uint8Array(k);
  em[0] = 0x00; em[1] = 0x01;
  for (let i = 2; i < k - t.length - 1; i++) em[i] = 0xff;
  em[k - t.length - 1] = 0x00;
  em.set(t, k - t.length);
  const s = modPow(bytesToBigInt(em, 0, k), key.d, key.n);
  return bytesToB64(i2osp(s, k));
}

/**
 * MD5WithRSA 验签
 * @param {Uint8Array} data 待验字节（GBK 编码后的待签串）
 * @param {string} signStr Base64（或 hex）签名
 * @param {{n,e,size}} key parsePublicKey 结果
 * @returns {boolean}
 */
export function verifyMd5WithRsa(data, signStr, key) {
  try {
    const raw = String(signStr || '').trim();
    if (!raw) return false;
    const k = key.size;
    let sig;
    if (/^[0-9a-fA-F]+$/.test(raw) && raw.length === k * 2) {
      sig = new Uint8Array(raw.match(/../g).map(h => parseInt(h, 16)));
    } else {
      sig = b64ToBytes(raw);
    }
    if (sig.length !== k) return false;
    const em = i2osp(modPow(bytesToBigInt(sig, 0, sig.length), key.e, key.n), k);
    if (em[0] !== 0x00 || em[1] !== 0x01) return false;
    let i = 2;
    while (i < k && em[i] === 0xff) i++;
    if (i >= k || em[i] !== 0x00) return false;
    i++;
    const expect = new Uint8Array(MD5_DIGEST_INFO.length + 16);
    expect.set(MD5_DIGEST_INFO, 0);
    expect.set(md5Bytes(data), MD5_DIGEST_INFO.length);
    const rest = em.subarray(i);
    if (rest.length !== expect.length) return false;
    let diff = 0;
    for (let j = 0; j < expect.length; j++) diff |= rest[j] ^ expect[j];
    return diff === 0;
  } catch (e) {
    return false;
  }
}
