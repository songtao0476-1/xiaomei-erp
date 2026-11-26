// ============================================================================
// 小莓ERP —— 业务日期口径「单一真源」（v3.61）
// ----------------------------------------------------------------------------
// 背景（真实缺陷）：Cloudflare Workers 运行时时区是 UTC，而 store.js 里原先用
//   new Date().getFullYear() / getMonth() / getDate() 取「今天」，
//   取到的其实是 UTC 日期。对中国用户（UTC+8）而言，北京时间每天 00:00–08:00
//   这段时间服务端「今天」还停留在昨天，于是：
//     · 到期日 = 昨天的发票，被判为「未逾期」（少算 1 天，次日 08:00 后才补上）；
//     · 客户端本地已是今天，两端看到的逾期张数/天数不一致。
//
// 现在的口径：
//   1) 默认按「站点时区偏移」推算今天：env.TZ_OFFSET（分钟，默认 480 = UTC+8）；
//   2) 允许客户端用 today=YYYY-MM-DD 显式覆盖（手机/浏览器本地日期优先），
//      两端看到的「今天」完全一致；非法格式一律忽略、回落到站点日期。
// ============================================================================

/** 站点默认时区偏移（分钟）：480 = UTC+8（中国标准时间） */
export const SITE_TZ_OFFSET_MIN = 480;

/**
 * 归一化时区偏移（分钟）。
 * 关键：0 是合法值（UTC 站点），绝不能用 `Number(x) || SITE_TZ_OFFSET_MIN` 兜底 ——
 * 那样 UTC 站点会被静默改成 UTC+8；同时 null / '' / undefined 必须回落默认值
 * （Number(null) === 0 会把「没配」当成 UTC 站点）。
 */
export function normOffset(v) {
  if (v === undefined || v === null || v === '') return SITE_TZ_OFFSET_MIN;
  const raw = Number(v);
  return Number.isFinite(raw) && Math.abs(raw) <= 14 * 60 ? raw : SITE_TZ_OFFSET_MIN;
}

/** 归一化为 YYYY-MM-DD；缺失 / 非法（如 2024/01/01、2024-1-1）一律返回 '' */
export function validDay(v) {
  const s = String(v || '').trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}

/** 站点本地日期 YYYY-MM-DD：把时间轴平移到站点本地后取 UTC 字段（不依赖运行时区） */
export function dayStr(ts = Date.now(), offsetMin = SITE_TZ_OFFSET_MIN) {
  const off = normOffset(offsetMin);
  const d = new Date((Number(ts) || Date.now()) + off * 60000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}

/** 两个 YYYY-MM-DD 之间的整天数（后 - 前），非法日期返回 0 */
export function dayDiff(later, earlier) {
  const a = validDay(later), b = validDay(earlier);
  if (!a || !b) return 0;
  return Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 86400000);
}

/** 解析「今天」：客户端覆盖优先，非法/缺失回落到站点时区当天 */
export function resolveToday(todayInput, ts = Date.now(), offsetMin = SITE_TZ_OFFSET_MIN) {
  return validDay(todayInput) || dayStr(ts, offsetMin);
}

/** 从 env 读站点时区偏移（分钟），非法则回落到默认值 */
export function tzOffsetOf(env) {
  return normOffset(env ? env.TZ_OFFSET : undefined);
}

/** 站点当天 00:00 对应的时间戳（用于「今日」聚合的起点；纯 UTC 运行时下 date.setHours(0) 会偏 8 小时） */
export function dayStartTs(ts = Date.now(), offsetMin = SITE_TZ_OFFSET_MIN) {
  const off = normOffset(offsetMin);
  const t = Number(ts) || Date.now();
  return Math.floor((t + off * 60000) / 86400000) * 86400000 - off * 60000;
}

/** 站点当月 1 日 00:00 对应的时间戳（用于「本月」聚合的起点） */
export function monthStartTs(ts = Date.now(), offsetMin = SITE_TZ_OFFSET_MIN) {
  const off = normOffset(offsetMin);
  const d = new Date((Number(ts) || Date.now()) + off * 60000);
  const p = (n) => String(n).padStart(2, '0');
  const ymd = `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-01`;
  return Date.parse(ymd + 'T00:00:00Z') - off * 60000;
}

/** 站点「年月」YYYY-MM：会计期间、月度报表分组统一走这里 */
export function monthOf(ts = Date.now(), offsetMin = SITE_TZ_OFFSET_MIN) {
  return dayStr(ts, offsetMin).slice(0, 7);
}

/** 站点「紧凑日期」YYYYMMDD：单据号前缀（单号日期与账套业务日期同口径） */
export function ymdCompact(ts = Date.now(), offsetMin = SITE_TZ_OFFSET_MIN) {
  return dayStr(ts, offsetMin).replace(/-/g, '');
}

/** 站点时区日期时间「YYYY-MM-DD HH:mm:ss」：服务端渲染（分享页等）给用户看的时间必须与站点口径一致 */
export function fmtDateTime(ts, offsetMin = SITE_TZ_OFFSET_MIN) {
  const off = normOffset(offsetMin);
  const d = new Date((Number(ts) || Date.now()) + off * 60000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} `
    + `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}
