// 公开分享单据 SSR 渲染（HTML 字符串）
// 出库方生成的短链 /share/:token 与签字确认 /share/:token [POST]
// 用法：getShareByToken 返回 { doc, share, signatures }，传给 renderShareHtml 输出 HTML。
import qrcode from './qrcode.js';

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

export function fmtTs(ts) {
  const d = new Date(ts);
  const p = x => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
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
    return `<div class="sig-cell" data-role="${role}">
      <div class="sig-label">${label}</div>
      <div class="sig-pad">
        <canvas width="360" height="120"></canvas>
        <input class="sig-name-input" placeholder="姓名">
        <button class="sig-btn" data-role="${role}">签字确认</button>
      </div>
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
  const fdt = (ts) => { const x = new Date(ts); const p = n => String(n).padStart(2, '0'); return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())} ${p(x.getHours())}:${p(x.getMinutes())}:${p(x.getSeconds())}`; };
  const evtLabels = { create: '创建分享', regen: '重新生成分享', sign: '签字', revoke: '撤销分享' };
  const evtRoles = { customer: '客户', handler: '经手人', reviewer: '复核' };
  const tlItems = (r.events || []).map(e => {
    const who = e.actor_name || (e.role ? `「${evtRoles[e.role] || e.role}」` : '');
    return `<div class="tl-item"><div>${escHtml(evtLabels[e.event] || e.event)}${who ? ` · ${escHtml(who)}` : ''}${e.detail ? `（${escHtml(e.detail)}）` : ''}</div><div class="tl-time">${fdt(e.created_at)}</div></div>`;
  }).join('');
  const underSignHint = stKey === 'signed'
    ? '<div style="margin-top:12px"><b style="color:#10B981">✅ 所需签字方已全部签署完成，本单电子签署完结。</b></div>'
    : `<div style="color:#666">当前等待 <b>${stepDefs[firstUnsigned >= 0 ? firstUnsigned : 0].label}</b> 签字</div>`;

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
    table{width:100%;border-collapse:collapse;margin:12px 0;font-size:13px}
    th,td{border:1px solid #888;padding:5px 8px}
    th{background:#f0f0f0;font-weight:600;text-align:left}
    .c{text-align:center}.r{text-align:right}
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
    .sig-pad{display:flex;flex-direction:column;gap:8px;flex:1}
    .sig-pad canvas{width:100%;height:90px;background:#fafafa;border:1px dashed #ccc;border-radius:4px;cursor:crosshair;touch-action:none}
    .sig-pad input{padding:7px 10px;border:1px solid #ddd;border-radius:6px;font-size:13px}
    .sig-btn{background:#E53935;color:#fff;border:none;padding:8px 0;border-radius:6px;font-size:13px;cursor:pointer;font-weight:600}
    .sig-btn:disabled{background:#aaa;cursor:not-allowed}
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
    @media (max-width:540px){.sign-block{grid-template-columns:1fr}}
    @media print{ .act-bar,.tip,.flow-steps{display:none!important} .sheet{box-shadow:none;page-break-inside:avoid} .sig-pad canvas{display:none} }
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
    <table><thead><tr>
      <th style="width:34px">序号</th><th style="width:84px">产品编号</th><th>产品名称</th><th>产品规格</th><th style="width:48px">单位</th>
      <th class="r" style="width:60px">数量</th><th class="r" style="width:80px">单价</th><th class="r" style="width:90px">金额</th><th>备注</th>
    </tr></thead><tbody>${rowsHtml || `<tr><td colspan="9" style="text-align:center;color:#888;padding:18px">无明细</td></tr>`}</tbody></table>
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
    <div style="font-size:14px;font-weight:600;margin-bottom:6px">📅 流转记录</div>
    <div class="tl">${tlItems || '<div style="color:#999;font-size:13px">暂无记录</div>'}</div>
  </div>
  <div style="text-align:center;font-size:12px;color:#888;padding:8px 0 24px">由 小莓ERP系统 · erp.mbbm.asia 在线生成</div>
  </div>
  <script>
  (function(){
    const cells = document.querySelectorAll('.sig-pad');
    cells.forEach(pad => {
      const c = pad.querySelector('canvas'), inp = pad.querySelector('.sig-name-input'), btn = pad.querySelector('.sig-btn');
      const ctx = c.getContext('2d'); ctx.lineWidth = 2; ctx.lineCap = 'round'; ctx.strokeStyle = '#111';
      let drawing = false, dirty = false;
      const pos = (e) => {
        const r = c.getBoundingClientRect();
        const t = e.touches ? e.touches[0] : e;
        return { x: (t.clientX - r.left) * (c.width / r.width), y: (t.clientY - r.top) * (c.height / r.height) };
      };
      const start = (e) => { e.preventDefault(); drawing = true; dirty = true; const p = pos(e); ctx.beginPath(); ctx.moveTo(p.x, p.y); };
      const move = (e) => { if (!drawing) return; e.preventDefault(); const p = pos(e); ctx.lineTo(p.x, p.y); ctx.stroke(); };
      const end = () => { drawing = false; };
      c.addEventListener('mousedown', start); c.addEventListener('mousemove', move);
      c.addEventListener('mouseup', end); c.addEventListener('mouseleave', end);
      c.addEventListener('touchstart', start, { passive: false }); c.addEventListener('touchmove', move, { passive: false }); c.addEventListener('touchend', end);
      btn.addEventListener('click', async () => {
        const name = inp.value.trim();
        if (!name) { alert('请填写姓名'); inp.focus(); return; }
        if (!dirty) { alert('请在画板上签字'); return; }
        btn.disabled = true; btn.textContent = '提交中…';
        const dataUrl = c.toDataURL('image/png');
        try {
          const r = await fetch(window.location.pathname, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ role: btn.dataset.role, name, image_data: dataUrl })
          });
          const d = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(d.error || '提交失败');
          location.reload();
        } catch (e) { alert('提交失败：' + e.message); btn.disabled = false; btn.textContent = '签字确认'; }
      });
    });
  })();
  </script></body></html>`;
}