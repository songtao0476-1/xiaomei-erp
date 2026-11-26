// 公开分享单据 SSR 渲染（HTML 字符串）
// 出库方生成的短链 /share/:token 与签字确认 /share/:token [POST]
// 用法：getShareByToken 返回 { doc, share, signatures }，传给 renderShareHtml 输出 HTML。
import qrcode from './qrcode.js';
import { dayStr, fmtDateTime, SITE_TZ_OFFSET_MIN } from './day.js';

// 在线确认页二维码：内容为当前分享页完整 URL，扫码直达同一页面（无 DOM 依赖，输出内联 SVG）
function shareQrSvg(text) {
  try {
    const q = qrcode(0, 'M');
    q.addData(String(text));
    q.make();
    return q.createSvgTag(3, 4)
      .replace('<svg ', '<svg style="width:88px;height:88px;display:block" ');
  } catch (e) { return ''; }
}

/**
 * 时间戳 → 'YYYY-MM-DD'（v3.61：改按站点时区）。
 * 本函数在 Worker（UTC 运行时）里执行，原先取 getFullYear/getMonth/getDate 得到的是 UTC 日期，
 * 中国用户看到的分享页/对账单日期会比实际早一天（北京时间 0:00–8:00 渲染时尤甚）。
 */
export function fmtTs(ts, offsetMin = SITE_TZ_OFFSET_MIN) {
  return dayStr(ts, offsetMin);
}

export function escHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const SHARE_ROLE_LABEL = { customer: '客户', handler: '经手人', reviewer: '复核' };

export function num2chnSafe(n) {
  n = Math.round((Number(n) || 0) * 100) / 100;
  if (n < 0) return '负' + num2chnSafe(-n);
  if (n === 0) return '零元整';
  const digits = '零壹贰叁肆伍陆柒捌玖';
  const u1 = ['', '拾', '佰', '仟'], u2 = ['', '万', '亿', '兆'];
  const int = Math.floor(n), dec = Math.round((n - int) * 100);
  const segs = []; let t = int;
  if (t === 0) segs.push(0);
  while (t > 0) { segs.push(t % 10000); t = Math.floor(t / 10000); }
  const readSeg = (g) => {
    if (g === 0) return '';
    const c = [Math.floor(g / 1000), Math.floor(g % 1000 / 100), Math.floor(g % 100 / 10), g % 10];
    let s = '';
    for (let k = 0; k < 4; k++) {
      const d = c[k];
      if (d === 0) { if (s && !s.endsWith('零')) s += '零'; }
      else s += digits[d] + u1[3 - k];
    }
    return s.replace(/零+$/, '');
  };
  let out = '';
  for (let i = segs.length - 1; i >= 0; i--) {
    const g = segs[i]; const seg = readSeg(g);
    if (seg) { if (out && !out.endsWith('零') && i > 0 && segs[i + 1] < 1000) out += '零'; out += seg + u2[i]; }
    else if (i > 0 && out) out += '零';
  }
  if (int === 0) out = '零';
  out = out.replace(/零+/g, '零').replace(/零$/, '') + '元';
  const j = Math.floor(dec / 10), f = dec % 10;
  if (dec === 0) out += '整';
  else { if (j > 0) out += digits[j] + '角'; else if (f > 0) out += '零'; if (f > 0) out += digits[f] + '分'; }
  return out;
}

export function renderShareError(code) {
  const map = {
    not_found: '链接无效或单据已被撤销',
    revoked: '此分享已被出库方撤销',
    expired: '链接已过期',
    order_missing: '单据已不存在',
  };
  const msg = map[code] || '出错了';
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${msg} · 小莓ERP系统</title>
  <style>body{font-family:"PingFang SC",sans-serif;background:#f5f6f8;color:#222;margin:0;padding:40px 16px}
  .card{max-width:480px;margin:80px auto;background:#fff;border-radius:12px;padding:32px;box-shadow:0 4px 18px rgba(0,0,0,.06);text-align:center}
  h1{font-size:18px;margin:0 0 8px;color:#666} p{font-size:13px;color:#888;margin:0}</style></head>
  <body><div class="card"><h1>📄 ${msg}</h1><p>如有疑问请联系出库方。</p></div></body></html>`;
}

export function renderShareHtml(r, pageUrl) {
  // P3-3：分享页页脚/页眉域名按实际请求地址推导，去掉硬编码的生产域名（本地/预览会显示错误域名）。
  const P3_HOST = (() => { try { const h = new URL(pageUrl).host; return h ? ` · ${String(h).replace(/[<>&"]/g, '')}` : ''; } catch (e) { return ''; } })();
  const d = r.doc;
  const sg = r.signatures || [];
  const sigMap = {};
  for (const s of sg) sigMap[s.role] = s;
  const isSale = !!d.customer_name || d.order_kind === 'sales';
  const partyName = d.customer_name || d.supplier_name || '—';
  const partyTel = d.customer_phone || d.customer_contact || d.supplier_phone || d.supplier_contact || '';
  const whLoc = d.warehouse_location || '';
  const total = Number(d.total || 0), due = Number(d.due || 0), settle = Number(d.settle || 0);
  const items = d.items || [];
  const rowsHtml = items.map((it, i) => `<tr>
    <td class="c">${i + 1}</td>
    <td>${escHtml(it.sku || '')}</td>
    <td>${escHtml(it.product_name || '')}</td>
    <td>${escHtml(it.spec || '')}</td>
    <td class="c">${escHtml(it.unit || '')}</td>
    <td class="r">${Number(it.qty).toFixed(2)}</td>
    <td class="r">${Number(it.price).toFixed(2)}</td>
    <td class="r">${Number(it.subtotal || it.qty * it.price).toFixed(2)}</td>
    <td>${escHtml('')}</td>
  </tr>`).join('');
  const title = isSale ? '销售出库单' : '采购入库单';

  // ---- 流转状态 / 进度 / 时间线 ----
  // v3.16b：only render roles that are enabled for this workspace
  const neededRoles = (r.share && Array.isArray(r.share.needed_roles) && r.share.needed_roles.length)
    ? r.share.needed_roles : ['customer', 'handler', 'reviewer'];
  const stepDefs = neededRoles.map(k => ({ role: k, label: SHARE_ROLE_LABEL[k] || k }));
  const roleLabel = (k) => SHARE_ROLE_LABEL[k] || (k === 'customer' ? '客户' : k);
  const sigPanel = (role, label) => {
    const s = sigMap[role];
    const isDone = !!s;
    if (isDone) {
      return `<div class="sig-cell done" data-role="${role}">
        <div class="sig-label">${label}（已签）</div>
        <img class="sig-img" alt="${label}签名" src="data:image/png;base64,${escHtml(String(s.image_data || '').replace(/^data:image\/png;base64,/, ''))}">
        <div class="sig-name">${escHtml(s.signer_name)} · ${fmtTs(s.signed_at)}</div>
      </div>`;
    }
    // v3.35：不再二次输入姓名 —— 单击「确认」弹出全屏水印签名框，手写即签
    return `<div class="sig-cell" data-role="${role}">
      <div class="sig-label">${label}</div>
      <div class="sig-hint">点击下方「确认」按钮，在弹出的全屏签名框内手写签名</div>
      <button class="sig-confirm-btn" data-role="${role}" data-label="${escHtml(label)}" type="button">确认</button>
    </div>`;
  };
  const statusMap = { sent: ['待签字', '#5B7CFA'], partial: ['部分签字', '#F59E0B'], signed: ['签署完成', '#10B981'] };
  const stKey = (r.share && r.share.status) || 'sent';
  const [stLabel, stColor] = statusMap[stKey] || statusMap.sent;
  const totalN = neededRoles.length;
  const signedN = neededRoles.filter(k => !!sigMap[k]).length;
  const pct = totalN ? Math.round(signedN / totalN * 100) : 100;
  let firstUnsigned = -1;
  for (let i = 0; i < totalN; i++) if (!sigMap[stepDefs[i].role]) { firstUnsigned = i; break; }
  const flowSteps = stepDefs.map((sd, i) => {
    const done = !!sigMap[sd.role];
    const line = i === 0 ? '' : `<span class="flow-line${sigMap[stepDefs[i - 1].role] ? ' done' : ''}"></span>`;
    const cls = done ? 'done' : (i === firstUnsigned && stKey !== 'signed' ? 'on' : '');
    return `${line}<div class="flow-step ${cls}"><span class="dot"></span><br>${sd.label}${done ? ' ✓' : ''}</div>`;
  }).join('');
  const sigPanelsHtml = neededRoles.map(k => sigPanel(k, roleLabel(k))).join('');
  // v3.61：签字时间轴同样按站点时区格式化（原先 UTC 运行时下显示的时间比北京时间早 8 小时）
  const fdt = (ts) => fmtDateTime(ts);
  const evtLabels = { create: '创建分享', regen: '重新生成分享', sign: '签字', revoke: '撤销分享' };
  const evtRoles = { customer: '客户', handler: '经手人', reviewer: '复核' };
  const tlItems = (r.events || []).map(e => {
    const who = e.actor_name || (e.role ? `「${evtRoles[e.role] || e.role}」` : '');
    return `<div class="tl-item"><div>${escHtml(evtLabels[e.event] || e.event)}${who ? ` · ${escHtml(who)}` : ''}${e.detail ? `（${escHtml(e.detail)}）` : ''}</div><div class="tl-time">${fdt(e.created_at)}</div></div>`;
  }).join('');
  const underSignHint = stKey === 'signed'
    ? '<div style="margin-top:12px"><b style="color:#10B981">✅ 所需签字方已全部签署完成，本单电子签署完结。</b></div>'
    : `<div style="color:#666">当前等待 <b>${stepDefs[firstUnsigned >= 0 ? firstUnsigned : 0].label}</b> 签字</div>`;
  // v3.72 收货/收款确认记录
  const confirmHistHtml = (r.confirmations || []).map(c => {
    const cLabel = c.confirm_type === 'receive' ? '确认收货' : '确认收款';
    return `<div class="cf-item"><b>${cLabel}</b>${c.name ? ` · ${escHtml(c.name)}` : ''}<div class="tl-time">${fdt(c.confirmed_at)}</div>${c.comment ? `<div>留言：${escHtml(c.comment)}</div>` : ''}</div>`;
  }).join('') || '<div style="color:#888;font-size:13px">暂无确认记录</div>';

  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escHtml(title)} ${escHtml(d.code || '')} · 在线确认</title>
  <style>
    *{box-sizing:border-box;margin:0;padding:0}
    body{font-family:"PingFang SC","Microsoft YaHei",sans-serif;background:#f5f6f8;color:#111;line-height:1.5}
    .wrap{max-width:760px;margin:0 auto;padding:16px}
    .sheet{background:#fff;border-radius:10px;padding:28px 28px 18px;box-shadow:0 2px 12px rgba(0,0,0,.06);margin-bottom:18px}
    h1.co{font-size:22px;text-align:center;letter-spacing:3px;font-weight:700}
    h2.title{font-size:18px;text-align:center;margin:8px 0 16px;letter-spacing:2px}
    .top-row{display:flex;justify-content:space-between;align-items:center;font-size:13px;color:#555;border-bottom:1px solid #eee;padding-bottom:6px;margin-bottom:10px}
    .head-qr{display:flex;align-items:center;gap:8px;border:1px dashed #ccc;border-radius:8px;padding:4px 8px}
    .head-qr span{font-size:11px;color:#888;white-space:nowrap;writing-mode:vertical-lr;letter-spacing:2px}
    .kv{display:flex;gap:18px;flex-wrap:wrap;font-size:13px;margin-bottom:14px}
    .kv b{font-weight:600}
    /* v3.35 响应式：表格外层横向滚动容器，字号/列宽随浏览设备自适应，避免手机上错位与横向溢出 */
    .table-wrap{width:100%;overflow-x:auto;-webkit-overflow-scrolling:touch;margin:12px 0}
    table{width:100%;min-width:560px;border-collapse:collapse;font-size:clamp(11px,3.2vw,13px)}
    th,td{border:1px solid #888;padding:4px 6px;overflow-wrap:anywhere;word-break:break-word;text-align:center}
    th{background:#f0f0f0;font-weight:600;white-space:nowrap}
    th.w-seq{width:34px}th.w-code{width:84px}th.w-unit{width:48px}th.w-num{width:76px}th.w-note{width:72px}
    .c,.r{text-align:center}
    .sum{margin-top:10px;text-align:right;font-size:14px}
    .sum .amt{font-weight:700;font-size:16px;color:#A3001D}
    .sum .cap{color:#666;font-size:13px;margin-top:2px}
    .note{margin-top:10px;font-size:13px;color:#444}
    .sign-block{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-top:18px}
    .sig-cell{background:#fff;border:1px dashed #aaa;border-radius:8px;padding:12px;min-height:180px;display:flex;flex-direction:column}
    .sig-cell.done{border-style:solid;border-color:#34D399}
    .sig-label{font-size:13px;color:#666;margin-bottom:8px;font-weight:600}
    .sig-img{max-width:100%;height:90px;object-fit:contain;background:#fafafa;border-radius:4px}
    .sig-name{font-size:12px;color:#888;margin-top:6px;text-align:center}
    .sig-hint{font-size:12px;color:#888;line-height:1.7;margin-bottom:10px;flex:1}
    .sig-confirm-btn{background:#E53935;color:#fff;border:none;padding:11px 0;border-radius:8px;font-size:14px;cursor:pointer;font-weight:700;width:100%}
    .sig-confirm-btn:hover{background:#C62828}
    /* 全屏签名弹窗（v3.35）：随机水印背景 + 手写 canvas，取消二次输入姓名 */
    .sm-modal{position:fixed;inset:0;z-index:9999;display:none;align-items:center;justify-content:center;background:rgba(17,24,39,.62);padding:16px}
    .sm-modal.on{display:flex}
    .sm-panel{background:#fff;border-radius:12px;width:100%;max-width:680px;max-height:100%;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 18px 50px rgba(0,0,0,.28)}
    .sm-head{display:flex;align-items:center;justify-content:space-between;padding:12px 16px;border-bottom:1px solid #eee}
    .sm-title{font-size:15px;font-weight:700}
    .sm-close{border:none;background:transparent;font-size:24px;line-height:1;color:#888;cursor:pointer;padding:0 4px}
    .sm-body{padding:12px 16px;overflow:auto}
    .sm-tip{font-size:12px;color:#666;margin-bottom:8px;word-break:break-all}
    .sm-pad{position:relative;border:1px dashed #bbb;border-radius:8px;overflow:hidden;background:#fff}
    .sm-wm{position:absolute;inset:0;z-index:0;pointer-events:none;background-repeat:repeat;background-size:200px 130px}
    .sm-pad canvas{position:relative;z-index:1;display:block;width:100%;height:auto;background:transparent;cursor:crosshair;touch-action:none}
    .sm-foot{display:flex;gap:10px;padding:12px 16px;border-top:1px solid #eee}
    .sm-foot button{flex:1;border:none;border-radius:8px;padding:12px 0;font-size:14px;font-weight:700;cursor:pointer}
    .sm-clear{background:#f3f4f6;color:#374151}
    .sm-ok{background:#E53935;color:#fff}
    .sm-ok:disabled{background:#bbb;cursor:not-allowed}
    .meta-foot{display:flex;justify-content:space-between;font-size:12px;color:#888;margin-top:14px;border-top:1px dashed #eee;padding-top:8px}
    .tip{background:#FFF8E1;border-left:3px solid #FBBF24;padding:10px 14px;font-size:13px;color:#555;border-radius:6px;margin-bottom:14px}
    .flow-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
    .flow-pill{display:inline-flex;align-items:center;gap:6px;padding:3px 12px;border-radius:20px;font-size:12px;font-weight:700;color:#fff}
    .flow-steps{display:flex;align-items:center;gap:0;margin-top:12px}
    .flow-step{flex:1;text-align:center;font-size:12px;color:#999}
    .flow-step .dot{display:inline-block;width:14px;height:14px;border-radius:50%;border:2px solid #ccc;background:#fff;vertical-align:middle}
    .flow-step.done .dot{background:#10B981;border-color:#10B981}
    .flow-step.on .dot{background:#FBBF24;border-color:#FBBF24}
    .flow-step.done, .flow-step.on{color:#444;font-weight:600}
    .flow-line{flex:0 0 40px;height:2px;background:#ccc;margin:0 4px}
    .flow-line.done{background:#10B981}
    .tl{position:relative;padding-left:18px}
    .tl::before{content:'';position:absolute;left:5px;top:6px;bottom:6px;width:2px;background:#eee}
    .tl-item{position:relative;margin:10px 0}
    .tl-item::before{content:'';position:absolute;left:-17px;top:6px;width:8px;height:8px;border-radius:50%;background:#c7d2fe}
    .tl-item:first-child::before{background:#6366F1}
    .tl-time{font-size:11px;color:#aaa;margin-top:2px}
    .act-bar{display:flex;justify-content:flex-end;gap:10px;margin-bottom:12px}
    .act-bar button{border:1px solid #d1d5db;background:#fff;color:#374151;border-radius:7px;padding:7px 16px;font-size:13px;cursor:pointer}
    .act-bar button:hover{background:#f3f4f6}
    /* v3.35：手机端紧凑版式 —— 字号/间距/列宽整体收缩，示意结构不被挤错位 */
    @media (max-width:640px){
      .wrap{padding:8px}
      .sheet{padding:14px 12px;border-radius:8px}
      h1.co{font-size:17px;letter-spacing:1px}
      h2.title{font-size:15px;margin:6px 0 12px;letter-spacing:1px}
      .top-row{flex-direction:column;align-items:flex-start;gap:6px;font-size:12px}
      .head-qr{align-self:center}
      .kv{flex-direction:column;gap:4px;font-size:12px;margin-bottom:10px}
      table{min-width:520px}
      .sum{font-size:13px}.sum .amt{font-size:15px}.sum .cap{font-size:12px}
      .flow-steps{font-size:10px}
      .flow-line{flex:0 0 14px}
      .act-bar button{width:100%}
      .sign-block{grid-template-columns:1fr}
      .sig-cell{min-height:0}
      .sm-modal{padding:0}
      .sm-panel{max-width:none;height:100%;border-radius:0}
      .sm-head,.sm-body,.sm-foot{padding-left:14px;padding-right:14px}
    }
    @media print{ .act-bar,.tip,.flow-steps,.sm-modal{display:none!important} .sheet{box-shadow:none;page-break-inside:avoid} .table-wrap{overflow:visible} table{font-size:12px} }
    /* v3.72 收货/收款确认 */
    .confirm-block{display:flex;flex-direction:column;gap:12px}
    .confirm-form{display:flex;flex-direction:column;gap:8px;max-width:420px}
    .confirm-form input{height:36px;padding:0 10px;border:1px solid #d8dbe2;border-radius:6px;font-size:14px}
    .confirm-btns{display:flex;gap:10px;flex-wrap:wrap}
    .cf-btn{flex:1;min-width:120px;height:38px;border:none;border-radius:6px;color:#fff;font-size:14px;cursor:pointer;background:#5B7CFA}
    .cf-btn[data-type="receipt"]{background:#10B981}
    .cf-btn:disabled{opacity:.5;cursor:not-allowed}
    .cf-msg{margin-top:2px;font-size:13px}
    .confirm-history{display:flex;flex-direction:column;gap:6px}
    .cf-item{border:1px solid #eef0f4;border-radius:6px;padding:8px 10px;font-size:13px;background:#fafbfc}
    .cf-item b{color:#10B981}
    .cf-item .tl-time{font-size:12px;color:#888}
  </style></head><body><div class="wrap">
  <div class="act-bar">
    <button onclick="window.print()">🖨 打印本单 / 存为 PDF</button>
  </div>
  <div class="tip">📨 出库方邀请您在线确认 ${escHtml(title)} <b>${escHtml(d.code || '')}</b>。请在下方对应角色区域完成签字确认。</div>
  <div class="sheet">
    <h1 class="co">${escHtml(isSale ? (partyName === '—' ? '电子单据' : (partyName + ' · 出库单')) : (partyName + ' · 入库单'))}</h1>
    <div class="top-row"><span>单据编号：<b>${escHtml(d.code || '')}</b></span><span>日期：${fmtTs(d.created_at)}</span>
      ${pageUrl ? `<div class="head-qr">${shareQrSvg(pageUrl)}<span>扫码查看电子单据</span></div>` : ''}
    </div>
    <h2 class="title">${escHtml(title)}</h2>
    <div class="kv">
      <span>${isSale ? '客户' : '供应商'}：<b>${escHtml(partyName)}</b></span>
      ${partyTel ? `<span>电话：${escHtml(partyTel)}</span>` : ''}
      ${d.warehouse_name ? `<span>${isSale ? '出库' : '入库'}仓库：<b>${escHtml(d.warehouse_name)}</b></span>` : ''}
      ${whLoc ? `<span>地址：${escHtml(whLoc)}</span>` : ''}
    </div>
    <div class="table-wrap"><table><thead><tr>
      <th class="w-seq">序号</th><th class="w-code">商品编码</th><th>商品名称</th><th>商品规格</th><th class="w-unit">单位</th>
      <th class="r w-num">数量</th><th class="r w-num">单价</th><th class="r w-num">金额</th><th class="w-note">备注</th>
    </tr></thead><tbody>${rowsHtml || `<tr><td colspan="9" style="text-align:center;color:#888;padding:18px">无明细</td></tr>`}</tbody></table></div>
    <div class="sum">
      <div>合计件数：<b>${items.length}</b> 项，合计金额：<span class="amt">¥ ${total.toFixed(2)}</span></div>
      <div class="cap">大写：${num2chnSafe(total)}</div>
      ${d.settle !== undefined ? `<div class="cap">${isSale ? '已收款：¥' + settle.toFixed(2) + '　未收款（应收）：¥' + due.toFixed(2) : '已付款：¥' + settle.toFixed(2) + '　未付款（应付）：¥' + due.toFixed(2)}</div>` : ''}
    </div>
    ${d.note ? `<div class="note">备注：${escHtml(d.note)}</div>` : ''}
    <div class="meta-foot"><span>分享时间：${fmtTs(r.share.created_at)}</span><span>共 ${items.length} 项 · ${escHtml(d.code || '')}</span></div>
  </div>
  <div class="sheet">
    <div class="flow-head">
      <div style="font-size:14px;font-weight:600">📋 单据流转状态</div>
      <span class="flow-pill" style="background:${stColor}">${stLabel}</span>
      <span style="font-size:13px;color:#666">已完成 <b>${signedN}/${totalN}</b>（${pct}%）</span>
    </div>
    <div class="flow-steps">${flowSteps}</div>
    ${underSignHint}
  </div>
  <div class="sheet">
    <div style="font-size:14px;font-weight:600;margin-bottom:10px">✍ 在线签字确认（${totalN === 3 ? '三方独立签名' : (totalN === 1 ? '单方签名' : '签字确认')}${totalN < 3 ? ' · 未启用的角色无需签字' : ''}）</div>
    <div class="sign-block">
      ${sigPanelsHtml}
    </div>
  </div>
  <div class="sheet">
    <div style="font-size:14px;font-weight:600;margin-bottom:10px">✅ 收货/收款确认（${escHtml(title)}）</div>
    <div class="confirm-block">
      <div class="confirm-form">
        <input id="cfName" placeholder="您的称呼（选填）" maxlength="30">
        <input id="cfComment" placeholder="留言（选填，如：已收到货，数量无误）" maxlength="100">
        <div class="confirm-btns">
          <button class="cf-btn" data-type="receive" type="button">确认收货</button>
          <button class="cf-btn" data-type="receipt" type="button">确认收款</button>
        </div>
        <div class="cf-msg" id="cfMsg"></div>
      </div>
      <div class="confirm-history" id="cfHist"><div style="font-size:13px;color:#666;margin-bottom:4px">确认记录</div>${confirmHistHtml}</div>
    </div>
  </div>
  <div class="sheet">
    <div style="font-size:14px;font-weight:600;margin-bottom:6px">📅 流转记录</div>
    <div class="tl">${tlItems || '<div style="color:#999;font-size:13px">暂无记录</div>'}</div>
  </div>
  <div style="text-align:center;font-size:12px;color:#888;padding:8px 0 24px">由 小莓ERP系统${P3_HOST} 在线生成</div>
  </div>
  <script>
  (function(){
    // v3.35：点「确认」→ 全屏签名弹窗（随机串 + 时间戳防伪水印平铺）；取消二次输入姓名，手写即签
    var PAD_W = 1000, PAD_H = 340;
    function randStr(n){
      var s = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', o = '', i, a;
      if (window.crypto && crypto.getRandomValues) { a = new Uint32Array(n); crypto.getRandomValues(a); for (i = 0; i < n; i++) o += s[a[i] % s.length]; }
      else { for (i = 0; i < n; i++) o += s[Math.floor(Math.random() * s.length)]; }
      return o;
    }
    function pad2(x){ return (x < 10 ? '0' : '') + x; }
    function stamp(){ var d = new Date(); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds()); }
    var WM_TEXT = 'CONFIRM-' + randStr(4) + '-' + randStr(4);
    var WM_TS = stamp();
    var wmTile = document.createElement('canvas'); wmTile.width = 200; wmTile.height = 130;
    (function(){
      var x = wmTile.getContext('2d');
      x.translate(100, 65); x.rotate(-Math.PI / 9); x.textAlign = 'center';
      x.fillStyle = 'rgba(17,24,39,0.13)'; x.font = '600 12px "PingFang SC",sans-serif'; x.fillText(WM_TEXT, 0, -8);
      x.fillStyle = 'rgba(17,24,39,0.09)'; x.font = '10px "PingFang SC",sans-serif'; x.fillText(WM_TS, 0, 9);
    })();
    var wmUrl = wmTile.toDataURL('image/png');
    var modal = null, canvas = null, ctx = null, okBtn = null, drawing = false, dirty = false, curRole = '';

    function build(){
      modal = document.createElement('div');
      modal.className = 'sm-modal';
      modal.innerHTML =
        '<div class="sm-panel">' +
          '<div class="sm-head"><span class="sm-title" id="smTitle">签名确认</span><button class="sm-close" type="button">&times;</button></div>' +
          '<div class="sm-body"><div class="sm-tip" id="smTip"></div>' +
            '<div class="sm-pad"><div class="sm-wm"></div><canvas width="' + PAD_W + '" height="' + PAD_H + '"></canvas></div></div>' +
          '<div class="sm-foot"><button class="sm-clear" type="button">重签</button><button class="sm-ok" type="button">确认签名</button></div>' +
        '</div>';
      document.body.appendChild(modal);
      modal.querySelector('.sm-wm').style.backgroundImage = 'url(' + wmUrl + ')';
      canvas = modal.querySelector('canvas');
      ctx = canvas.getContext('2d'); ctx.lineWidth = 3; ctx.lineCap = 'round'; ctx.strokeStyle = '#111';
      okBtn = modal.querySelector('.sm-ok');
      modal.querySelector('.sm-close').addEventListener('click', close);
      modal.addEventListener('click', function(e){ if (e.target === modal) close(); });
      modal.querySelector('.sm-clear').addEventListener('click', function(){ ctx.clearRect(0, 0, PAD_W, PAD_H); dirty = false; });
      okBtn.addEventListener('click', submit);
      var pos = function(e){ var r = canvas.getBoundingClientRect(); var t = e.touches ? e.touches[0] : e; return { x: (t.clientX - r.left) * (PAD_W / r.width), y: (t.clientY - r.top) * (PAD_H / r.height) }; };
      var start = function(e){ e.preventDefault(); drawing = true; dirty = true; var p = pos(e); ctx.beginPath(); ctx.moveTo(p.x, p.y); };
      var move = function(e){ if (!drawing) return; e.preventDefault(); var p = pos(e); ctx.lineTo(p.x, p.y); ctx.stroke(); };
      var end = function(){ drawing = false; };
      canvas.addEventListener('mousedown', start); canvas.addEventListener('mousemove', move);
      canvas.addEventListener('mouseup', end); canvas.addEventListener('mouseleave', end);
      canvas.addEventListener('touchstart', start, { passive: false });
      canvas.addEventListener('touchmove', move, { passive: false });
      canvas.addEventListener('touchend', end);
    }
    function open(role, label){
      if (!modal) build();
      curRole = role; dirty = false; ctx.clearRect(0, 0, PAD_W, PAD_H);
      modal.querySelector('#smTitle').textContent = label + ' · 签名确认';
      modal.querySelector('#smTip').textContent = '请在下方手写签名，确认后生成带防伪水印的电子签名（水印：' + WM_TEXT + ' ' + WM_TS + '）';
      okBtn.disabled = false; okBtn.textContent = '确认签名';
      modal.classList.add('on');
      document.documentElement.style.overflow = 'hidden';
    }
    function close(){
      if (modal) modal.classList.remove('on');
      document.documentElement.style.overflow = '';
    }
    function exportPng(withWm){
      var out = document.createElement('canvas'); out.width = PAD_W; out.height = PAD_H;
      var o = out.getContext('2d');
      if (withWm) { var pat = o.createPattern(wmTile, 'repeat'); o.fillStyle = pat; o.fillRect(0, 0, PAD_W, PAD_H); }
      o.drawImage(canvas, 0, 0);
      return out.toDataURL('image/png');
    }
    function submit(){
      if (!dirty) { alert('请先在签名区手写签名'); return; }
      okBtn.disabled = true; okBtn.textContent = '提交中…';
      var img = exportPng(true);
      if (img.length > 115000) img = exportPng(false); // 兜底：超限时退回无背景水印的手写图
      fetch(window.location.pathname, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ role: curRole, image_data: img })
      })
        .then(function(r){ return r.json().catch(function(){ return {}; }).then(function(d){ return { ok: r.ok, d: d }; }); })
        .then(function(res){
          if (!res.ok) throw new Error((res.d && res.d.error) || '提交失败');
          location.reload();
        })
        .catch(function(e){ alert('提交失败：' + e.message); okBtn.disabled = false; okBtn.textContent = '确认签名'; });
    }
    var btns = document.querySelectorAll('.sig-confirm-btn');
    for (var i = 0; i < btns.length; i++) {
      (function(b){
        b.addEventListener('click', function(){ open(b.getAttribute('data-role'), b.getAttribute('data-label')); });
      })(btns[i]);
    }
    // v3.72 收货/收款确认提交
    var cfBtns = document.querySelectorAll('.cf-btn');
    var cfToken = window.location.pathname.split('/').filter(Boolean).pop();
    for (var j = 0; j < cfBtns.length; j++) {
      (function(b){
        b.addEventListener('click', function(){
          var type = b.getAttribute('data-type');
          var name = (document.getElementById('cfName').value || '').trim();
          var comment = (document.getElementById('cfComment').value || '').trim();
          var msg = document.getElementById('cfMsg');
          msg.textContent = '提交中…'; msg.style.color = '#666';
          b.disabled = true;
          fetch('/share/' + cfToken + '/confirm', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ confirm_type: type, name: name, comment: comment })
          })
            .then(function(r){ return r.json().catch(function(){ return {}; }).then(function(d){ return { ok: r.ok, d: d }; }); })
            .then(function(res){
              if (!res.ok) throw new Error((res.d && res.d.error) || '提交失败');
              msg.textContent = '✅ 确认成功，状态已回写单据'; msg.style.color = '#10B981';
              for (var k = 0; k < cfBtns.length; k++) cfBtns[k].disabled = true;
            })
            .catch(function(e){ msg.textContent = '提交失败：' + e.message; msg.style.color = '#E5484D'; b.disabled = false; });
        });
      })(cfBtns[j]);
    }
  })();
  </script></body></html>`;
}

// v3.72 云打印分享页：/print/t/:token 免鉴权只读页（供外出扫码查看/打印单据）
export function renderPrintShareHtml(t, pageUrl = '') {
  // P3-3：打印分享页的页眉域名同样按实际请求地址推导（旧值硬编码生产域名，本地会显示错误域名）。
  const P3_HOST = (() => { try { const h = new URL(pageUrl).host; return h ? ` · ${String(h).replace(/[<>&"]/g, '')}` : ''; } catch (e) { return ''; } })();
  const o = t.order || {};
  const isSale = t.ref_type === 'sales';
  const party = isSale ? (o.customer_name || '') : (o.supplier_name || '');
  const title = o.kind_title || (isSale ? '销售单' : '采购单');
  const total = Number(o.total || 0), settle = Number(o.settle || 0), due = total - settle;
  const items = t.items || [];
  const rowsHtml = items.map((it, i) => `<tr>
    <td class="c">${i + 1}</td>
    <td>${escHtml(it.product_name || '')}</td>
    <td class="c">${escHtml(it.unit || '')}</td>
    <td class="r">${Number(it.qty).toFixed(2)}</td>
    <td class="r">${Number(it.price).toFixed(2)}</td>
    <td class="r">${Number(it.qty * it.price).toFixed(2)}</td>
  </tr>`).join('');
  const statusLabel = { queued: '排队中', done: '已打印', failed: '打印失败' }[t.status] || t.status;
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>打印分享 · ${escHtml(title)} ${escHtml(o.code || '')}</title>
  <style>
    *{box-sizing:border-box;margin:0;padding:0}
    body{font-family:"PingFang SC","Microsoft YaHei",sans-serif;background:#f5f6f8;color:#111;line-height:1.5}
    .wrap{max-width:720px;margin:0 auto;padding:16px}
    .sheet{background:#fff;border-radius:10px;padding:24px 24px 16px;box-shadow:0 2px 12px rgba(0,0,0,.06);margin-bottom:16px}
    .act-bar{display:flex;justify-content:flex-end;margin-bottom:12px}
    .act-bar button{background:#5B7CFA;color:#fff;border:none;border-radius:6px;padding:10px 18px;font-size:14px;cursor:pointer}
    h1{font-size:20px;text-align:center;letter-spacing:3px}
    h2{font-size:16px;text-align:center;margin:8px 0 14px;letter-spacing:2px}
    .kv{display:flex;flex-wrap:wrap;gap:6px 20px;font-size:13px;margin-bottom:10px}
    table{width:100%;border-collapse:collapse;font-size:13px}
    th,td{border:1px solid #e5e7eb;padding:6px 8px}
    th{background:#f6f7f9}
    .c{text-align:center}.r{text-align:right}
    .sum{font-size:13px;margin-top:10px;display:flex;flex-direction:column;gap:4px}
    .amt{font-size:15px;color:#E5484D;font-weight:700}
    .meta{margin-top:12px;font-size:12px;color:#888;display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px}
    .badge{display:inline-block;background:#eef4ff;color:#3b5bdb;border-radius:10px;padding:2px 10px;font-size:12px}
    @media print{ .act-bar{display:none!important} .sheet{box-shadow:none;page-break-inside:avoid} }
  </style></head><body><div class="wrap">
  <div class="act-bar"><button onclick="window.print()">🖨 打印 / 存为 PDF</button></div>
  <div class="sheet">
    <h1>小莓ERP · 打印分享</h1>
    <h2>${escHtml(title)} ${escHtml(o.code || '')}</h2>
    <div class="kv">
      ${party ? `<span>${isSale ? '客户' : '供应商'}：<b>${escHtml(party)}</b></span>` : ''}
      <span>单据日期：${fmtTs(o.created_at)}</span>
      <span>分享时间：${fmtTs(t.created_at)}</span>
      <span>状态：<span class="badge">${statusLabel}</span></span>
    </div>
    <table><thead><tr>
      <th class="c">序号</th><th>商品名称</th><th class="c">单位</th><th class="r">数量</th><th class="r">单价</th><th class="r">金额</th>
    </tr></thead><tbody>${rowsHtml || `<tr><td colspan="6" style="text-align:center;color:#888;padding:14px">无明细</td></tr>`}</tbody></table>
    <div class="sum">
      <div>合计：<span class="amt">¥ ${total.toFixed(2)}</span>${settle > 0 ? `　已${isSale ? '收' : '付'}：¥ ${settle.toFixed(2)}　未${isSale ? '收' : '付'}：¥ ${due.toFixed(2)}` : ''}</div>
      ${o.note ? `<div>备注：${escHtml(o.note)}</div>` : ''}
    </div>
    <div class="meta"><span>小莓ERP${P3_HOST}</span><span>本页仅用于打印查看，请以正式单据为准</span></div>
  </div>
  </div></body></html>`;
}