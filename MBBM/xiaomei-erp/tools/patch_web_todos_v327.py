# -*- coding: utf-8 -*-
"""v3.27 网页端「今日待办」注入（幂等：已注入则跳过）"""
import io, sys

p = '/Users/songtao/松涛的MAC工作空间/xiaomei-erp/web/index.html'
s = io.open(p, encoding='utf-8').read()
orig = s

if 'v3.27 今日待办' in s:
    print('已注入过，跳过')
    sys.exit(0)


def rep(old, new, tag, count=1, first=False):
    global s
    n = s.count(old)
    if first:
        assert n >= 1, '%s: 未找到' % tag
        s = s.replace(old, new, 1)
        print('OK  %s（首个，共 %d 处）' % (tag, n))
        return
    assert n == count, '%s: 期望 %d 处，实际 %d 处' % (tag, count, n)
    s = s.replace(old, new)
    print('OK  ' + tag)


CSS = """
/* ===== v3.27 今日待办（网页端与安卓端同源于 /api/reports/todos）===== */
.todo-card{background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);padding:12px 14px;margin-bottom:14px}
.todo-h{display:flex;align-items:center;gap:9px;flex-wrap:wrap;margin-bottom:10px}
.todo-t{font-weight:600;font-size:14.5px;color:var(--txt)}
.todo-sum{font-size:12.5px;color:var(--txt2)}
.todo-n{margin-left:auto;font-size:12.5px;color:var(--txt2);cursor:pointer;white-space:nowrap}
.todo-n:hover{color:var(--red)}
.todo-grid{display:flex;gap:8px;flex-wrap:wrap}
.todo-chip{display:flex;align-items:center;gap:6px;padding:6px 11px;border-radius:999px;border:1px solid var(--line2);background:var(--inset,rgba(255,255,255,.04));cursor:pointer;font-size:12.5px;color:var(--txt2);transition:border-color .15s,color .15s}
.todo-chip:hover{border-color:var(--red);color:var(--txt)}
.todo-chip b{font-size:14px;font-weight:700;color:var(--txt)}
.todo-chip.danger{border-color:var(--danger);background:rgba(239,68,68,.10)}
.todo-chip.danger b{color:var(--danger)}
.todo-chip.warn{border-color:var(--warn);background:rgba(245,158,11,.10)}
.todo-chip.warn b{color:var(--warn)}
.todo-empty{font-size:13px;color:var(--green);display:flex;align-items:center;gap:6px}
.todo-row{display:flex;align-items:center;gap:10px;padding:11px 2px;border-bottom:1px solid var(--line)}
.todo-dot{width:8px;height:8px;border-radius:50%;flex:0 0 auto}
"""
rep('</style>', CSS + '</style>', 'CSS 待办样式', first=True)

rep("""function navBadge(id){
  if(id==='inventory'&&state.lowCount)return state.lowCount;
  if(id==='service'&&state.svcOpenCount)return state.svcOpenCount;
  return null;
}""",
    """function navBadge(id){
  if(id==='inventory'&&state.lowCount)return state.lowCount;
  if(id==='service'&&state.svcOpenCount)return state.svcOpenCount;
  if(id==='dash'&&state.todoBadge)return state.todoBadge;   // v3.27 待办角标
  return null;
}""", 'navBadge 待办角标')

JS = """// ===== v3.27 今日待办：与安卓端同源 /api/reports/todos，卡片 + 抽屉明细 =====
function todoLevelColor(l){return l==='danger'?'var(--danger)':l==='warn'?'var(--warn)':'var(--blue)'}
function todoCardHTML(td){
  const items=(td&&td.items)||[];
  if(!items.length)return `<div class="todo-card"><div class="todo-h"><span class="todo-t">\U0001F514 今日待办</span></div>
    <div class="todo-empty">\u2705 全部事项已处理完毕</div></div>`;
  return `<div class="todo-card">
    <div class="todo-h">
      <span class="todo-t">\U0001F514 今日待办</span>
      <span class="todo-sum">${td.kinds||items.length} 类 · ${td.total||0} 件${Number(td.urgent||0)?` · <span style="color:var(--danger)">${td.urgent} 件紧急</span>`:''}${Number(td.amount||0)?` · 涉款 ${money(td.amount)}`:''}</span>
      <span class="todo-n" onclick="showTodos()">查看全部 \u203A</span>
    </div>
    <div class="todo-grid">${items.slice(0,8).map(x=>`
      <div class="todo-chip ${x.level}" onclick="showPage('${x.page}')" title="${esc(x.hint||'')}">
        <b>${x.count}</b>${esc(x.label)}${Number(x.amount||0)?` · ${money(x.amount)}`:''}
      </div>`).join('')}</div>
  </div>`;
}
function showTodos(){
  const td=state.todoData||{items:[]};
  const rows=(td.items||[]).map(x=>`<div class="todo-row">
      <span class="todo-dot" style="background:${todoLevelColor(x.level)}"></span>
      <div style="flex:1;min-width:0">
        <div style="font-size:13.5px;color:var(--txt)">${esc(x.label)} <b>\u00D7${x.count}</b>${Number(x.amount||0)?` <span style="color:var(--red)">${money(x.amount)}</span>`:''}</div>
        <div style="font-size:12px;color:var(--txt2);margin-top:2px">${esc(x.hint||'')}</div>
      </div>
      <button class="btn btn-sm" onclick="closeDrawer();showPage('${x.page}')">去处理</button>
    </div>`).join('')||'<div class="todo-empty" style="padding:18px 0">\u2705 暂无待办事项</div>';
  $('#drawerBox').innerHTML=`
    <div class="drawer-head"><div class="page-title" style="font-size:17px">\U0001F514 今日待办</div>
      <div style="margin-top:4px;font-size:12px;color:var(--txt3)">${td.day||''} · 共 ${td.kinds||0} 类 ${td.total||0} 件${Number(td.amount||0)?` · 涉款 ${money(td.amount)}`:''}（网页端与手机端同源口径）</div></div>
    <div class="drawer-body" style="padding-top:6px">${rows}</div>`;
  openDrawer();
}
function renderDash(){
  const d=await get('/api/reports/cockpit').catch(()=>({}));"""
rep("""function renderDash(){
  const d=await get('/api/reports/cockpit').catch(()=>({}));""", JS, 'renderDash 前插入待办函数')

rep("""  state.lowCount=ov.low_stock||0; renderNav();""",
    """  state.lowCount=ov.low_stock||0;
  const td=await get('/api/reports/todos').catch(()=>({}));
  state.todoData=td; state.todoBadge=Number(td.total||0); renderNav();""", 'renderDash 拉取待办')

rep("""  $('#content').innerHTML=`
  <div class="ai-card" style="cursor:pointer" onclick="showPage('ai')">""",
    """  $('#content').innerHTML=`
  ${todoCardHTML(td)}
  <div class="ai-card" style="cursor:pointer" onclick="showPage('ai')">""", '工作台插入待办卡')

io.open(p, 'w', encoding='utf-8').write(s)
print('原始长度 %d → 新长度 %d (+%d)' % (len(orig), len(s), len(s) - len(orig)))
