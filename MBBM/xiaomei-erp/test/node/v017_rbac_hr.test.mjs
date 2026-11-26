// v3.17 RBAC + HR 综合冒烟
import { readFileSync, readdirSync } from 'node:fs';
import { makeD1, applySql } from './d1.mjs';
import * as S from '../../worker/src/store.js';

const schema = readFileSync(new URL('../../worker/schema.sql', import.meta.url), 'utf8');
const migDir = new URL('../../worker/schema_migrations/', import.meta.url);
const migs = readdirSync(migDir).filter(f => /^\d\d\d_.*\.sql$/.test(f)).sort();

let pass = 0, fail = 0;
function t(name, cond, extra = '') { if (cond) { pass++; console.log(`  ✅ ${name}`); } else { fail++; console.log(`  ❌ ${name} ${extra}`); } }

async function main() {
  const db = makeD1();
  applySql(db, schema);
  for (const f of migs) applySql(db, readFileSync(new URL(f, migDir), 'utf8'));
  const O = 31;
  // 建 owner 用户 + owner 成员
  const ownerUid = await S.createUser(db, { email: 'boss@mbbm.asia', name: '老板', biz_name: '', pass_hash: 'x' });
  db.prepare(`INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(?,?,?,?)`).bind(O, ownerUid, 'owner', Date.now()).run();
  const aUid = await S.createUser(db, { email: 'a@mbbm.asia', name: '员工甲', biz_name: '', pass_hash: 'x' });
  db.prepare(`INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(?,?,?,?)`).bind(O, aUid, 'operator', Date.now()).run();
  const vUid = await S.createUser(db, { email: 'v@mbbm.asia', name: '只读', biz_name: '', pass_hash: 'x' });
  db.prepare(`INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(?,?,?,?)`).bind(O, vUid, 'viewer', Date.now()).run();

  // ===== [A] RBAC 引擎（v3.18：operator 默认全动作保开箱即用；矩阵可收紧；viewer 真只读）=====
  t('owner 恒全放行', (await S.hasPerm(db,O,'owner','sale','delete'))===true && (await S.hasPerm(db,O,'owner','rbac','delete'))===true);
  t('viewer 默认只读(有view无delete/audit)', (await S.hasPerm(db,O,'viewer','sale','view'))===true && (await S.hasPerm(db,O,'viewer','sale','delete'))===false && (await S.hasPerm(db,O,'viewer','purchase','audit'))===false);
  t('operator 默认全动作(保现有流程不回归)', (await S.hasPerm(db,O,'operator','purchase','create'))===true && (await S.hasPerm(db,O,'operator','purchase','delete'))===true && (await S.hasPerm(db,O,'operator','purchase','audit'))===true && (await S.hasPerm(db,O,'operator','sale','audit'))===true);
  t('admin 默认全动作(除rbac)', (await S.hasPerm(db,O,'admin','finance','audit'))===true && (await S.hasPerm(db,O,'admin','finance','delete'))===true && (await S.hasPerm(db,O,'admin','rbac','delete'))===false);
  // v3.18 矩阵可对 operator 收紧：仅授 view → 写被拒
  await S.setRbacPerms(db,O,'owner','operator',{ sale:['view'], purchase:['view','create','edit','audit','delete'] });
  t('矩阵收紧后 operator 不可写 sale', (await S.hasPerm(db,O,'operator','sale','create'))===false && (await S.hasPerm(db,O,'operator','sale','view'))===true);
  t('未被矩阵覆盖的模块仍按默认全动作', (await S.hasPerm(db,O,'operator','inventory','delete'))===true);
  // 复原 operator 默认（删除显式矩阵行）→ 回到全动作
  db.prepare(`DELETE FROM rbac_perms WHERE owner=? AND role_key='operator'`).bind(O).run();
  t('清矩阵后 operator 恢复全动作', (await S.hasPerm(db,O,'operator','sale','delete'))===true);
  // rolePermMap 反映
  const om = await S.rolePermMap(db,O,'operator');
  t('rolePermMap operator 全动作', om.sale.includes('delete') && om.purchase.includes('audit'));
  // 自定义角色默认全禁，须矩阵授权
  const custom = await S.listRbacRoles(db,O);
  t('listRbacRoles 含内置 owner/admin/viewer', custom.some(r=>r.role_key==='owner') && custom.some(r=>r.role_key==='viewer'));
  // assignMemberRole：owner 可把 operator 降为 viewer
  const as = await S.assignMemberRole(db,O,ownerUid,aUid,'viewer');
  t('assignMemberRole 改角色', as.ok===true);
  t('改后 getMemberRole=viewer', (await S.getMemberRole(db,O,aUid))==='viewer');
  // admin 不得改 owner
  db.prepare(`UPDATE workspace_members SET role='admin' WHERE workspace_id=? AND user_id=?`).bind(O,aUid).run();
  const bad = await S.assignMemberRole(db,O,aUid,ownerUid,'viewer');
  t('admin 不可改 owner', !!bad.error && bad.error==='forbidden');
  db.prepare(`UPDATE workspace_members SET role='operator' WHERE workspace_id=? AND user_id=?`).bind(O,aUid).run();
  // 不可把人设成 owner
  const noOwner = await S.assignMemberRole(db,O,ownerUid,vUid,'owner');
  t('不可授权他人为 owner', !!noOwner.error);

  // ===== [B] HR：部门/岗位/员工 =====
  const d1 = await S.createDepartment(db,O,{name:'销售部'});
  const d2 = await S.createDepartment(db,O,{name:'华东区',parent_id:d1.id});
  t('建部门+子部门', d1.ok && d2.ok);
  const dtree = await S.listDepartmentsTree(db,O);
  t('部门树 顶层含销售部且含子节点', dtree.length===1 && dtree[0].children.length===1);
  const delWithEmp = await S.deleteDepartment(db,O,d2.id); // 无员工应先可删
  t('删除空部门成功', delWithEmp.ok===true);
  const p1 = await S.createPosition(db,O,{name:'库管员',category:'操作'});
  t('建岗位', p1.ok===true);
  const emp = await S.createEmployee(db,O,{emp_no:'E001',name:'张三',phone:'13800000000',department_id:d1.id,position_id:p1.id,gender:'男'});
  t('建员工', emp.ok===true);
  const list = await S.listEmployees(db,O,{});
  t('员工列表 1 人', list.total===1 && list.rows[0].dept_name==='销售部' && list.rows[0].pos_name==='库管员');
  t('员工不可被该部门删除(有员工保护)', (await S.deleteDepartment(db,O,d1.id)).error==='has_employees');
  const upd = await S.updateEmployee(db,O,emp.id,{employee_status:'leave',phone:'139'});
  t('员工改状态/手机', upd.ok===true);
  const ge = await S.getEmployee(db,O,emp.id);
  t('改后为离职+手机139', ge.employee_status==='leave' && ge.phone==='139');
  // 绑定登录账号
  const bindE = await S.createEmployee(db,O,{name:'李四',user_id:aUid});
  t('员工可绑登录账号', bindE.ok===true);
  const dup = await S.createEmployee(db,O,{name:'李四2',user_id:aUid});
  t('同一账号不可绑两次', !!dup.error && dup.error==='user_bound');
  const av = await S.availableMemberUsers(db,O,{});
  t('可关联成员不含已绑李四', !av.some(u=>u.user_id===aUid));
  const sum = await S.hrSummary(db,O);
  t('hrSummary 在职/部门/岗位统计', sum.total===2 && sum.active===1 && sum.departments>=1 && sum.positions>=1, JSON.stringify(sum));

  console.log(`\n===== v3.17 RBAC+HR：${pass} 通过 / ${fail} 失败 =====`);
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error('FATAL', e); process.exit(1); });
