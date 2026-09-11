// 销售单打印版式本地预览渲染（离线，无需线上/登录）
// 运行：node test/node/render_sale_print_preview.mjs
// 用途：把 openPrintOrder 的销售单模板用样例数据渲染成 HTML，供首长核对版式（表头/表体/签字/页脚/二维码）。
import { writeFileSync } from 'node:fs';

// —— 样例数据（模拟 /api/sales/:id/print 返回）——
const d = {
  id: 990018, code: 'XS-20260910-003', created_at: Date.now(),
  customer_id: 12, customer_name: '中联重科内蒙服务站', customer_phone: '13800001234',
  warehouse_name: '中心库', warehouse_location: '内蒙古自治区呼和浩特市金山开发区',
  machine_model_name: 'ZE215E', machine_no: 'ZE215E-0176',
  receiver_name: '李工', maker_name: '丛松涛',
  note: '本单为服务站日常配件领用出库，含液压滤芯与油封总成；客户已电话确认，货款月结。',
  total: 1020, settle: 0, due: 1020, qty_total: 6, print_count: 3,
  items: [
    { product_id: 1, product_name: '液压滤芯', material_code: 'WL-1001', sku: 'WL-1001', spec: 'Φ120×80', unit: '个', base_unit: '个', qty: 4, price: 200, subtotal: 800 },
    { product_id: 2, product_name: '油封总成', material_code: '', sku: 'SKU-ONLY-9', spec: 'TC-50×72×8', unit: '套', base_unit: '套', qty: 2, price: 110, subtotal: 220 },
  ],
};
const cfg = { co: '中联重科内蒙服务站', tel: '400-800-1234', addr: '内蒙古自治区呼和浩特市金山开发区服务中心', foot: '', size: 'A4', showPrice: 1 };
const isSale = true;

// —— 与 web/index.html 同源的辅助 ——
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = n => Number(n || 0).toLocaleString('zh-CN');
const num2chn = n => `人民币${Number(n || 0).toFixed(2)}元`;
const printFmtDate = ts => { const x = new Date(ts); const p = v => String(v).padStart(2, '0'); return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}`; };
const printQtyCell = it => num(it && it.qty);
const qrDataURL = txt => { // 用在线占位二维码（预览用）
  return `https://api.qrserver.com/v1/create-qr-code/?size=140x140&data=${encodeURIComponent(txt)}`;
};

const partyName = d.customer_name || '散客';
const partyTel = d.customer_phone || '';
const whName = d.warehouse_name || '', whLoc = d.warehouse_location || '';
const total = Number(d.total || 0), due = Number(d.due || 0), settle = Number(d.settle || 0);
const printCount = Number(d.print_count || 0); // 已打印次数，版式回显「第 N 次打印」
const stmtQrImg = qrDataURL('https://erp.mbbm.asia/s/statement-demo-token');

const cellCode = it => esc(it.material_code || it.sku || it.barcode || '');
const rows = (d.items || []).map((it, i) => `<tr>
    <td class="c">${i + 1}</td>
    <td class="c">${cellCode(it)}</td>
    <td class="l">${esc(it.product_name || '')}${(!it.material_code && it.sku) ? `<span class="mut">${esc(it.sku)}</span>` : ''}</td>
    <td class="c">${esc(it.unit || it.base_unit || '')}</td>
    <td class="r">${Number(it.price).toFixed(2)}</td>
    <td class="r">${printQtyCell(it)}</td>
    <td class="r">${Number(it.subtotal || it.qty * it.price).toFixed(2)}</td></tr>`).join('');

const doc = `<!doctype html><html><head><meta charset="utf-8">
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:"PingFang SC","Microsoft YaHei",sans-serif;color:#111;background:#eef0f4;padding:20px}
  @page{size:A4;margin:12mm}
  .sheet{width:100%;max-width:186mm;margin:0 auto;background:#fff;padding:16px 18px;box-shadow:0 2px 12px rgba(0,0,0,.08)}
  h1.co{font-size:20px;text-align:center;letter-spacing:2px}
  .meta-co{text-align:center;font-size:12px;color:#555;margin:4px 0 2px}
  h2.title{text-align:center;font-size:17px;margin:6px 0 4px;border-bottom:2px solid #111;padding-bottom:4px}
  .row{display:flex;justify-content:space-between;font-size:13px;margin:3px 0}
  .kv{display:flex;gap:18px;font-size:13px;margin:4px 0;flex-wrap:wrap}
  .kv b{font-weight:600}
  .kv.mach{background:#f5f8ff;border:1px solid #d6e2fb;border-radius:4px;padding:5px 10px;margin:6px 0}
  .kv.mach b{color:#1d5fd0}
  .party{font-size:14px;color:#111}
  .note{margin-top:8px;font-size:13px;color:#333;background:#fafafa;border-left:3px solid #999;padding:6px 10px;border-radius:0 4px 4px 0}
  .note b{color:#111}
  table{width:100%;border-collapse:collapse;margin-top:8px;font-size:13px}
  th,td{border:1px solid #444;padding:5px 6px;text-align:left;overflow-wrap:anywhere;word-break:break-word}
  tr{page-break-inside:avoid}
  th{background:#eee;font-weight:600}
  .c{text-align:center}.r{text-align:right}.l{text-align:left}
  .mut{color:#888;font-size:11px;margin-left:4px}
  .sums{margin-top:8px;font-size:13px}
  .sums .line{display:flex;justify-content:space-between;padding:3px 0}
  .total{border-top:2px solid #111;margin-top:6px;padding-top:6px;font-weight:700}
  .cap{font-size:13px;margin-top:10px}
  .foot{margin-top:26px;display:flex;justify-content:space-between;font-size:13px}
  .foot .bl{width:45%}
  .foot .underline{display:inline-block;min-width:120px;border-bottom:1px solid #444;height:18px}
</style></head>
<body><div class="sheet">
  <h1 class="co">${esc(cfg.co || '')}</h1>
  ${cfg.tel || cfg.addr ? `<div class="meta-co">${[cfg.tel && ('电话:' + cfg.tel), cfg.addr && ('地址:' + cfg.addr)].filter(Boolean).join('　')}</div>` : ''}
  <h2 class="title">${isSale ? '销 售 出 库 单' : '采 购 入 库 单'}</h2>
  <div class="row"><span>单据编号：<b>${esc(d.code || '')}</b></span><span>日期：${printFmtDate(d.created_at)}</span>${printCount > 0 ? `<span>打印次数：第 <b style="color:#A3001D">${printCount}</b> 次</span>` : ''}</div>
  <div class="kv">
    <span>客户名称：<b class="party">${esc(partyName)}</b></span>
    ${partyTel ? `<span>电话：${esc(partyTel)}</span>` : ''}
    ${whName ? `<span>仓库：${esc(whName)}</span>` : ''}
    ${whLoc ? `<span>仓库地址：${esc(whLoc)}</span>` : ''}
  </div>
  ${(d.machine_model_name || d.machine_no) ? `<div class="kv mach">
    ${d.machine_model_name ? `<span>机型：<b>${esc(d.machine_model_name)}</b></span>` : ''}
    ${d.machine_no ? `<span>机号：<b>${esc(d.machine_no)}</b></span>` : ''}
  </div>` : ''}
  <table>
    <thead><tr><th style="width:26px">序号</th><th style="width:15%">编码</th><th>物料名称</th><th style="width:13%">单位</th><th class="r" style="width:68px">单价</th><th class="r" style="width:60px">数量</th><th class="r" style="width:78px">金额</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <div class="sums">
    <div class="line"><span>共 ${num(d.qty_total || 0)} ${(d.items && d.items[0] ? (d.items[0].base_unit || '个') : '')} · ${(d.items || []).length} 项</span></div>
    <div class="line total"><span>合计金额（大写）：${num2chn(total)}</span><span>￥${total.toFixed(2)}</span></div>
    ${isSale ? `<div class="line"><span>已收款：￥${settle.toFixed(2)}</span><span>未收款（应收）：￥${due.toFixed(2)}</span></div>` : ''}
  </div>
  ${d.note ? `<div class="note"><b>备注：</b>${esc(d.note)}</div>` : ''}
  <div class="cap">本单所列商品经清点无误后签收；如有异议请在 ${new Date().toISOString().slice(0, 10)} 前提出。</div>
  ${isSale && stmtQrImg ? `<div style="display:flex;align-items:center;justify-content:flex-start;gap:12px;margin-top:14px"><img src="${stmtQrImg}" style="width:74px;height:74px;display:block"><div style="font-size:12px;color:#555;line-height:1.7"><b>扫码查看电子对账单</b><br><span style="font-size:10px;color:#888">免登录 · 核对往来/应收明细</span></div></div>` : ''}
  <div class="foot">${(() => {
    const makerName = esc(d.maker_name || ''); const receiverName = esc(d.receiver_name || '');
    const makerShown = makerName ? `<b>${makerName}</b>` : '<span class="underline"></span>';
    const recvShown = receiverName ? `<b>${receiverName}</b>` : '<span class="underline"></span>';
    return `
      <div class="bl" style="width:32%">${isSale ? '制单人' : '制单/采购员'}：${makerShown}</div>
      <div class="bl" style="width:32%">${isSale ? '领料人' : '收货人'}：${recvShown}</div>
      <div class="bl" style="width:32%">${isSale ? '客户签字' : '仓库验收'}：<span class="underline"></span></div>`;
  })()}</div>
  ${(() => {
    const parts = [];
    if (cfg.addr) parts.push(`地址：${esc(cfg.addr)}`);
    if (cfg.tel) parts.push(`服务电话：${esc(cfg.tel)}`);
    const line = parts.length ? parts.join('　|　') : (cfg.foot ? esc(cfg.foot) : '');
    return line ? `<div style="text-align:center;font-size:12px;color:#444;margin-top:16px;border-top:1px solid #ccc;padding-top:6px">${line}</div>` : '';
  })()}
</div></body></html>`;

writeFileSync('outputs/销售单打印版式预览_20260911.html', doc, 'utf8');
console.log('已生成 outputs/销售单打印版式预览_20260911.html');
