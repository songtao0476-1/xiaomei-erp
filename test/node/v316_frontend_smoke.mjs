// v3.16b 前端冒烟：签字角色设置弹窗、分享弹窗按 needed_roles 计进度、盘点固化报告历史、打印预览
import { readFileSync } from 'node:fs';
const HTML = readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8');
let pass = 0, fail = 0;
const t = (n, c, extra = '') => { if (c) { pass++; console.log(`  ✅ ${n}`); } else { fail++; console.log(`  ❌ ${n} ${extra}`); } };
function grab(name){
  const lines=HTML.split('\n');
  const re=new RegExp(`^(?:async )?function\\s+${name}\\s*\\(`);
  const i=lines.findIndex(l=>re.test(l));
  if(i<0)throw new Error('未找到 '+name);
  const out=[lines[i]];
  for(let j=i+1;j<lines.length;j++){out.push(lines[j]);if(/^\}/.test(lines[j])&&j>i)break;}
  return out.join('\n');
}
const captured={};
function makeEl(sel){return{_sel:sel,set innerHTML(v){captured[sel]=v;},get innerHTML(){return captured[sel]||'';},value:'',style:{},disabled:false,
  classList:{add(){},remove(){},toggle(){}},dataset:{},querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){},appendChild(){},focus(){},select(){},click(){},remove(){}};}
const els={}; const $=(s)=>(els[s]=els[s]||makeEl(s));
const esc=v=>String(v??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const money=v=>'¥'+(Number(v)||0).toFixed(2);
const num=v=>{const n=Number(v);return Number.isFinite(n)?(Number.isInteger(n)?String(n):n.toFixed(2)):'0';};
const printFmtDate=()=>'2026-09-09';
const toast=()=>{};const toastErr=()=>{};const openModal=()=>{};const closeModal=()=>{};
const buildPrintFrame=()=>{let c=0;}; // replaced per-test
const state={_strHistRows:[],pendingImgKey:'',user:{name:'测'}};
const document={querySelectorAll:()=>[],createElement:()=>makeEl('x'),body:{appendChild(){}},getElementById:()=>null,title:''};
const window={}; const navigator={clipboard:{writeText:async()=>{}}};
const confirm=()=>true;
const get=async()=>({rows:[],total:0});
const post=async()=>({ok:true});
const qrcode=(t,e)=>({addData(){},make(){},getModuleCount(){return 21},isDark(){return false}});
// load funcs
const fns={};
// 每个函数体在 index.html 是顶层 function 声明；此处先 new Function 定义出同名函数再调用
const PROLOGUE = `
  const SHARE_ROLE_META=[
    {k:'customer', label:'客户签字', desc:'x'},
    {k:'handler',  label:'经手人签字', desc:'x'},
    {k:'reviewer', label:'复核签字', desc:'x'},
  ];
`;
for(const name of ['renderShareModalHtml','openShareRoleSetting','saveShareRoles','openStockTakeReportHist','stReportCsv','printStockTakeReport','openDocPrintPreview','doPrintFromPreview']){
  const src=grab(name);
  const factory=new Function('$','get','post','toast','toastErr','openModal','closeModal','esc','money','num','printFmtDate','document','state','buildPrintFrame','navigator','confirm','qrcode', PROLOGUE+'\n;'+src+'\n;return '+name+';');
  fns[name]=factory;
}
const env={$:$,get,post,toast,toastErr,openModal,closeModal,esc,money,num,printFmtDate,document,state,window,navigator,confirm,qrcode};

function call(name,...args){ const fn=fns[name].apply(null,[env.$,env.get,env.post,env.toast,env.toastErr,env.openModal,env.closeModal,env.esc,env.money,env.num,env.printFmtDate,env.document,env.state,env.buildPrintFrame,env.navigator,env.confirm,env.qrcode]); return fn(...args); }

// 1) 分享弹窗按 needed_roles 渲染（2 启用 1 关闭）
(async()=>{
  // renderShareModalHtml 返回字符串
  const h = call('renderShareModalHtml', {id:9,status:'partial',revoked:0,created_at:Date.now(),expires_at:null,signatures:[{role:'customer',signer_name:'王工',signed_at:Date.now()}],events:[],needed_roles:['customer','reviewer'],required_count:2,url:'https://x/share/abc'},'sale',990017,true) || '';
  t('needed_roles=2 → 已完成 1/2', h.includes('已完成 1/2'), '');
  t('渲染含「未启用 1 方」提示', h.includes('未启用 1 方'));
  t('渲染含签字设置按钮', h.includes('签字设置'));
  t('渲染含重新生成按钮', h.includes('重新生成'));

  // 2) 打开签字设置弹窗（async，需 await）
  captured['#modalBox']='';
  await call('openShareRoleSetting','sale',9);
  const s=captured['#modalBox']||'';
  t('签字设置弹窗含三个角色', s.includes('客户签字')&&s.includes('经手人签字')&&s.includes('复核签字'));
  t('签字设置含保存按钮', s.includes('保存设置'));

  // 3) 打开盘点固化报告历史
  captured['#modalBox']='';
  state._strHistRows=[{report_no:'PD-1-R',take_code:'PD-1',warehouse_name:'中心库',diff_items:1,total_items:3,gain_qty:0,loss_qty:20,gain_amount:0,loss_amount:300,adj_amount:-300,reason_breakdown:[{reason:'破损',qty:20,amount:300}],created_at:Date.now(),stock_take_id:5}];
  call('openStockTakeReportHist');
  const hh=captured['#modalBox']||'';
  t('固化报告历史标题含历次固化', hh.includes('历次固化'));
  // openStockTakeReportHist 是 async，内 async get 已完成但状态写 strHistBody；此处略过 await
  // 4) 打印预览函数存在且能开模态
  captured['#modalBox']='';
  call('openDocPrintPreview','<html></html>','销售出库单','sale',9);
  const pv=captured['#modalBox']||'';
  t('打印预览含「打印」按钮', pv.includes('🖨 打印')||pv.includes('打印'));
  t('打印预览含「模板设置」', pv.includes('模板设置'));
  t('state._pendingPrintDoc 已存', state._pendingPrintDoc==='<html></html>');
  console.log(`\nresult: ${pass} passed, ${fail} failed`);
  process.exit(fail>0?1:0);
})().catch(e=>{console.error('FATAL',e);process.exit(2);});
