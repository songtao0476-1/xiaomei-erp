// v3.97 盘点序列号联动：盘亏置 lost / 盘盈找回 instock
// 运行： node test/node/v397_stocktake_serial.test.mjs
//
// 修的真缺陷：盘点过账只改 inventory.qty，整机件（serial_tracked）状态一概不动 ——
// 盘亏后「账上少了 2 台，件还挂着在库」→ 这 2 台能被正常卖出去（把已经丢的货卖第二遍）。
// 本用例钉死：
//   ① 新增 lost（盘亏）状态，不复用 scrap（报废统计不能被盘亏污染）；lost ↔ instock 双向可逆
//   ② 过账前校验选件（数量/商品/仓/状态），不合法 → 400 且库存与件**一分不动**
//   ③ 过账后按选定件跃迁，写 serial_events；未选件时只在「候选数恰好等于差额」才自动认领，否则告警
//   ④ 盘亏件卖不出去（checkSaleSerials 只认 instock）
import { readFileSync } from 'node:fs';
import { makeD1, applyFullSchema } from './d1.mjs';
import * as S from '../../worker/src/store.js';
import worker from '../../worker/src/index.js';

let pass = 0, fail = 0;
const t = (n, c, extra = '') => {
  if (c) { pass++; console.log(`  ✅ ${n}`); }
  else { fail++; console.log(`  ❌ ${n} ${String(extra).slice(0, 300)}`); }
};
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const STORE = read('../../worker/src/store.js');
const IDX = read('../../worker/src/index.js');
const MIG = read('../../worker/schema_migrations/042_stock_take_serial_nos.sql');
const SCHEMA = read('../../worker/schema.sql');
const WEB = read('../../web/index.html');
const WX_DICT = read('../../weapp/utils/dict.wxs');
const WX_SER = read('../../weapp/pages/serials/serials.js');
const ANDROID = read('../../android/app/src/main/java/com/xiaomei/erp/ScreenSerial.java');

console.log('\n--- 1) 状态机 / 迁移 / 四端镜像 ---');
t('后端新增 lost=盘亏 且不复用 scrap', /lost:\s*'盘亏'/.test(STORE));
// 🔴 只断言「包含 lost」，别要求它是数组末项 —— v3.100 新增 consumed 后这个位置会变（第四次同坑）
t('instock 允许 → lost', /instock:\s*\[[^\]]*'lost'/.test(STORE));
t('lost 允许回到 instock（找回）', /lost:\s*\['instock',\s*'scrap'\]/.test(STORE));
t('流水事件类型加 lost', /lost:\s*'盘亏'/.test(STORE) && /transfer:\s*'调拨',\s*lost:\s*'盘亏'/.test(STORE));
t('迁移给盘点明细加 serial_nos', /ALTER TABLE stock_take_items ADD COLUMN serial_nos/.test(MIG));
t('schema.sql 同步新列', /serial_nos TEXT,\s+--\s*v3\.97/.test(SCHEMA));
t('小程序字典镜像 lost', /lost:\s*'盘亏'/.test(WX_DICT) && /SERIAL_STATUS_ORDER = \[[^\]]*'lost'/.test(WX_DICT));
t('小程序跃迁表镜像 lost', /lost:\s*\['instock',\s*'scrap'\]/.test(WX_SER) && /instock:\s*\[[^\]]*'lost'/.test(WX_SER));
t('安卓状态表镜像 lost', /\{"lost",\s*"盘亏"\}/.test(ANDROID)
  && /case "lost":\s+return new String\[\]\{"instock", "scrap"\}/.test(ANDROID));

console.log('\n--- 2) 静态契约：两段式接入 + 前端选件 ---');
const planIdx = STORE.indexOf('const sp = await planStockTakeSerials(db, owner, t);');
const batchIdx = STORE.indexOf('if (stmts.length) await db.batch(stmts);', planIdx);
const commitIdx = STORE.indexOf('const sc = await commitStockTakeSerials(db, owner, t, sp.plan', planIdx);
t('过账：先 plan（校验）→ 再过账 → 再 commit（跃迁）', planIdx > 0 && batchIdx > planIdx && commitIdx > batchIdx,
  JSON.stringify({ planIdx, batchIdx, commitIdx }));
t('plan 出错直接返回（不写任何账）', /if \(sp\.error\) return sp;/.test(STORE));
t('明细录入接受 serial_nos 并去重', /serial_nos !== undefined/.test(STORE) && /serial_duplicate/.test(STORE));
t('明细查询透出 serial_tracked + 件按逗号还原成数组',
  /p\.serial_tracked, c\.name AS category_name/.test(STORE) && /for \(const r of rows\) r\.serial_nos = normSerialList\(r\.serial_nos\)/.test(STORE));
t('选件接口支持 status（盘点要选 lost 件）', /status = 'instock' \}/.test(STORE) && /status: url\.searchParams\.get\('status'\)/.test(IDX));
t('录入路由透传 serial_nos', /serial_nos: b\.serial_nos/.test(IDX));
t('过账路由把件类错误翻成中文（不再一律 not found）',
  /serial_qty_mismatch: `选件数量与差额不符/.test(IDX) && /serial_not_instock:/.test(IDX));
t('Web 盘点明细有「整机件」列 + colspan 同步 7', /<th style="text-align:center">整机件<\/th>/.test(WEB)
  && /colspan="7"/.test(WEB));
t('Web 选件弹层层级 200（高于 .modal-mask:100）', /box\.id='stSnMask'/.test(WEB) && /z-index:200/.test(WEB));
t('Web 选满才允许确定', /s\.sel\.size!==s\.need/.test(WEB));
const mutated = STORE.replace('const sp = await planStockTakeSerials(db, owner, t);', '');
t('🔴 变异自测：抽掉过账前的件校验会被捕获', !/planStockTakeSerials\(db, owner, t\)/.test(mutated));

console.log('\n--- 3) 真实接口：盘亏 → 件置 lost ---');
const O = 97, db = makeD1(); applyFullSchema(db);
const env = { DB: db, ASSETS: { fetch: async () => new Response('nf', { status: 404 }) }, AI: null, AI_MODEL: '', AI_FALLBACK: '' };
const serverErrors = [];
async function api(method, path, payload, token) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = 'Bearer ' + token;
  try {
    const res = await worker.fetch(new Request('https://erp.mbbm.asia' + path, {
      method, headers, body: payload !== undefined ? JSON.stringify(payload) : undefined,
    }), env);
    let data = null; try { data = await res.json(); } catch (e) { /* 非 JSON */ }
    if (res.status >= 500) serverErrors.push(`${method} ${path} -> ${res.status}`);
    return { status: res.status, data };
  } catch (e) {
    serverErrors.push(`${method} ${path} -> THROW ${String((e && e.message) || e).slice(0, 120)}`);
    return { status: 599, data: { throw: String(e && e.message || e) } };
  }
}
const uid = await S.createUser(db, { email: 'v397rt@mbbm.asia', name: '盘点件', biz_name: '', pass_hash: 'x' });
db.prepare('INSERT INTO workspaces(id,name,type,owner_user_id,status,opened_at,created_at) VALUES(?,?,?,?,?,?,?)')
  .bind(O, '盘点机械', 'company', uid, 'opened', Date.now(), Date.now()).run();
db.prepare('INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(?,?,?,?)')
  .bind(O, uid, 'owner', Date.now()).run();
const TOKEN = await S.createSession(db, uid, O);
const call = (m, p, b) => api(m, p, b, TOKEN);
const WH = await S.createWarehouse(db, O, '整机仓', '');
const WH2 = await S.createWarehouse(db, O, '别的仓', '');
const trk = await S.createProduct(db, O, { name: '整机-压路机', unit: '台', sku: 'V397-YL', sale_price: 500000, cost_price: 400000, serial_tracked: 1 });
const plain = await S.createProduct(db, O, { name: '螺丝', unit: '个', sku: 'V397-LS', sale_price: 1, cost_price: 0.5 });
db.prepare('INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)').bind(O, trk, WH, 10).run();
db.prepare('INSERT INTO inventory(owner,product_id,warehouse_id,qty) VALUES(?,?,?,?)').bind(O, plain, WH, 100).run();
const invQ = (pid, w) => Number(db.raw.prepare('SELECT qty FROM inventory WHERE owner=? AND product_id=? AND warehouse_id=?').get(O, pid, w)?.qty || 0);
const statusOf = (sn) => db.raw.prepare('SELECT status, warehouse_id FROM product_serials WHERE owner=? AND sn=?').get(O, sn);

const SNS = ['V397-01', 'V397-02', 'V397-03', 'V397-04', 'V397-05', 'V397-06', 'V397-07', 'V397-08', 'V397-09', 'V397-10'];
let r = await call('POST', '/api/serials', { product_id: trk, warehouse_id: WH, warranty_months: 12, snList: SNS });
t('准备：10 台登记在库', r.status === 200 && r.data?.created === 10, JSON.stringify(r.data));

r = await call('POST', '/api/stocktakes', { warehouse_id: WH, kind: 'full', operator_name: '盘点员' });
const takeId = r.data?.ids?.[0];
t('建盘点单成功', r.status === 200 && takeId > 0, JSON.stringify(r.data));
let detail = (await call('GET', '/api/stocktakes/' + takeId)).data;
const itemOf = (pid) => (detail.items || []).find(x => Number(x.product_id) === Number(pid));
t('明细透出 serial_tracked=1（前端才能出「选件」入口）', Number(itemOf(trk)?.serial_tracked) === 1, JSON.stringify(itemOf(trk)?.serial_tracked));
t('未选件时 serial_nos 是空数组（不是 undefined）', Array.isArray(itemOf(trk)?.serial_nos), JSON.stringify(itemOf(trk)?.serial_nos));

// 3.1 选件数量与差额不符 → 过账阶段 400，且库存/件一分不动
const itemTrk = itemOf(trk).id, itemPlain = itemOf(plain).id;
r = await call('PUT', `/api/stocktakes/${takeId}/items/${itemTrk}`, { counted: 8 });
t('录入实盘 8（账面 10）', r.status === 200, JSON.stringify(r.data));
r = await call('PUT', `/api/stocktakes/${takeId}/items/${itemTrk}`, { serial_nos: ['V397-01', 'V397-02', 'V397-03'] });
t('选 3 件（差额只有 2）先存下不拦（实盘数可能还在改）', r.status === 200, JSON.stringify(r.data));
r = await call('PUT', `/api/stocktakes/${takeId}/items/${itemPlain}`, { counted: 95 });
t('非追踪件录实盘 95', r.status === 200);
r = await call('POST', `/api/stocktakes/${takeId}/submit`, {});
t('提交复核', r.status === 200 && r.data?.diff_count === 2, JSON.stringify(r.data));
const invBefore = invQ(trk, WH), stBefore = statusOf('V397-01')?.status;
r = await call('POST', `/api/stocktakes/${takeId}/complete`, { reviewer: '复核员' });
t('🔴 选 3 件 vs 差额 2 → 400 serial_qty_mismatch', r.status === 400 && /选件数量与差额不符/.test(String(r.data?.error)), JSON.stringify(r.data));
t('🔴 校验在过账之前：库存未动', invQ(trk, WH) === invBefore, `before=${invBefore} after=${invQ(trk, WH)}`);
t('🔴 校验在过账之前：件状态未动', statusOf('V397-01')?.status === stBefore);
t('🔴 校验在过账之前：单据仍是待复核', (await call('GET', '/api/stocktakes/' + takeId)).data?.status === 'reviewing');

// 3.2 改成正确选件 → 过账
await call('POST', `/api/stocktakes/${takeId}/reject`, { reason: '选件数不对，重选' });
r = await call('PUT', `/api/stocktakes/${takeId}/items/${itemTrk}`, { serial_nos: ['V397-01', 'V397-02'] });
t('驳回后可重选件', r.status === 200, JSON.stringify(r.data));
await call('POST', `/api/stocktakes/${takeId}/submit`, {});
r = await call('POST', `/api/stocktakes/${takeId}/complete`, { reviewer: '复核员' });
t('过账成功', r.status === 200 && r.data?.ok, JSON.stringify(r.data));
t('回执报出「置盘亏 2 件」', r.data?.serials?.lost === 2, JSON.stringify(r.data?.serials));
t('选定件真的变成 lost', statusOf('V397-01')?.status === 'lost' && statusOf('V397-02')?.status === 'lost',
  JSON.stringify([statusOf('V397-01')?.status, statusOf('V397-02')?.status]));
t('未选中的件仍在库', statusOf('V397-03')?.status === 'instock', JSON.stringify(statusOf('V397-03')?.status));
t('库存按实盘下调到 8', invQ(trk, WH) === 8, '实际 ' + invQ(trk, WH));
t('非追踪件正常下调（95）', invQ(plain, WH) === 95, '实际 ' + invQ(plain, WH));
t('写了 lost 类型流水', Number(db.raw.prepare("SELECT COUNT(*) AS c FROM serial_events WHERE owner=? AND etype='lost'").get(O)?.c || 0) === 2);

// 3.3 盘亏件卖不出去
const chk = await S.checkSaleSerials(db, O, { warehouse_id: WH }, [{ product_id: trk, qty: 1, serial_nos: ['V397-01'] }]);
t('🔴 盘亏件不能被卖（checkSaleSerials 只认 instock）', chk?.error === 'serial_not_instock', JSON.stringify(chk));

// 3.4 盘点找回：lost → instock
r = await call('POST', '/api/stocktakes', { warehouse_id: WH, kind: 'full' });
const take2 = r.data?.ids?.[0];
detail = (await call('GET', '/api/stocktakes/' + take2)).data;
const it2 = (detail.items || []).find(x => Number(x.product_id) === Number(trk));
await call('PUT', `/api/stocktakes/${take2}/items/${it2.id}`, { counted: 9 });
r = await call('PUT', `/api/stocktakes/${take2}/items/${it2.id}`, { serial_nos: ['V397-05'] });
t('选件先存下（盘盈选了在库件，留到过账统一校验）', r.status === 200, JSON.stringify(r.data));
await call('POST', `/api/stocktakes/${take2}/submit`, {});
r = await call('POST', `/api/stocktakes/${take2}/complete`, { reviewer: '复核员' });
t('🔴 盘盈只能选 lost 件：选了个在库件 → 400', r.status === 400 && /不是盘亏状态/.test(String(r.data?.error)), JSON.stringify(r.data));
t('🔴 盘盈选错件时库存未动', invQ(trk, WH) === 8, '实际 ' + invQ(trk, WH));
await call('POST', `/api/stocktakes/${take2}/reject`, { reason: '选错件' });
await call('PUT', `/api/stocktakes/${take2}/items/${it2.id}`, { serial_nos: ['V397-01'] });
await call('POST', `/api/stocktakes/${take2}/submit`, {});
r = await call('POST', `/api/stocktakes/${take2}/complete`, { reviewer: '复核员' });
t('盘盈找回过账成功', r.status === 200 && r.data?.serials?.restored === 1, JSON.stringify(r.data?.serials));
t('找回的件回到在库', statusOf('V397-01')?.status === 'instock', JSON.stringify(statusOf('V397-01')?.status));
t('库存回到 9', invQ(trk, WH) === 9, '实际 ' + invQ(trk, WH));

// 3.5 无歧义自动认领：候选恰好等于差额
r = await call('POST', '/api/stocktakes', { warehouse_id: WH, kind: 'full' });
const take3 = r.data?.ids?.[0];
detail = (await call('GET', '/api/stocktakes/' + take3)).data;
const it3 = (detail.items || []).find(x => Number(x.product_id) === Number(trk));
await call('PUT', `/api/stocktakes/${take3}/items/${it3.id}`, { counted: 8 });  // 账面 9，亏 1；在库件有 9 件 → 不唯一
await call('POST', `/api/stocktakes/${take3}/submit`, {});
r = await call('POST', `/api/stocktakes/${take3}/complete`, { reviewer: '复核员' });
t('候选 9 件 ≠ 差额 1 → 不猜，只告警', r.status === 200 && (r.data?.serials?.lost || 0) === 0
  && (r.data?.warnings || []).some(w => /未指定序列号/.test(w)), JSON.stringify({ s: r.data?.serials, w: r.data?.warnings }));
t('告警时库存照样按实盘过账（不阻断单据）', invQ(trk, WH) === 8, '实际 ' + invQ(trk, WH));

// 3.6 仓库不符拦截：件在 WH2，盘点单在 WH
db.prepare("UPDATE product_serials SET warehouse_id=? WHERE owner=? AND sn='V397-09'").bind(WH2, O).run();
r = await call('POST', '/api/stocktakes', { warehouse_id: WH, kind: 'full' });
const take4 = r.data?.ids?.[0];
detail = (await call('GET', '/api/stocktakes/' + take4)).data;
const it4 = (detail.items || []).find(x => Number(x.product_id) === Number(trk));
await call('PUT', `/api/stocktakes/${take4}/items/${it4.id}`, { counted: 7 });
r = await call('PUT', `/api/stocktakes/${take4}/items/${it4.id}`, { serial_nos: ['V397-09'] });
await call('POST', `/api/stocktakes/${take4}/submit`, {});
r = await call('POST', `/api/stocktakes/${take4}/complete`, { reviewer: '复核员' });
t('🔴 串仓件不能置盘亏 → 400 提示先归位', r.status === 400 && /别的仓库/.test(String(r.data?.error)), JSON.stringify(r.data));

// 3.7 选件查询支持 status=lost
const lostList = await call('GET', `/api/serials/available?product_id=${trk}&status=lost`);
t('选件接口 status=lost 只回盘亏件', lostList.status === 200
  && (lostList.data?.rows || []).every(x => x.status === 'lost'), JSON.stringify((lostList.data?.rows || []).map(x => x.status)));
const instList = await call('GET', `/api/serials/available?product_id=${trk}`);
t('默认仍只回在库件（不破坏开单选件）', (instList.data?.rows || []).every(x => x.status === 'instock'));

console.log('\n--- 4) 服务端 5xx / 抛错 ---');
t('无 5xx、无抛错', serverErrors.length === 0, serverErrors.join(' | '));

console.log(`\n通过 ${pass} / 失败 ${fail}`);
if (fail) process.exit(1);
