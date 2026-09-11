// ============================================================================
// 富掌柜接入模块 · 通讯客户端
// ----------------------------------------------------------------------------
// 富友通讯约定：
//   · HTTP POST，表单参数只有一个 req = <GBK 编码的 XML 再 URLEncode>
//   · 响应用 GBK 解码后得到 XML（部分场景为 req=<urlencoded xml>）
//   · 响应报文用富友公钥验签（sign 与 reserved* 字段不参与）
// ============================================================================

import { buildXml, parseXml } from './xml.js';
import { signParams, verifyParams } from './sign.js';
import { decodeGbk, percentDecodeGbk, percentEncodeGbk } from './gbk.js';

/** 32 位随机串（富友 random_str，32 位） */
export function randomStr(len = 32) {
  const bytes = new Uint8Array((len + 1) >> 1);
  crypto.getRandomValues(bytes);
  let s = '';
  for (const b of bytes) s += b.toString(16).padStart(2, '0');
  return s.slice(0, len);
}

function decodeBody(buf) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch (e) {
    return decodeGbk(buf);
  }
}

/** 从响应文本中还原 XML：兼容 `req=<urlencoded>` 与直接返回 XML 两种形态 */
export function extractResponseXml(text) {
  const t = String(text || '').trim();
  if (!t) return '';
  const m = t.match(/(?:^|[&\s])req=([\s\S]*)$/i);
  if (m) return percentDecodeGbk(m[1].trim());
  if (/^%3C|^%3c/i.test(t)) return percentDecodeGbk(t);
  return t;
}

/**
 * 发起一次富掌柜接口调用（自动补公共字段 + 签名 + GBK 编码 + 响应验签）
 * @param {object} cfg   fpqConfig(env) 结果
 * @param {string} path  FPQ_PATHS 中的接口路径
 * @param {object} params 业务字段
 * @param {{priv:object,pub:object}} keys fpqPrivateKey/fpqPublicKey 解析结果
 * @param {number} timeoutMs
 * @returns {Promise<object>} 响应字段对象（附 _verified / _http_status / _raw）
 */
export async function fpqRequest(cfg, path, params, keys, timeoutMs = 15000) {
  const all = {
    version: cfg.version,
    ins_cd: cfg.ins_cd,
    mchnt_cd: cfg.mchnt_cd,
    term_id: cfg.term_id,
    random_str: randomStr(),
    ...params,
  };
  if (!all.sign) all.sign = signParams(all, keys.priv);
  const xml = buildXml(all);
  const payload = 'req=' + percentEncodeGbk(xml);

  let res;
  try {
    res = await fetch(cfg.gateway + path, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded; charset=GBK' },
      body: payload,
      signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined,
    });
  } catch (e) {
    return { result_code: 'CLIENT_ERROR', result_msg: '网关请求失败：' + String(e && e.message || e), _verified: false, _http_status: 0 };
  }

  const text = decodeBody(new Uint8Array(await res.arrayBuffer()));
  const rspXml = extractResponseXml(text);
  const rsp = parseXml(rspXml);
  rsp._raw = rspXml;
  rsp._http_status = res.status;
  rsp._verified = keys && keys.pub ? verifyParams(rsp, keys.pub) : false;
  if (!Object.keys(rsp).length) {
    rsp.result_code = 'EMPTY_RESPONSE';
    rsp.result_msg = '网关返回空报文（HTTP ' + res.status + '）';
  }
  return rsp;
}

/** 是否成功（result_code=000000） */
export function isSuccess(rsp) {
  return !!(rsp && String(rsp.result_code) === '000000');
}

export { signParams, verifyParams, buildXml, parseXml };
