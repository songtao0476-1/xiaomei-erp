// ============================================================================
// 富掌柜接入模块 · 配置读取（全部凭据走环境变量注入，代码内不硬编码密钥）
// ----------------------------------------------------------------------------
// 需要在 wrangler.toml 的 [vars] 或控制台 Secret 中提供：
//   FPQ_ENABLED      '1'/'true' 开启在线收款（未开启时接口返回 503，前端自动隐藏入口）
//   FPQ_GATEWAY      网关地址（测试 https://fundwx.payfuiouo2o.com；生产以富友验收后下发为准）
//   FPQ_INS_CD       机构号
//   FPQ_MCHNT_CD     商户号
//   FPQ_TERM_ID      终端号（无真实终端号固定 88888888）
//   FPQ_PRIVATE_KEY  商户私钥（PKCS#8/PKCS#1 Base64，可带 PEM 头）
//   FPQ_PUBLIC_KEY   富友公钥（X.509/PKCS#1 Base64）
//   FPQ_NOTIFY_URL   异步通知公网地址（须为可直接访问的域名、不带参数），如 https://erp.mbbm.asia/api/fpq/notify
//
// 可选（非凭据）：
//   FPQ_VERIFY_MODE  响应验签策略，strict（默认）| log
//                    · strict：验签未通过的响应不参与记账决策（result_code=UNVERIFIED_RESPONSE）
//                    · log   ：仅记录 verified 标记并照常记账，仅供沙箱首轮联调定位签名口径，
//                              确认口径后必须回到 strict
// ============================================================================

import { parsePrivateKey, parsePublicKey } from './rsa.js';

/** 接口路径（相对 gateway） */
export const FPQ_PATHS = {
  micropay: '/micropay',          // 3.1 条码支付（被扫）
  preCreate: '/preCreate',        // 3.2 主扫统一下单（生成收款二维码）
  wxPreCreate: '/wxPreCreate',    // 3.3 公众号/服务窗统一下单
  commonQuery: '/commonQuery',    // 3.4 订单查询
  commonRefund: '/commonRefund',  // 3.6 退款
  refundQuery: '/refundQuery',    // 3.9 退款查询
  closeorder: '/closeorder',      // 3.7 关闭订单
  cancelorder: '/cancelorder',    // 3.8 撤销（仅被扫当日）
};

export function fpqEnabled(env) {
  const v = String(env.FPQ_ENABLED || '').trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes';
}

export function fpqConfig(env) {
  return {
    enabled: fpqEnabled(env),
    gateway: String(env.FPQ_GATEWAY || 'https://fundwx.payfuiouo2o.com').replace(/\/+$/, ''),
    ins_cd: String(env.FPQ_INS_CD || '').trim(),
    mchnt_cd: String(env.FPQ_MCHNT_CD || '').trim(),
    term_id: String(env.FPQ_TERM_ID || '88888888').trim(),
    privateKeyPem: env.FPQ_PRIVATE_KEY || '',
    publicKeyPem: env.FPQ_PUBLIC_KEY || '',
    notifyUrl: String(env.FPQ_NOTIFY_URL || '').trim(),
    version: '1.0',
    // 响应验签策略：strict（默认，未通过验签的响应不参与记账）/ log（仅留痕，联调排查用）
    verifyMode: String(env.FPQ_VERIFY_MODE || 'strict').trim().toLowerCase() === 'log' ? 'log' : 'strict',
  };
}

/** 配置完整性检查：返回缺失项列表（用于 /api/fpq/config 提示与接口保护） */
export function fpqMissing(cfg) {
  const miss = [];
  if (!cfg.ins_cd) miss.push('FPQ_INS_CD');
  if (!cfg.mchnt_cd) miss.push('FPQ_MCHNT_CD');
  if (!cfg.privateKeyPem) miss.push('FPQ_PRIVATE_KEY');
  if (!cfg.publicKeyPem) miss.push('FPQ_PUBLIC_KEY');
  return miss;
}

// RSA 私钥/公钥解析开销（DER 解析 + BigInt）按 isolate 缓存，避免每请求重复解析
let _privCache = { pem: '', key: null, error: '' };
let _pubCache = { pem: '', key: null, error: '' };

export function fpqPrivateKey(env) {
  const pem = String(env.FPQ_PRIVATE_KEY || '');
  if (_privCache.pem !== pem) {
    try { _privCache = { pem, key: parsePrivateKey(pem), error: '' }; }
    catch (e) { _privCache = { pem, key: null, error: String(e && e.message || e) }; }
  }
  return _privCache;
}

export function fpqPublicKey(env) {
  const pem = String(env.FPQ_PUBLIC_KEY || '');
  if (_pubCache.pem !== pem) {
    try { _pubCache = { pem, key: parsePublicKey(pem), error: '' }; }
    catch (e) { _pubCache = { pem, key: null, error: String(e && e.message || e) }; }
  }
  return _pubCache;
}
