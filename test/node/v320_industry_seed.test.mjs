// v3.20: 注册/开账「按行业预置账套初始化数据」（分类+仓库）单测
// 运行：node --experimental-sqlite test/node/v320_industry_seed.test.mjs
import { readFileSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import {
  createWarehouse, createCategory, listCategories, listWarehouses,
  seedWorkspaceByIndustry, listIndustries, normIndustry,
} from '../../worker/src/store.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');

let pass = 0, fail = 0;
function t(name, cond, extra='') {
  if (cond) { pass++; console.log('  ✅ '+name); }
  else { fail++; console.log('  ❌ '+name+(extra?'  '+extra:'')); }
}
const now = Date.now();

// 建一个 owner 及其「已建账套」骨架（仅 workspaces + members 两条基础行）
function mkWs(db, owner, name, industry){
  db.exec(`INSERT INTO users(id,email,name,biz_name,pass_hash,created_at) VALUES(${owner},'u${owner}@t','老板','商户','x',${now})`);
  db.exec(`INSERT INTO workspaces(name,type,owner_user_id,status,industry,created_at) VALUES('${name}','company',${owner},'initial','${industry}',${now})`);
  const wid = Number(db.raw.prepare(`SELECT id FROM workspaces WHERE owner_user_id=${owner}`).get().id);
  db.exec(`INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(${wid},${owner},'owner',${now})`);
  return wid;
}

async function main(){
  console.log('== 行业字典 ==');
  const inds = listIndustries();
  t('行业清单含 工程机械', inds.includes('工程机械'), JSON.stringify(inds));
  t('行业清单含 电商/其他 兜底', inds.includes('电商') && inds.includes('其他'));
  t('normIndustry 未知→其他', normIndustry('太空采矿')==='其他');
  t('normIndustry 空→其他', normIndustry('')==='其他');
  t('normIndustry 识别工程机械', normIndustry('工程机械')==='工程机械');

  console.log('\n[A] 工程机械预置（hub 中心库 + station 服务站 + 分类）');
  {
    const db = makeD1(); applySql(db, schema);
    const wid = mkWs(db, 1001, '中联重科内蒙服务站', '工程机械');
    const r = await seedWorkspaceByIndustry(db, wid, '工程机械');
    const cats = await listCategories(db, wid);
    const whs = await listWarehouses(db, wid);
    t('seeded=true', r.seeded===true);
    t('分类已预置(整机配件油品等>=5)', cats.length>=5, JSON.stringify(cats.map(c=>c.name)));
    t('仓库已预置2个(中心库+服务站)', whs.length===2, JSON.stringify(whs.map(w=>({name:w.name,kind:w.kind,code:w.code}))));
    const hub = whs.find(w=>w.kind==='hub'); const sta = whs.find(w=>w.kind==='station');
    t('中心库 kind=hub code=HUB', hub && hub.code==='HUB');
    t('服务站 parent 挂在中心库下', sta && Number(sta.parent_id)===Number(hub.id), JSON.stringify({hubId:hub&&hub.id,staParent:sta&&sta.parent_id}));
    // 幂等：再 seed 一次不应新增
    const r2 = await seedWorkspaceByIndustry(db, wid, '工程机械');
    const cats2 = await listCategories(db, wid); const whs2 = await listWarehouses(db, wid);
    t('幂等-二次不重复建分类/仓库', cats2.length===cats.length && whs2.length===whs.length && r2.seeded===false, `cats ${cats.length}->${cats2.length}, whs ${whs.length}->${whs2.length}`);
  }

  console.log('\n[B] 批发零售预置（普通总仓）');
  {
    const db = makeD1(); applySql(db, schema);
    const wid = mkWs(db, 1002, '便利店', '批发零售');
    const r = await seedWorkspaceByIndustry(db, wid, '批发零售');
    const cats = await listCategories(db, wid);
    const whs = await listWarehouses(db, wid);
    t('分类已预置', cats.length>0);
    t('总仓 plain', whs.length===1 && whs[0].kind==='plain' && whs[0].name==='总仓');
  }

  console.log('\n[C] 用户已有结构不覆盖（手动建分类/仓库后 seed 应跳过）');
  {
    const db = makeD1(); applySql(db, schema);
    const wid = mkWs(db, 1003, '已维护', '工程机械');
    await createCategory(db, wid, '自定义类', 0);
    await createWarehouse(db, wid, '自定义仓', '');
    const r = await seedWorkspaceByIndustry(db, wid, '工程机械');
    const cats = await listCategories(db, wid); const whs = await listWarehouses(db, wid);
    t('不新增分类/仓库（尊重用户已建）', r.seeded===false && cats.length===1 && whs.length===1, `cats=${cats.length} whs=${whs.length}`);
  }

  console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
  if (fail>0) process.exit(1);
}
main();
