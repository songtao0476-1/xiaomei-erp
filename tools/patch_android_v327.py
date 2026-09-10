# -*- coding: utf-8 -*-
"""v3.27 安卓端外壳接线：路由注册 / 标题 / 待办中心 / 入口宫格
幂等：检测到标记即跳过。所有替换均断言命中次数，避免"改错地方还不知道"。"""
import io, sys

BASE = '/Users/songtao/松涛的MAC工作空间/xiaomei-erp/android/app/src/main/java/com/xiaomei/erp/'


def load(f):
    return io.open(BASE + f, encoding='utf-8').read()


def save(f, s):
    io.open(BASE + f, 'w', encoding='utf-8').write(s)


changed = []


def rep(f, old, new, tag, count=1):
    s = load(f)
    n = s.count(old)
    assert n == count, '%s/%s: 期望 %d 处，实际 %d 处' % (f, tag, count, n)
    save(f, s.replace(old, new))
    changed.append('%s · %s' % (f, tag))


# ============================================================
# 1. MainActivity —— 路由注册
# ============================================================
MA = 'MainActivity.java'

if 'case "inventory": return ScreenInventory.build' not in load(MA):
    rep(MA, """            case "products": return ScreenProducts.build(this, arg);
""",
        """            case "products": return ScreenProducts.build(this, arg);
            case "inventory": return ScreenInventory.build(this, arg);
            case "purchase": return ScreenPurchase.build(this, arg);
            case "crm": return ScreenCrm.build(this, arg);
            case "machines": return ScreenMachines.build(this, arg);
            case "reports": return ScreenReports.build(this, arg);
            case "finance": return ScreenFinance.build(this, arg);
""", 'buildPage 注册六大屏')

if 'case "inventory": return "库存管理";' not in load(MA):
    rep(MA, """    private String titleOf(String route) {
        switch (route) {
            case "products": return "货品";""",
        """    private String titleOf(String route) {
        switch (route) {
            case "inventory": return "库存管理";
            case "purchase": return "采购进货";
            case "crm": return "客户关系";
            case "machines": return "整机档案";
            case "reports": return "报表分析";
            case "finance": return "财务管理";
            case "products": return "货品";""", 'titleOf 六大屏标题')

# 顶栏角标：buildShell 完成后异步刷新待办数
if 'refreshTodoBadge' not in load(MA):
    rep(MA, """        if (!fullScreen(r)) refreshTopBar();
    }
""",
        """        if (!fullScreen(r)) refreshTopBar();
        refreshTodoBadge();
    }

    /**
     * 顶栏铃铛角标 = 待办总件数（/api/reports/todos，与网页端同源）。
     * 只在根页面拉取，避免二级页来回切换时重复请求。
     */
    private void refreshTodoBadge() {
        if (stack.size() != 1) return;
        bg(() -> {
            int n;
            try {
                n = Api.get(this, "/api/reports/todos").optInt("total", 0);
            } catch (Exception ignore) { return; }
            final int nn = n;
            ui(() -> {
                if (alertCount != nn) {
                    alertCount = nn;
                    if (topBar != null && stack.size() == 1) refreshTopBar();
                }
            });
        });
    }
""", 'refreshTodoBadge')

# ============================================================
# 2. MainActivity —— 待办中心（替换旧「预警中心」）
# ============================================================
OLD_START = '    // ==================== 预警中心 ===================='
if OLD_START in load(MA):
    s = load(MA)
    a = s.index(OLD_START)
    b = s.index('    // ==================== 品牌标记 ====================')
    NEW = '''    // ==================== 待办中心（v3.27：与网页端同源 /api/reports/todos） ====================

    /** 待办项 page 字段（网页端口径）→ 手机端路由（二级页 push，自带返回） */
    private void openTodo(String page) {
        if (page == null) { push("dash", null); return; }
        switch (page) {
            case "batches": push("inventory", "batches"); break;
            case "stocktakes": push("inventory", "stocktake"); break;
            case "transfer": push("inventory", "transfer"); break;
            case "inventory": push("inventory", "inventory"); break;
            case "sale": push("order", null); break;
            case "purchase": push("purchase", null); break;
            case "crm": push("crm", null); break;
            case "machines": push("machines", null); break;
            case "reports": push("reports", null); break;
            case "finance": push("finance", "aging"); break;
            case "service": push("service", null); break;
            default: push("dash", null); break;
        }
    }

    /** 模块关闭时拦截跳转，避免进入空页面（与网页端 pageEnabled 同语义） */
    private boolean todoAllowed(String page) {
        if (page == null) return true;
        switch (page) {
            case "batches": case "stocktakes": case "transfer": case "inventory":
                return moduleOn("inventory");
            case "purchase": return moduleOn("purchase");
            case "crm": return moduleOn("crm");
            case "machines": return moduleOn("machines");
            case "reports": return moduleOn("reports");
            case "finance": return moduleOn("finance");
            case "service": return moduleOn("service");
            default: return true;
        }
    }

    public void showAlertSheet() {
        LinearLayout c = k.col();
        c.addView(k.txt("正在汇总待办…", Kit.T_SM, th.DIM));
        showSheet("今日待办", activeWsName, c);
        bg(() -> {
            JSONObject o = null;
            try { o = Api.get(this, "/api/reports/todos"); } catch (Exception ignore) { }
            final JSONObject oo = o;
            ui(() -> {
                LinearLayout c2 = k.col();
                if (oo == null) {
                    alertCount = 0;
                    if (topBar != null && stack.size() == 1) refreshTopBar();
                    c2.addView(k.txt("待办加载失败", Kit.T_SM, th.DANGER));
                    c2.addView(k.ghostBtn("重试", this::showAlertSheet), k.fullTop(12));
                    if (sheetOpen) showSheet("今日待办", null, c2);
                    return;
                }
                JSONArray items = oo.optJSONArray("items");
                int total = oo.optInt("total", 0);
                int kinds = oo.optInt("kinds", 0);
                double amount = oo.optDouble("amount", 0);
                alertCount = total;
                if (topBar != null && stack.size() == 1) refreshTopBar();

                if (items == null || items.length() == 0) {
                    c2.addView(k.emptyState(Ico.CHECK_C, "今日无待办",
                        "库存、单据、批次、客户跟进都处于正常状态。", null, null));
                } else {
                    c2.addView(k.txt(Mob.dash(oo.optString("day", "")) + " · " + kinds + " 类 " + total + " 件"
                        + (amount > 0 ? " · 涉款 " + k.money(amount) : ""), Kit.T_MICRO, th.DIM), k.full(12));
                    LinearLayout card = k.card();
                    for (int i = 0; i < items.length(); i++) {
                        final JSONObject it = items.optJSONObject(i);
                        if (it == null) continue;
                        if (i > 0) card.addView(k.divider());
                        String lv = it.optString("level", "info");
                        int color = "danger".equals(lv) ? th.DANGER : ("warn".equals(lv) ? th.WARN : th.BLUE);
                        String icon = "danger".equals(lv) ? Ico.ALERT : ("warn".equals(lv) ? Ico.CLOCK : Ico.INFO);
                        double amt = it.optDouble("amount", 0);
                        final String pg = it.optString("page", "dash");
                        boolean allowed = todoAllowed(pg);
                        String sub = Mob.dash(it.optString("hint", ""))
                            + (amt > 0 ? " · 涉款 " + k.money(amt) : "")
                            + (allowed ? "" : "（该模块已关闭）");
                        LinearLayout row = k.listRow(icon, allowed ? color : th.DIM,
                            it.optString("label", "待办"), sub,
                            "×" + it.optInt("count", 0), null);
                        k.tap(row, Kit.R_CTRL, () -> {
                            hideSheet();
                            if (allowed) openTodo(pg); else { toast("「" + labelOfModule(pg) + "」模块已在功能模块中关闭"); }
                        });
                        card.addView(row);
                    }
                    c2.addView(card, k.full(12));
                    c2.addView(k.txt("点击任一项直达对应页面处理，口径与网页端完全一致。", Kit.T_MICRO, th.DIM));
                }
                if (sheetOpen) showSheet("今日待办", total > 0 ? ("共 " + total + " 件待处理") : "全部已处理", c2);
            });
        });
    }

    private static String labelOfModule(String page) {
        if (page == null) return "该";
        switch (page) {
            case "batches": case "stocktakes": case "transfer": case "inventory": return "库存管理";
            case "purchase": return "采购进货";
            case "crm": return "客户关系";
            case "machines": return "整机档案";
            case "reports": return "报表分析";
            case "finance": return "财务管理";
            case "service": return "售后工单";
            default: return "该";
        }
    }

'''
    save(MA, s[:a] + NEW + s[b:])
    changed.append('MainActivity.java · 待办中心替换预警中心')

# ============================================================
# 3. ScreenDash —— 业务中心入口
# ============================================================
SD = 'ScreenDash.java'
if '业务中心（v3.27' not in load(SD):
    rep(SD, """        // ==================== 快捷操作 ====================""",
        """        // ==================== 业务中心（v3.27：六大业务屏入口，受模块开关控制） ====================
        List<String[]> biz = new ArrayList<>();
        if (h.moduleOn("inventory")) biz.add(new String[]{Ico.WAREHOUSE, "库存管理", "inventory"});
        if (h.moduleOn("purchase")) biz.add(new String[]{Ico.TRUCK, "采购进货", "purchase"});
        if (h.moduleOn("crm")) biz.add(new String[]{Ico.USERS, "客户关系", "crm"});
        if (h.moduleOn("machines")) biz.add(new String[]{Ico.TAG, "整机档案", "machines"});
        if (h.moduleOn("reports")) biz.add(new String[]{Ico.CHART, "报表分析", "reports"});
        if (h.moduleOn("finance")) biz.add(new String[]{Ico.WALLET, "财务管理", "finance"});
        if (!biz.isEmpty()) {
            col.addView(k.sectionHeader("业务中心", "手机端与网页端同源", null));
            LinearLayout bizGrid = k.col();
            bizGrid.setBackground(k.cardBg());
            bizGrid.setPadding(k.dp(6), k.dp(12), k.dp(6), k.dp(12));
            for (int bi = 0; bi < biz.size(); bi += 3) {
                LinearLayout line = k.row();
                for (int bj = bi; bj < Math.min(bi + 3, biz.size()); bj++) {
                    final String[] b = biz.get(bj);
                    line.addView(quickCell(h, b[0], b[1], () -> h.push(b[2], null)),
                        new LinearLayout.LayoutParams(0, -2, 1f));
                }
                for (int pad = 0; pad < 3 - Math.min(3, biz.size() - bi); pad++) {
                    line.addView(new View(h), new LinearLayout.LayoutParams(0, -2, 1f));
                }
                LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(-1, -2);
                if (bi > 0) blp.topMargin = k.dp(6);
                bizGrid.addView(line, blp);
            }
            col.addView(bizGrid, k.full(14));
        }

        // ==================== 快捷操作 ====================""", 'ScreenDash 业务中心宫格')

# ============================================================
# 4. ScreenMine —— 业务中心列表
# ============================================================
SM = 'ScreenMine.java'
if '业务中心（v3.27' not in load(SM):
    rep(SM, """        // ==================== 设置 ====================""",
        """        // ==================== 业务中心（v3.27：六大业务屏入口，受模块开关控制） ====================
        List<LinearLayout> bizRows = new ArrayList<>();
        if (h.moduleOn("inventory")) bizRows.add(k.listRow(Ico.WAREHOUSE, th.ACC, "库存管理",
            "实时库存 · 调拨 · 盘点 · 批次效期", null, () -> h.push("inventory", null)));
        if (h.moduleOn("purchase")) bizRows.add(k.listRow(Ico.TRUCK, th.BLUE, "采购进货",
            "采购单 · 确认入库 · 应付未付", null, () -> h.push("purchase", null)));
        if (h.moduleOn("crm")) bizRows.add(k.listRow(Ico.USERS, th.GREEN, "客户关系",
            "客户 360 · 跟进 · 线索池 · 商机", null, () -> h.push("crm", null)));
        if (h.moduleOn("machines")) bizRows.add(k.listRow(Ico.TAG, th.WARN, "整机档案",
            "机号状态 · 去向追踪 · 服务历史", null, () -> h.push("machines", null)));
        if (h.moduleOn("reports")) bizRows.add(k.listRow(Ico.CHART, th.ACC_HI, "报表分析",
            "趋势 · 排行 · 毛利 · 网点 · 库存健康", null, () -> h.push("reports", null)));
        if (h.moduleOn("finance")) bizRows.add(k.listRow(Ico.WALLET, th.OK, "财务管理",
            "资金流水 · 损益 · 费用 · 账龄", null, () -> h.push("finance", null)));
        if (!bizRows.isEmpty()) {
            col.addView(k.sectionHeader("业务中心", "与网页端同源", null));
            LinearLayout bizCard = k.card();
            bizCard.setPadding(k.dp(8), k.dp(6), k.dp(8), k.dp(6));
            for (int i = 0; i < bizRows.size(); i++) {
                if (i > 0) bizCard.addView(k.divider());
                bizCard.addView(bizRows.get(i));
            }
            col.addView(bizCard, k.full(14));
        }

        // ==================== 设置 ====================""", 'ScreenMine 业务中心列表')

rep(SM, '''"预警与待办", "低库存 · 呆滞 · 工单 · 应收"''',
    '''"今日待办", "库存 · 单据 · 批次 · 客户跟进"''', 'ScreenMine 待办文案')

print('\n'.join('OK  ' + c for c in changed))
print('完成，共 %d 处改动' % len(changed))
