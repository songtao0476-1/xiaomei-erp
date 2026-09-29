// ============================================================================
// 富掌柜接入模块 · 通讯客户端
// ----------------------------------------------------------------------------
// 富友通讯约定：
//   · HTTP POST，表单参数只有一个 req = <GBK 编码的 XML 再 URLEncode>
//   · 响应用 GBK 解码后得到 XML（部分场景为 req=<urlencoded xml>）
//   · 响应报文用富友公钥验签（sign 与 reserved* 字段不参与）
//
// 响应验签策略（FPQ_VERIFY_MODE，见 config.js）：
//   · strict（默认）：验签未通过的响应一律不参与记账决策 —— 统一返回 result_code=
//     'UNVERIFIED_RESPONSE' 且不携带任何业务字段，避免异常/伪造响应改写账务；
//   · log：仅记录 verified 标记、照常按响应记账，仅供沙箱首轮联调定位签名口径。
// ============================================================================

import { buildXml, parseXml } from './xml.js';
import { signParams, verifyParams, verifyVariants } from './sign.js';
import { decodeGbk, percentDecodeGbk, percentEncodeGbk } from './gbk.js';

/** 32 位随机串（富友 random_str，32 位） */
export function randomStr(len = 32) {
  const bytes = new Uint8Array((len + 1) >> 1);
  crypto.getRandomValues(bytes);
  let s = '';
  for (const b of bytes) s += b.toString(16).padStart(2, '0');
  return s.slice(0, len);
}

/** 从 content-type 中取 charset（小写，可能为空） */
function charsetOf(contentType) {
  const m = String(contentType || '').toLowerCase().match(/charset\s*=\s*"?([a-z0-9_-]+)/);
  return m ? m[1] : '';
}

/**
 * 按报文声明的 charset 解码正文（富友为 GBK，另有个别场景为 UTF-8）
 * @param {Uint8Array} buf
 * @param {string} contentType 报文 content-type
 * @returns {{text: string, encoding: string}} 解码文本与命中的编码（供日志留痕）
 */
export function decodeBody(buf, contentType = '') {
  const cs = charsetOf(contentType);
  // 明确声明了非 UTF-8（gbk/gb2312/gb18030）→ 直接按 GBK 码表解码
  if (cs && !/^utf-?8$/.test(cs)) return { text: decodeGbk(buf), encoding: 'gbk' };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), encoding: 'utf-8' };
  } catch (e) {
    // 未声明 charset 或声明与实际不符 → 回退 GBK（富友主用编码）
    return { text: decodeGbk(buf), encoding: 'gbk' };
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

  const dec = decodeBody(new Uint8Array(await res.arrayBuffer()), res.headers.get('content-type') || '');
  const rspXml = extractResponseXml(dec.text);
  const rsp = parseXml(rspXml);
  const fieldCount = Object.keys(rsp).length;   // 真实业务字段数（先取，避免被诊断字段污染判定）
  rsp._raw = rspXml;
  rsp._http_status = res.status;
  rsp._encoding = dec.encoding;
  rsp._sign_variant = '';
  rsp._verified = keys && keys.pub ? verifyParams(rsp, keys.pub) : false;
  if (!fieldCount) {
    rsp.result_code = 'EMPTY_RESPONSE';
    rsp.result_msg = '网关返回空报文（HTTP ' + res.status + '，解码 ' + dec.encoding + '）';
  } else if (!rsp._verified && keys && keys.pub) {
    // 验签失败时做一次签名口径诊断：记录「能通过验签的非主规则变体」，供沙箱首轮反推富友口径
    rsp._sign_variant = verifyVariants(rsp, keys.pub).filter(v => v !== 'default').join(',');
  }
  // 响应验签策略（strict 默认）：未通过验签的响应不携带任何业务字段，杜绝按异常响应记账
  if (cfg.verifyMode !== 'log' && keys && keys.pub && !rsp._verified) {
    return {
      result_code: 'UNVERIFIED_RESPONSE',
      result_msg: '网关响应验签未通过（口径诊断：' + (rsp._sign_variant || '无变体命中') + '）：已拒绝按该响应处理，请核对 FPQ_PUBLIC_KEY 与签名口径'
        + '（如需先联调可用 FPQ_VERIFY_MODE=log 临时观察）',
      _verified: false,
      _unverified_blocked: true,
      _sign_variant: rsp._sign_variant,
      _encoding: dec.encoding,
      _http_status: res.status,
      _raw: rspXml,
    };
  }
  return rsp;
}

/** 是否成功（result_code=000000） */
export function isSuccess(rsp) {
  return !!(rsp && String(rsp.result_code) === '000000');
}

export { signParams, verifyParams, buildXml, parseXml };
