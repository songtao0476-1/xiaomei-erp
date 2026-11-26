// 往来对账单自助门户 SSR（HTML 字符串）
// 出库方为某客户/供应商生成对账短链，对方免登录打开即见自己账上的往来明细与结余，可打印。
import { fmtTs, escHtml, num2chnSafe } from './shareRender.js';
import qrcode from './qrcode.js';

const DAY = 86400000;

// 电子对账单二维码：内容为对账短链完整 URL，扫码直达自助门户（无 DOM 依赖，输出内联 SVG）
function statementQrSvg(text) {
  try {
    const q = qrcode(0, 'M');
    q.addData(String(text));
    q.make();
    return q.createSvgTag(3, 4)
      .replace('<svg ', '<svg style="width:92px;height:92px;display:block" ');
  } catch (e) { return ''; }
}

function ageBucket(due, createdTs) {
  const age = Date.now() - Number(createdTs);
  if (age <= 30 * DAY) return '30天以内';
  if (age <= 60 * DAY) return '31-60天';
  if (age <= 90 * DAY) return '61-90天';
  return '90天以上';
}

export function renderStatementError(code) {
  const map = { not_found: '对账链接无效或不存在', revoked: '该对账链接已被作废', not_available: '暂无对账数据' };
  const msg = map[code] || '出错了';
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${msg} · 小莓ERP系统</title>
  <style>body{font-family:"PingFang SC",sans-serif;background:#f5f6f8;color:#222;margin:0;padding:40px 16px}
  .card{max-width:480px;margin:80px auto;background:#fff;border-radius:12px;padding:32px;box-shadow:0 4px 18px rgba(0,0,0,.06);text-align:center}
  h1{font-size:18px;margin:0 0 8px;color:#666} p{font-size:13px;color:#888;margin:0}</style></head>
  <body><div class="card"><h1>🧾 ${msg}</h1><p>如有疑问请联系对账单位。</p></div></body></html>`;
}

export function renderStatementHtml(st, pageUrl) {
  // P3-3：页脚域名不再写死生产域名 —— 按本次请求的实际地址（pageUrl）推导，
  // 本地 127.0.0.1 / 预览域名 / 自建域名都能真实呈现，解析失败则整段省略而不是给错误域名。
  const P3_HOST = (() => { try { const h = new URL(pageUrl).host; return h ? ` · ${String(h).replace(/[<>&"]/g, '')}` : ''; } catch (e) { return ''; } })();
  const p = st.party || {};
  const direction = st.direction || '应收';
  const orderRows = (st.orders || []).map(o => {
    const settled = Number(o.settle || 0);
    return `<tr>
      <td>${escHtml(o.code || ('#' + o.id))}</td>
      <td class="c">${fmtTs(o.date)}</td>
      <td class="r">${o.total.toFixed(2)}</td>
      <td class="r">${settled.toFixed(2)}</td>
      <td class="r">${o.due.toFixed(2)}</td>
      <td class="c">${escHtml(ageBucket(o.due, o.date))}</td>
    </tr>`;
  }).join('');
  const payRows = (st.payments || []).map(m => `<tr>
      <td class="c">${fmtTs(m.date)}</td>
      <td>${escHtml(m.method || '—')}</td>
      <td class="r">${m.amount.toFixed(2)}</td>
      <td>${escHtml(m.note || '')}</td>
    </tr>`).join('');
  const retRows = (st.returns || []).map(rr => `<tr>
      <td>${escHtml(rr.code || ('#' + rr.id))}</td>
      <td class="c">${fmtTs(rr.created_at)}</td>
      <td class="r">${Number(rr.total || 0).toFixed(2)}</td>
      <td>${escHtml(rr.reason || '')}</td>
    </tr>`).join('');
  const dueCls = st.due > 0 ? 'neg' : 'pos';
  const wsTitle = '往来对账单';
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escHtml(p.name || '')} · ${wsTitle}</title>
  <style>
    *{box-sizing:border-box;margin:0;padding:0}
    body{font-family:"PingFang SC","Microsoft YaHei",sans-serif;background:#f5f6f8;color:#111;line-height:1.5}
    .wrap{max-width:820px;margin:0 auto;padding:16px}
    .sheet{background:#fff;border-radius:10px;padding:26px 28px 18px;box-shadow:0 2px 12px rgba(0,0,0,.06);margin-bottom:16px}
    h1.co{font-size:22px;text-align:center;letter-spacing:4px;font-weight:700}
    h2.doc{font-size:16px;text-align:center;letter-spacing:6px;margin:6px 0 16px;color:#A3001D;font-weight:600}
    .headline{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;border-bottom:2px solid #111;padding-bottom:10px;margin-bottom:14px}
    .balance{display:flex;gap:18px;flex-wrap:wrap;font-size:13px;margin:4px 0 12px;color:#444}
    .balance b{color:#111}
    .bal-card{display:flex;justify-content:space-between;background:#FAFAFA;border:1px solid #eee;border-radius:8px;padding:12px 16px;margin-bottom:16px;flex-wrap:wrap;gap:8px}
    .bal-item{font-size:13px;color:#555}
    .bal-item .big{font-size:20px;font-weight:700}
    .bal-item .big.neg{color:#A3001D}.bal-item .big.pos{color:#15803D}
    table{width:100%;border-collapse:collapse;margin:8px 0 4px;font-size:13px}
    th,td{border:1px solid #999;padding:6px 8px}
    th{background:#f0f0f0;font-weight:600;text-align:left}
    .c{text-align:center}.r{text-align:right}
    .sec{font-size:15px;font-weight:700;margin:18px 0 6px;display:flex;align-items:center;gap:8px}
    .sec:first-child{margin-top:4px}
    .tag{display:inline-block;padding:1px 8px;border-radius:10px;font-size:12px;background:#fbe9eb;color:#A3001D;margin-left:6px}
    .note{margin-top:8px;font-size:12px;color:#888}
    .sumline{display:flex;justify-content:space-between;font-size:13px;margin-top:6px}
    .grand{display:flex;justify-content:space-between;border-top:2px solid #111;margin-top:12px;padding-top:10px;font-weight:700;font-size:15px}
    .actions{text-align:right;margin-top:6px}
    .actions button{background:#fff;border:1px solid #A3001D;color:#A3001D;padding:7px 18px;border-radius:7px;font-size:13px;cursor:pointer}
    .actions button:hover{background:#A3001D;color:#fff}
    .foot{text-align:center;font-size:12px;color:#888;padding:6px 0 26px}
    .empty td{text-align:center;color:#999;padding:14px}
    @media print{.actions,.foot{display:none} body{background:#fff} .sheet{box-shadow:none;border:none} .bal-card{break-inside:avoid}}
  </style></head><body><div class="wrap">
  <div class="sheet">
    <h1 class="co">${escHtml(p.name || '往来单位')}</h1>
    <h2 class="doc">${wsTitle} · ${escHtml(direction)}对账</h2>
    <div class="headline"><div><div>单位：<b>${escHtml(p.name || '—')}</b></div><div style="margin-top:6px;font-size:12px;color:#666">生成时间：${fmtTs(st.generated_at)}</div></div>
      ${pageUrl ? `<div style="text-align:center;border:1px dashed #ccc;border-radius:8px;padding:6px 8px">${statementQrSvg(pageUrl)}<div style="font-size:11px;color:#888;margin-top:3px">扫码查看电子对账单</div></div>` : ''}
    </div>
    <div class="balance">
      <span>联系人：${escHtml(p.contact || '—')}</span>
      <span>电话：${escHtml(p.phone || '—')}</span>
      ${p.address ? `<span>地址：${escHtml(p.address)}</span>` : ''}
    </div>
    <div class="bal-card">
      <div class="bal-item">往来总额<div class="big">¥ ${st.total.toFixed(2)}</div></div>
      <div class="bal-item">已${direction === '应收' ? '收' : '付'}款<div class="big pos">¥ ${st.settled.toFixed(2)}</div></div>
      ${st.return_total > 0 ? `<div class="bal-item">退货冲减<div class="big pos">¥ ${st.return_total.toFixed(2)}</div></div>` : ''}
      <div class="bal-item">${direction === '应收' ? '应收未收' : '应付未付'}<div class="big ${dueCls}">¥ ${st.due.toFixed(2)}</div></div>
    </div>
    <div class="sec">📄 往来单据（${st.order_count} 张）<span class="tag">${direction}</span></div>
    <table><thead><tr><th>单号</th><th class="c">日期</th><th class="r">金额</th><th class="r">已${direction === '应收' ? '收' : '付'}</th><th class="r">${direction === '应收' ? '未收' : '未付'}</th><th class="c">账龄</th></tr></thead>
      <tbody>${orderRows || `<tr class="empty"><td colspan="6">暂无可对账单据</td></tr>`}</tbody></table>
    <div class="sumline"><span>往来总额</span><span>¥ ${st.total.toFixed(2)}</span></div>
    <div class="sumline"><span>已${direction === '应收' ? '收' : '付'}</span><span>¥ ${st.settled.toFixed(2)}</span></div>
    ${st.return_total > 0 ? `<div class="sumline"><span>退货冲减</span><span>¥ ${st.return_total.toFixed(2)}</span></div>` : ''}
    <div class="grand"><span>${direction === '应收' ? '应收余额' : '应付余额'}</span><span class="${dueCls}">¥ ${st.due.toFixed(2)}</span></div>
  </div>

  ${(st.payments || []).length ? `<div class="sheet">
    <div class="sec">💰 收付款记录（${(st.payments || []).length} 笔）</div>
    <table><thead><tr><th class="c">日期</th><th>方式</th><th class="r">金额</th><th>备注</th></tr></thead>
      <tbody>${payRows}</tbody></table>
  </div>` : ''}

  ${retRows ? `<div class="sheet">
    <div class="sec">↩️ 退货记录（${(st.returns || []).length} 笔）</div>
    <table><thead><tr><th>单号</th><th class="c">日期</th><th class="r">金额</th><th>原因</th></tr></thead>
      <tbody>${retRows}</tbody></table>
  </div>` : ''}

  <div class="actions"><button onclick="window.print()">🖨 打印 / 存为 PDF</button></div>
  <div class="foot">本对账单由 小莓ERP系统${P3_HOST} 实时生成 · 如有疑问请联系对账单位</div>
  </div></body></html>`;
}
