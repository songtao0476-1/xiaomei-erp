// v3.102 安卓组装/拆卸单：补齐 v3.100/v3.101 留下的最后一端，并钉死首次真编译抓出的缺陷
// 运行： node test/node/v3102_android_assemble.test.mjs
//
// 背景：v3.97~v3.101 期间安卓端多次改 Java，但一直被记为「本机无 JDK、未编译验证」。
// 本轮发现 JDK17 + Android SDK 其实都在，只是 local.properties 的 sdk.dir 漂到了旧路径。
// 修好构建链后第一次真编译就抓出 ScreenInventory 的变量名遮蔽（lambda 内重复声明 r），
// 也就是说**主分支安卓源码当时根本编不过**。同时 titleOf 漏登记 3 个老屏，顶栏恒显示「工作台」。
//
// 本用例钉死：
//   ① 页面注册五处 + 菜单 + 标题映射全链一致（含变异自测，防止再加屏又漏一处）
//   ② 方向语义四端一致：后端 planAssembleSerials / Web asmSerialRows / 小程序 snMode / 安卓 snMode
//      （真执行安卓与小程序源码，不是只做字符串匹配）
//   ③ 选件纪律：产出手输 / 耗用勾选不混用、不猜件、换类型换仓清件、强制选满
//   ④ 提交 payload 与后端契约逐字段对齐，确认回执不被吞
//   ⑤ v3.98 编译错误与回执吞掉的回归护栏
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0;
const t = (n, c, extra = '') => {
  if (c) { pass++; console.log(`  ✅ ${n}`); }
  else { fail++; console.log(`  ❌ ${n} ${String(extra).slice(0, 300)}`); }
};
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const extract = (s, re) => { const m = s.match(re); return m ? m[0] : ''; };

const DIR = '../../android/app/src/main/java/com/xiaomei/erp/';
const JAVA = read(DIR + 'ScreenAssemble.java');
const MAIN = read(DIR + 'MainActivity.java');
const MINE = read(DIR + 'ScreenMine.java');
const INV = read(DIR + 'ScreenInventory.java');
const BUILD = read('../../android/app/build.gradle');
const STORE = read('../../worker/src/store.js');
const INDEX = read('../../worker/src/index.js');
const WEB = read('../../web/index.html');
const WEAPP = read('../../weapp/pages/assemble/assemble.js');

console.log('\n--- 1) 页面注册全链（加屏必同步，漏一处就是「入口点不进去」或「标题是工作台」） ---');
const bp = extract(MAIN, /private View buildPage\(String route, Object arg\) \{[\s\S]*?\n    \}/);
const titleBody = extract(MAIN, /private String titleOf\(String route\) \{[\s\S]*?\n    \}/);
const routes = [...bp.matchAll(/case "([a-z]+)":/g)].map(m => m[1]);
const titles = [...titleBody.matchAll(/case "([a-z]+)":/g)].map(m => m[1]);
// auth/reg 是全屏页无顶栏；dash 走 default「工作台」，本来就对
const visible = routes.filter(r => !['auth', 'reg', 'dash'].includes(r));
const missing = visible.filter(r => !titles.includes(r));

t('buildPage 有 assemble 路由且指向新屏', /case "assemble": return ScreenAssemble\.build\(this, arg\);/.test(bp));
t('titleOf 有 assemble 标题', /case "assemble": return "组装拆卸";/.test(titleBody));
t('全部业务页都有顶栏标题（漏登记会 fallback 成「工作台」）',
  missing.length === 0, 'missing=' + JSON.stringify(missing));
t('🔴 v3.102 顺手补齐 3 个老屏漏登记的标题',
  ['serial', 'returns', 'scanner'].every(x => titles.includes(x)), JSON.stringify(titles));
t('变异自测：删掉一个 titleOf 分支会被「全量遍历」抓出', (() => {
  const bad = titleBody.replace('            case "serial": return "序列号追溯";', '');
  const badTitles = [...bad.matchAll(/case "([a-z]+)":/g)].map(m => m[1]);
  return bad !== titleBody && !badTitles.includes('serial')
    && visible.filter(r => !badTitles.includes(r)).includes('serial');
})());
t('待办路由 openTodo 登记 assemble',
  /case "assemble": push\("assemble", null\); break;/.test(MAIN));
t('模块门禁 todoAllowed 归到 inventory',
  /case "batches": case "stocktakes": case "transfer": case "inventory":\s*case "assemble":\s*return moduleOn\("inventory"\);/.test(MAIN));
t('模块关闭提示 labelOfModule 登记 assemble', /case "assemble": return "组装拆卸";/.test(MAIN));
t('功能菜单 ScreenMine.PAGES 登记（isc 域 / inventory 模块）',
  /\{"isc", "inventory", "assemble",\s*Ico\.LAYERS,\s*"组装拆卸"/.test(MINE));
// 历史功能测试的版本号用「不低于基线」：精确版本由当版测试负责。
// v3.111 首次全量连跑 90 份才暴露这处长期假红（此前只连跑当版 7 份，一直没跑到它）。
const verAtLeast = (s, base) => {
  const a = String(s).split('.').map(Number), b = String(base).split('.').map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] || 0, y = b[i] || 0;
    if (x !== y) return x > y;
  }
  return true;
};
const VC = Number((/versionCode (\d+)/.exec(BUILD) || [])[1] || 0);
const VN = (/versionName "([\d.]+)"/.exec(BUILD) || [])[1] || '0';
t('build.gradle 版本号不低于基线 versionCode 32 / versionName 1.19.0',
  VC >= 32 && verAtLeast(VN, '1.19.0'));

console.log('\n--- 2) 方向语义：四端同一张表，真执行 Java/小程序源码 ---');
const jSn = extract(JAVA, /    static String snMode\(String type, boolean isParent\) \{[\s\S]*?\n    \}/);
const toJs = (src) => src
  .replace('static String snMode(String type, boolean isParent)', 'function snMode(type, isParent)')
  .replace('"assemble".equals(type)', 'type === "assemble"');
t('能抽出安卓 snMode 且 Java→JS 转换命中',
  !!jSn && toJs(jSn).includes('function snMode') && toJs(jSn).includes('type === "assemble"'));
const snMode = new Function(toJs(jSn) + '\nreturn snMode;')();
const wxSn = extract(WEAPP, /function snMode\(type, key\) \{[\s\S]*?\n\}/);
const wxMode = new Function(wxSn + '\nreturn snMode;')();
const pairs = [
  ['assemble', 'parent', 'produce'], ['assemble', '0', 'consume'],
  ['disassemble', 'parent', 'consume'], ['disassemble', '0', 'produce'],
];
t('安卓 snMode 四组合正确',
  pairs.every(([ty, key, exp]) => snMode(ty, key === 'parent') === exp),
  JSON.stringify(pairs.map(([ty, key]) => [ty, key, snMode(ty, key === 'parent')])));
t('小程序 snMode 四组合正确',
  pairs.every(([ty, key, exp]) => wxMode(ty, key) === exp));
t('变异自测：把安卓组装分支反过来会被执行出来', (() => {
  const badJava = jSn.replace('return isParent ? "produce" : "consume";',
    'return isParent ? "consume" : "produce";');
  if (badJava === jSn) return false;
  const bad = new Function(toJs(badJava) + '\nreturn snMode;')();
  return bad('assemble', true) === 'consume' && snMode('assemble', true) === 'produce';
})());
const planBlock = STORE.slice(STORE.indexOf('export async function planAssembleSerials'),
  STORE.indexOf('export async function commitAssembleSerials'));
const webAsm = WEB.slice(WEB.indexOf('function asmSerialRows()'), WEB.indexOf('function asmSerialRows()') + 1400);
t('后端 planAssembleSerials 方向表同向',
  planBlock.includes("mode: isA ? 'produce' : 'consume'") && planBlock.includes("mode: isA ? 'consume' : 'produce'"));
t('Web asmSerialRows 方向表同向',
  webAsm.includes("isA?'produce':'consume'") && webAsm.includes("isA?'consume':'produce'"));
t('四端方向一致（后端 + Web + 小程序 + 安卓）',
  pairs.every(([ty, key, exp]) => snMode(ty, key === 'parent') === exp && wxMode(ty, key) === exp));
t('界面把方向写在文案上，不让人按列名猜',
  JAVA.includes('父件是新产出的整机，请录入新序列号') && JAVA.includes('父件是被拆解的在库整机，请逐件勾选'));

// 真执行安卓 normSns（与后端 normSerialList 同口径）
const jNorm = extract(JAVA, /    static List<String> normSns\(String text\) \{[\s\S]*?\n    \}/);
const jsNorm = jNorm
  .replace('static List<String> normSns(String text)', 'function normSns(text)')
  .replace('List<String> out = new ArrayList<>();', 'let out = [];')
  .replace('String[] parts = ', 'let parts = ')
  .replace(/text\.toUpperCase\(Locale\.ROOT\)/, 'String(text).toUpperCase()')
  .replace(/\.split\("[^"]+"\)/, '.split(/[\\s,，;；]+/)')
  .replace('for (String p : parts)', 'for (let p of parts)')
  .replace('String s = p.trim();', 'let s = p.trim();')
  .replace('!s.isEmpty()', 's.length > 0')
  .replace('!out.contains(s)', '!out.includes(s)')
  .replace('out.add(s);', 'out.push(s);');
t('能抽出安卓 normSns 并完成 Java→JS 转换',
  !!jNorm && jsNorm.includes('let out = []') && jsNorm.includes('.split(/[') && jsNorm.includes('out.push(s)'),
  jsNorm.slice(0, 200));
const normSns = new Function(jsNorm + '\nreturn normSns;')();
t('SN 规范化：大写 / 中英文分隔 / 去重',
  JSON.stringify(normSns(' a-1, a-2；A-1\n a-3  ')) === JSON.stringify(['A-1', 'A-2', 'A-3']),
  JSON.stringify(normSns(' a-1, a-2；A-1\n a-3  ')));

console.log('\n--- 3) 选件纪律：不混用 / 不猜件 / 不串仓 / 强制选满 ---');
t('耗用只查本仓在库件（product_id + warehouse_id + status=instock）',
  /\/api\/serials\/available\?product_id=" \+ snProductId/.test(JAVA)
  && JAVA.includes("+ \"&warehouse_id=\" + fWhId + \"&status=instock&limit=200\""));
t('产出模式绝不查在库清单（loadAvailable 只在 consume 分支调用一次）',
  (JAVA.match(/loadAvailable\(\);/g) || []).length === 1
  && /if \("consume"\.equals\(snModeCur\)\) \{\s*renderSnList\(\);\s*loadAvailable\(\);/.test(JAVA));
t('耗用模式必须先选仓', /"consume"\.equals\(snModeCur\) && fWhId <= 0/.test(JAVA));
t('勾件有上限（最多 need 件）', /if \(snSelected\.size\(\) >= snNeed\)/.test(JAVA));
t('确定时校验配平（勾选与手输两条路径都查）',
  /if \(picked\.size\(\) != snNeed\)/.test(JAVA)
  && (JAVA.match(/需选 |需录入 /g) || []).length >= 2);
t('扫码在耗用模式只认本仓候选清单',
  /if \(!snAvailable\.contains\(sn\)\) \{ h\.toast\("该件不在本仓在库清单里：" \+ sn\); return; \}/.test(JAVA));
t('扫码在产出模式追加到输入框且去重',
  /if \(normSns\(cur\)\.contains\(sn\)\)/.test(JAVA) && JAVA.includes('snEditText.setText(cur.isEmpty() ? sn : cur + "\\n" + sn)'));
t('换类型清空所有选件', /fType = TYPE_KEY\[idx\];\s*clearAllSns\(\);/.test(JAVA));
t('换仓清空所有选件', /if \(fWhId != id\) clearAllSns\(\);/.test(JAVA));
t('换父件 / 换子件商品清掉该行的旧选件',
  /if \(fParentId != pid\) fParentSns\.clear\(\);/.test(JAVA)
  && /if \(ln\.productId != pid\) ln\.sns\.clear\(\);/.test(JAVA));
t('提交前强制选满（未配平直接 return）',
  JAVA.includes('int shortCnt = serialShort();')
  && /if \(shortCnt > 0\) \{[\s\S]{0,160}return;/.test(JAVA));
t('serialShort 只统计「追踪件 且 数量>0」',
  /fParentTracked && intQty\(fParentQty\) > 0/.test(JAVA)
  && /l\.tracked && l\.productId > 0 && intQty\(l\.qty\) > 0/.test(JAVA));
t('非追踪件不传 serial_nos / parent_serial_nos',
  /if \(fParentTracked\) body\.put\("parent_serial_nos", new JSONArray\(fParentSns\)\)/.test(JAVA)
  && /if \(l\.tracked\) it\.put\("serial_nos", new JSONArray\(l\.sns\)\)/.test(JAVA));
t('前端防 parent_as_child / item_dup（与后端 assembleValidate 同判据）',
  JAVA.includes('父件不能同时作为子件') && JAVA.includes('子件商品不能重复')
  && STORE.includes("'parent_as_child'") && STORE.includes("'item_dup'"));

console.log('\n--- 4) 契约与回执 ---');
const createFn = extract(STORE, /export async function createAssembleOrder[\s\S]*?\n\}/);
t('后端读 parent_serial_nos', createFn.includes('normSerialList(d.parent_serial_nos)'));
t('后端逐行读 items[].serial_nos', createFn.includes('normSerialList(it.serial_nos)'));
t('安卓提交字段与后端逐项对齐',
  ['"type"', '"warehouse_id"', '"parent_product_id"', '"parent_qty"', '"note"', '"parent_serial_nos"', '"items"']
    .every(x => JAVA.includes('body.put(' + x)));
t('列表 GET / 详情 GET 与后端路由一致',
  JAVA.includes('"/api/assemble-orders?status="') && JAVA.includes('Api.get(h, "/api/assemble-orders/" + id)')
  && INDEX.includes("p === '/api/assemble-orders' && method === 'GET'"));
const submitFn = extract(JAVA, /    private void submit\(\) \{[\s\S]*?\n    \}/);
t('保存只建草稿（submit 方法体内没有任何 confirm 调用）',
  !!submitFn && submitFn.includes('Api.post(h, "/api/assemble-orders", body)')
  && !/confirm/.test(submitFn), submitFn.slice(0, 160));
t('确认过账走独立二次确认（confirmSheet）',
  JAVA.includes('k.primaryBtn("确认过账（不可撤销）", () -> confirmSheet(id, code))')
  && JAVA.includes('h.showSheet("确认过账", code, c)'));
t('删除草稿用 DELETE 且仅草稿可删',
  /Api\.del\(h, "\/api\/assemble-orders\/" \+ id\)/.test(JAVA)
  && JAVA.includes('if ("draft".equals(st))'));
t('🔴 确认回执统一走 receiptWarn（不被「已过账」盖掉）',
  /Api\.receiptWarn\(Api\.postNoBody\(h, "\/api\/assemble-orders\/" \+ id \+ "\/confirm"\)\)/.test(JAVA));
// index.js 里的正则是 /^\/api\/assemble-orders\/(\d+)\/confirm$/，按源码字面定位，别用未转义的路径
const cpos = INDEX.indexOf('assemble-orders\\/(\\d+)\\/confirm');
const confirmPart = cpos < 0 ? '' : INDEX.slice(cpos, cpos + 900);
t('后端 confirm 路由原样 json(r)，不吞 warnings（第 5 次同坑护栏）',
  confirmPart.includes('return json(r);') && !confirmPart.includes('json({ok: true})')
  && confirmPart.includes('原样透出'));
t('详情按方向标注 SN 标签（同一列在组装/拆卸下含义相反）',
  /String parentLabel = dis \? "耗用旧件（被拆解）" : "产出新件";/.test(JAVA)
  && /String childLabel = dis \? "产出新件" : "耗用旧件";/.test(JAVA)
  && JAVA.includes('snText(oo.optJSONArray("parent_serial_nos"))'));
t('草稿与已过账语义写在界面上',
  JAVA.includes('草稿：库存与整机件状态都还没变，需确认过账。')
  && JAVA.includes('已过账：库存按 BOM 调整'));

console.log('\n--- 5) 表单不丢 + 首次真编译抓出的缺陷护栏 ---');
t('表单内容全部存实例字段（开子抽屉不蒸发）',
  ['private String fType', 'private String fNote', 'private final List<Line> fLines',
    'private final List<String> fParentSns', 'private long fWhId'].every(x => JAVA.includes(x)));
t('EditText 实时写回实例字段（bind 不整页重绘，保焦点）',
  /private void bind\(EditText et, Consumer<String> setter\)/.test(JAVA)
  && JAVA.includes('setter.accept(e.toString());')
  && !/private void bind\([\s\S]{0,320}render\(/.test(JAVA));
t('数量变化只更新提示文字（hintViews 局部刷新）',
  JAVA.includes('hintViews.put(-1, ph)') && JAVA.includes('hintViews.put(i, lh)')
  && JAVA.includes('private void updateHints()'));
t('🔴 v3.98 变量名遮蔽不再出现（lambda 内不得重复声明外层 r）',
  !INV.includes('final JSONObject r = Api.post(h, "/api/inventory/adjust"')
  && INV.includes('final JSONObject resp = Api.post(h, "/api/inventory/adjust"'));
t('库存调整回执也统一走 receiptWarn（不再只读 warnings[0]）',
  /final String warn = Api\.receiptWarn\(resp\);/.test(INV)
  && !/JSONArray ws = r == null \? null : r\.optJSONArray\("warnings"\)/.test(INV));

console.log(`\n通过 ${pass} / 失败 ${fail}`);
if (fail) process.exitCode = 1;
