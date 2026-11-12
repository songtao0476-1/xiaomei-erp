package com.xiaomei.erp;

import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 我的 · 账号 / 账套 / 外观 / 功能模块 / 关于
 *
 * 「功能模块」直接读写账套级开关（/api/settings/modules），与网页端、注册时的行业匹配完全同源 ——
 * 换端不丢配置，也不会出现两端能力不一致。
 */
public class ScreenMine {

    private static final String[][] GROUPS = {
        {"oper", "运营"}, {"acct", "会计"}, {"biz", "业务"}, {"cust", "客户与售后"}, {"hr", "组织"}, {"sys", "系统"}
    };

    /* ============================================================
     *  一二级菜单 · 单一数据源（v1.9.1）
     *  ------------------------------------------------------------
     *  一级菜单 = 功能域 DOMAINS（按 order 自动排序）
     *  二级菜单 = 域内页面 PAGES（按 order 自动排序，受账套模块开关过滤）
     *  新增一个功能只要在 PAGES 登记一行（域 / 模块开关 / 路由 / 标题），
     *  菜单自动归集到对应一级域，与网页端 PAGES/DOMAINS 同口径，杜绝两端漂移。
     *  一级菜单固定 5 个：进销存管理 / 财务管理 / 人员管理 / 报表管理 / 系统管理；
     *  声明了 pin 的功能会额外在功能菜单最顶部渲染「快捷入口」（快速开单）。
     * ============================================================ */

    /** 功能域（一级菜单）：{id, 标签, 图标, 副标题, order} */
    private static final Object[][] DOMAINS = {
        {"isc", "进销存管理", Ico.BOX,     "开单 · 采购 · 库存 · 货品 · 客户",  1},
        {"fin", "财务管理",   Ico.WALLET,  "资金 · 损益 · 费用 · 在线收款",      2},
        {"hr",  "人员管理",   Ico.USERS,   "售后工单 · 整机档案 · 组织权限",     3},
        {"rpt", "报表管理",   Ico.CHART,   "经营分析 · 趋势排行 · 网点毛利",     4},
        {"sys", "系统管理",   Ico.SLIDERS, "功能模块 · 账套设置 · 数据备份",     5},
    };

    /** 页面（二级菜单）：{域, 模块开关id, 路由, 图标, 标题, 副标题, order, pin 置顶标签(空串=不置顶)} */
    private static final Object[][] PAGES = {
        // —— 进销存管理 ——
        {"isc", "sale",      "order",     Ico.CART,      "销售开单", "开单 · 出库 · 收款",                 1, "快速开单"},
        {"isc", "sale",      "salesquote",Ico.RECEIPT,   "销售报价", "报价 · 有效期 · 一键转销售单",       1.5, ""},
        {"isc", "sale",      "aiorder",   Ico.SPARKLES,  "AI 一句话开单", "说一句人话 · 自动配货带价成草稿",    2, ""},
        {"isc", "sale",      "returns",   Ico.RETURN,    "退货办理", "销售退货 · 退回供应商 · 确认才动库存", 3, ""},
        {"isc", "products",  "products",  Ico.BOX,       "货品档案", "档案 · 编码条码 · 价格 · 低库存",     2, ""},
        {"isc", "sale",      "members",   Ico.USERS,     "会员营销", "会员档案 · 积分储值 · 消费记录",     2, ""},
        {"isc", "sale",      "approvals", Ico.CHECK_C,   "单据审批", "采购/销售/调拨/盘点 · 通过 · 驳回",  3, ""},
        {"isc", "sale",      "promotions",Ico.TAG,       "促销活动", "满减 · 折扣 · 赠品 · 启停",         3, ""},
        {"isc", "purchase",  "purchase",  Ico.TRUCK,     "采购进货", "采购单 · 确认入库 · 应付未付",        3, ""},
        {"isc", "purchase",  "reorder",   Ico.SPARKLES,  "智能补货", "建议补货 · 勾选即生成采购草稿",        4, ""},
        {"isc", "inventory", "inventory", Ico.WAREHOUSE, "库存管理", "实时库存 · 调拨 · 盘点 · 批次效期",   4, ""},
        {"isc", "inventory", "serial",    Ico.TAG,      "序列号追溯", "一物一码 · 全链路 · 质保",             5, ""},
        {"isc", "inventory", "assemble",  Ico.LAYERS,   "组装拆卸", "BOM 形态转换 · 整机件随单回写",       6, ""},
        {"isc", "crm",       "crm",       Ico.USERS,     "客户关系", "客户 360 · 跟进 · 线索池 · 商机",     5, ""},
        {"isc", "crm",       "customerprices",Ico.TAG,   "客户专属价", "选客户 · 专属价 · 对比默认售价",     6, ""},
        {"isc", "crm",       "rfm",        Ico.CHART,     "RFM 客户分层", "高价值 · 潜力 · 普通 · 流失风险 · 重算", 7, ""},
        // —— 财务管理 ——
        {"fin", "finance",   "finance",   Ico.WALLET,    "财务管理", "资金流水 · 损益 · 费用 · 账龄",       1, ""},
        {"fin", "finance",   "fpq",       Ico.RECEIPT,   "在线收款", "富掌柜扫码支付 · 主扫 / 被扫",        2, ""},
        {"fin", "finance",   "invoice",   Ico.WALLET,    "发票核销", "销项进项 · 待核销 · 逾期催收",         3, ""},
        // —— 人员管理 ——
        {"hr",  "service",   "service",   Ico.JOB,       "售后工单", "进厂维修 · 保养 · 领料出库",          1, ""},
        {"hr",  "machines",  "machines",  Ico.TAG,       "整机档案", "机号状态 · 去向追踪 · 服务历史",      2, ""},
        {"hr",  "employees", "commission",Ico.CHART,     "业绩提成", "按业务员汇总 · 提成额 · 单据明细",    3, ""},
        // —— 报表管理 ——
        {"rpt", "reports",   "reports",   Ico.CHART,     "报表分析", "销售趋势 · 排行 · 毛利 · 网点",       1, ""},
        // —— 系统管理 ——
        {"sys", "rbac",      "mine",      Ico.SLIDERS,   "功能模块", "按行业启用 · 可随时手动调整",         1, ""},
    };

    /** 功能域配色（避免注册表里写死主题色，跟随主题切换） */
    private static int domainColor(String domain, XTheme th) {
        switch (domain) {
            case "isc": return th.BLUE;
            case "fin": return th.OK;
            case "hr":  return th.GREEN;
            case "rpt": return th.ACC_HI;
            default:    return th.WARN;
        }
    }

    /** 渲染「功能菜单」：一级功能域（含条目数）→ 二级功能行，全部由注册表自动归集，
     *  空域（域内模块全被关闭）自动隐藏。 */
    private static void addFunctionMenu(final MainActivity h, final Kit k, final XTheme th, LinearLayout col) {
        List<Object[]> ds = new ArrayList<>();
        for (Object[] d : DOMAINS) ds.add(d);
        Collections.sort(ds, new Comparator<Object[]>() {
            @Override public int compare(Object[] a, Object[] b) { return ((Integer) a[4]) - ((Integer) b[4]); }
        });
        LinearLayout holder = k.col();

        // —— 置顶快捷入口（PAGES 中声明了 pin 的功能，恒在功能菜单最顶部）——
        int pinsShown = 0;
        LinearLayout pinCard = k.card();
        pinCard.setPadding(k.dp(8), k.dp(6), k.dp(8), k.dp(6));
        for (Object[] p : PAGES) {
            final String pin = (String) p[7];
            if (pin.isEmpty() || !h.moduleOn((String) p[1])) continue;
            final String pro = (String) p[2];
            if (pinsShown > 0) pinCard.addView(k.divider());
            pinCard.addView(k.listRow((String) p[3], th.ACC, pin, (String) p[5], null,
                new Runnable() { @Override public void run() { h.push(pro, null); } }));
            pinsShown++;
        }
        if (pinsShown > 0) {
            holder.addView(k.sectionHeader("快捷入口", "常用功能置顶", null));
            holder.addView(pinCard);
        }

        int domainsShown = 0;
        for (Object[] d : ds) {
            final String did = (String) d[0];
            final String dLabel = (String) d[1];
            final String dDesc = (String) d[3];
            final int dColor = domainColor(did, th);
            // 二级：域内页面按 order 自动排序，受模块开关过滤
            List<Object[]> ps = new ArrayList<>();
            for (Object[] p : PAGES) if (did.equals(p[0]) && h.moduleOn((String) p[1])) ps.add(p);
            if (ps.isEmpty()) continue;                        // 空域不显示
            Collections.sort(ps, new Comparator<Object[]>() {
                @Override public int compare(Object[] a, Object[] b) { return ((Integer) a[6]) - ((Integer) b[6]); }
            });

            // —— 一级：功能域行（图标 + 名称 + 说明 + 条目数）——
            LinearLayout dh = k.row();
            dh.setPadding(0, k.dp(14), 0, k.dp(7));
            IconView di = new IconView(h, (String) d[2], dColor, k.dp(15), 1f);
            dh.addView(di, new LinearLayout.LayoutParams(k.dp(15), k.dp(15)));
            LinearLayout dmid = k.col();
            dmid.addView(k.strong(dLabel, Kit.T_CAP, th.SUB));
            dmid.addView(k.txt(dDesc, Kit.T_MICRO, th.DIM), k.fullTop(2));
            LinearLayout.LayoutParams dmp = new LinearLayout.LayoutParams(0, -2, 1f);
            dmp.leftMargin = k.dp(8);
            dh.addView(dmid, dmp);
            dh.addView(k.txt(ps.size() + " 项", Kit.T_MICRO, th.DIM));
            holder.addView(dh);

            // —— 二级：域内功能行 ——
            LinearLayout card = k.card();
            card.setPadding(k.dp(8), k.dp(6), k.dp(8), k.dp(6));
            for (int i = 0; i < ps.size(); i++) {
                Object[] p = ps.get(i);
                if (i > 0) card.addView(k.divider());
                final String route = (String) p[2];
                card.addView(k.listRow((String) p[3], dColor, (String) p[4], (String) p[5], null,
                    new Runnable() { @Override public void run() { h.push(route, null); } }));
            }
            holder.addView(card);
            domainsShown++;
        }
        if (domainsShown == 0) return;                         // 全被模块开关关闭时不占位
        col.addView(holder, k.full(14));
    }

    public static View build(final MainActivity h) {
        final Kit k = h.k;
        final XTheme th = h.th;

        LinearLayout col = k.page();
        col.setPadding(k.dp(16), k.dp(14), k.dp(16), k.dp(96));

        // ==================== 资料头 ====================
        LinearLayout prof = k.row();
        prof.setBackground(k.cardBg());
        prof.setPadding(k.dp(16), k.dp(16), k.dp(16), k.dp(16));
        prof.addView(k.avatar(h.activeWsName, h.userEmail, 54),
            new LinearLayout.LayoutParams(k.dp(54), k.dp(54)));
        LinearLayout info = k.col();
        LinearLayout.LayoutParams ip = new LinearLayout.LayoutParams(0, -2, 1f);
        ip.leftMargin = k.dp(13);
        String nm = h.userEmail.isEmpty() ? "已登录" : h.userEmail;
        TextView name = k.strong(nm, Kit.T_H3, th.TXT);
        name.setSingleLine(true);
        name.setEllipsize(android.text.TextUtils.TruncateAt.END);
        info.addView(name);
        info.addView(k.txt(roleLine(h), Kit.T_CAP, th.DIM), k.fullTop(4));
        prof.addView(info, ip);
        col.addView(prof, k.full(12));

        // ==================== 当前账套 ====================
        LinearLayout wsCard = k.card();
        LinearLayout wr = k.row();
        LinearLayout wl = k.col();
        wl.addView(k.txt("当前账套", Kit.T_MICRO, th.DIM));
        TextView wn = k.strong(h.activeWsName.isEmpty() ? "我的账套" : h.activeWsName, Kit.T_H3, th.TXT);
        wn.setPadding(0, k.dp(4), 0, 0);
        wl.addView(wn);
        wr.addView(wl, new LinearLayout.LayoutParams(0, -2, 1f));
        wr.addView(k.tag(h.needSetup ? "未开账" : "经营中", h.needSetup ? th.WARN : th.OK));
        wsCard.addView(wr, k.full(12));
        LinearLayout wops = k.row();
        wops.addView(k.ghostBtn("切换 / 新建账套", () -> {
            h.showWorkspaceSheet();
        }), new LinearLayout.LayoutParams(0, -2, 1f));
        wsCard.addView(wops);
        col.addView(wsCard, k.full(14));

        // ==================== 数据概览 ====================
        LinearLayout stats = k.col();
        stats.addView(k.sectionHeader("经营概览", null, null));
        LinearLayout statsCard = k.card();
        final LinearLayout statsGrid = k.col();
        statsCard.addView(statsGrid);
        statsGrid.addView(k.loadingRow("加载中…"));
        stats.addView(statsCard);
        col.addView(stats, k.full(14));

        h.bg(() -> {
            JSONObject ov = null;
            try { ov = Api.get(h, "/api/reports/overview"); } catch (Exception ignore) { }
            final JSONObject o = ov;
            h.ui(() -> {
                statsGrid.removeAllViews();
                if (o == null) { statsGrid.addView(k.txt("概览加载失败，下拉重试", Kit.T_CAP, th.DIM)); return; }
                addTriple(k, th, statsGrid,
                    new String[]{"商品", "客户", "仓库"},
                    new String[]{String.valueOf(o.optInt("products")), String.valueOf(o.optInt("customers")),
                        String.valueOf(o.optInt("warehouses"))});
                addTriple(k, th, statsGrid,
                    new String[]{"供应商", "低库存", "库存成本"},
                    new String[]{String.valueOf(o.optInt("suppliers")), String.valueOf(o.optInt("low_stock")),
                        k.shortMoney(o.optDouble("inventory_value", 0))});
                addTriple(k, th, statsGrid,
                    new String[]{"今日销售", "本月销售", "应收余额"},
                    new String[]{k.shortMoney(o.optDouble("today_sales", 0)),
                        k.shortMoney(o.optDouble("month_sales", 0)),
                        k.shortMoney(o.optDouble("receivable", 0))});
            });
        });

        // ==================== 功能菜单（v1.9.0：一二级菜单 · 按功能域自动归集） ====================
        // 页面入口不再逐条手写：由 DOMAINS / PAGES 注册表自动归集（与网页端 PAGES 同口径，v1.9.1 固定 5 个一级菜单）
        addFunctionMenu(h, k, th, col);

        // ==================== 离线能力（v1.15.0：离线单据 / 打印中心 / 签字） ====================
        final int pendCnt = OfflineDb.get(h).pendingCount();
        col.addView(k.sectionHeader("离线能力", pendCnt > 0 ? "待同步 " + pendCnt + " 单" : null, null));
        LinearLayout offCard = k.card();
        offCard.setPadding(k.dp(8), k.dp(6), k.dp(8), k.dp(6));
        offCard.addView(k.listRow(Ico.CLOCK, th.WARN, "离线单据",
            (h.isOnline() ? "在线" : "离线") + (pendCnt > 0 ? " · 待同步 " + pendCnt + " 单" : " · 无待同步"),
            null, () -> h.push("offline", null)));
        offCard.addView(k.divider());
        offCard.addView(k.listRow(Ico.TAG, th.ACC, "打印中心", "单据 / 条码标签 / 物料卡（蓝牙）", null,
            () -> h.push("print", null)));
        offCard.addView(k.divider());
        offCard.addView(k.listRow(Ico.EDIT, th.BLUE, "签字", "客户手写签字，随单据保存", null,
            () -> h.push("sign", null)));
        col.addView(offCard, k.full(14));

        // ==================== 设置 ====================
        col.addView(k.sectionHeader("设置", null, null));
        LinearLayout setCard = k.card();
        setCard.setPadding(k.dp(8), k.dp(6), k.dp(8), k.dp(6));
        setCard.addView(k.listRow(Ico.PALETTE, th.ACC, "外观主题", th.subtitle(), null, h::showThemeSheet));
        setCard.addView(k.divider());
        setCard.addView(k.listRow(Ico.SLIDERS, th.BLUE, "功能模块",
            h.featuresAll ? "已启用全部模块" : ("已按行业启用 " + h.features.size() + " 个模块"), null,
            () -> moduleSheet(h)));
        setCard.addView(k.divider());
        setCard.addView(k.listRow(Ico.BELL, th.WARN, "今日待办", "库存 · 单据 · 批次 · 客户跟进", null,
            h::showAlertSheet));
        setCard.addView(k.divider());
        setCard.addView(k.listRow(Ico.SCAN, th.GREEN, "扫码查货", "条码 / SKU 精确匹配", null,
            () -> ScreenProducts.scanSheet(h)));
        setCard.addView(k.divider());
        setCard.addView(k.listRow(Ico.SCAN, th.BLUE, "EDA51 扫码设置", "扫码头模式 · 自测 · 一键配置", null,
            () -> h.push("scanner", null)));
        setCard.addView(k.divider());
        setCard.addView(k.listRow(Ico.REFRESH, th.ACC_HI, "刷新全部数据", "重新拉取账号与账套信息", null,
            () -> { h.toast("正在刷新…"); h.loadMe(); }));
        col.addView(setCard, k.full(14));

        // ==================== 关于 ====================
        col.addView(k.sectionHeader("关于", null, null));
        LinearLayout about = k.card();
        LinearLayout ar = k.row();
        View mark = h.mark(40);
        ar.addView(mark, new LinearLayout.LayoutParams(k.dp(40), k.dp(40)));
        LinearLayout al = k.col();
        LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(0, -2, 1f);
        alp.leftMargin = k.dp(12);
        al.addView(k.strong("小莓ERP系统", Kit.T_H3, th.TXT));
        al.addView(k.txt("版本 v" + BuildConfig.VERSION_NAME + "（" + BuildConfig.VERSION_CODE + "）", Kit.T_MICRO, th.DIM),
            k.fullTop(4));
        ar.addView(al, alp);
        about.addView(ar, k.full(12));
        about.addView(k.txt("数据云端一体存储，手机与网页实时一致；"
            + "账套之间数据完全隔离，可随时导出备份。", Kit.T_CAP, th.SUB), k.full(12));
        about.addView(k.listRow(Ico.REFRESH, th.ACC, "检查更新", "当前版本 v" + BuildConfig.VERSION_NAME, null, h::checkUpdate), k.full(0));
        about.addView(k.divider(), k.full(0));
        TextView logout = k.ghostBtn("退出登录", h::logout);
        logout.setTextColor(th.DANGER);
        about.addView(logout, k.full(0));
        col.addView(about, k.full(14));

        TextView foot = k.txt("小莓ERP系统 · 进销存 / 售后 / 会计一体　© MBBM", Kit.T_MICRO, th.DIM);
        foot.setGravity(Gravity.CENTER);
        foot.setPadding(0, k.dp(8), 0, 0);
        col.addView(foot);

        h.setRefresh(() -> h.render());
        return k.scroll(col);
    }

    private static String roleLine(MainActivity h) {
        List<String> bits = new ArrayList<>();
        if (!h.industry.isEmpty()) bits.add(h.industry);
        if (!h.activeRole.isEmpty()) bits.add(MainActivity.roleLabel(h.activeRole));
        bits.add("数据云端一体");
        StringBuilder sb = new StringBuilder();
        for (String b : bits) {
            if (b == null || b.isEmpty()) continue;
            if (sb.length() > 0) sb.append(" · ");
            sb.append(b);
        }
        return sb.toString();
    }

    private static void addTriple(Kit k, XTheme th, LinearLayout parent, String[] labels, String[] values) {
        LinearLayout r = k.row();
        LinearLayout.LayoutParams rp = new LinearLayout.LayoutParams(-1, -2);
        rp.topMargin = k.dp(10);
        parent.addView(r, rp);
        for (int i = 0; i < labels.length; i++) {
            LinearLayout c = k.col();
            c.setGravity(Gravity.CENTER);
            c.addView(k.txt(labels[i], Kit.T_MICRO, th.DIM));
            TextView v = k.num(values[i], Kit.T_H3, th.TXT, true);
            v.setPadding(0, k.dp(5), 0, 0);
            c.addView(v);
            LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(0, -2, 1f);
            r.addView(c, cp);
        }
    }

    // ============================================================
    //  功能模块开关
    // ============================================================

    private static void moduleSheet(final MainActivity h) {
        final Kit k = h.k;
        LinearLayout c = k.col();
        c.addView(k.loadingRow("加载中…"));
        h.showSheet("功能模块", h.industry.isEmpty() ? "按账套启用能力" : ("行业：" + h.industry), c);

        h.bg(() -> {
            JSONObject o = null;
            String err = null;
            try { o = Api.get(h, "/api/settings/modules"); } catch (Exception e) { err = e.getMessage(); }
            final JSONObject data = o;
            final String ee = err;
            h.ui(() -> {
                LinearLayout c2 = k.col();
                if (ee != null || data == null) {
                    c2.addView(k.txt(ee == null ? "加载失败" : ee, Kit.T_SM, h.th.DANGER));
                    c2.addView(k.ghostBtn("重试", () -> moduleSheet(h)), k.fullTop(12));
                    if (h.overlay().getVisibility() == View.VISIBLE) h.showSheet("功能模块", null, c2);
                    return;
                }
                JSONArray mods = data.optJSONArray("modules");
                JSONArray enabled = data.optJSONArray("enabled");
                boolean all = data.optBoolean("all", true);
                final List<String> on = new ArrayList<>();
                final List<String> allIds = new ArrayList<>();
                for (int i = 0; mods != null && i < mods.length(); i++) {
                    JSONObject m = mods.optJSONObject(i);
                    if (m != null) allIds.add(m.optString("id"));
                }
                if (all) on.addAll(allIds);
                else for (int i = 0; enabled != null && i < enabled.length(); i++) on.add(enabled.optString(i));

                boolean canEdit = "owner".equals(h.activeRole) || "admin".equals(h.activeRole);
                c2.addView(k.txt(canEdit
                        ? "关闭的模块会在底部导航与快捷入口中隐藏，网页端同步生效。"
                        : "仅账套所有者 / 管理员可以修改模块开关。",
                    Kit.T_MICRO, h.th.DIM), k.full(12));

                // 按分组渲染
                Map<String, List<JSONObject>> byGroup = new LinkedHashMap<>();
                for (int i = 0; mods != null && i < mods.length(); i++) {
                    JSONObject m = mods.optJSONObject(i);
                    if (m == null) continue;
                    String g = m.optString("group", "other");
                    List<JSONObject> l = byGroup.get(g);
                    if (l == null) { l = new ArrayList<>(); byGroup.put(g, l); }
                    l.add(m);
                }
                final LinearLayout chipsHolder = k.col();
                for (Map.Entry<String, List<JSONObject>> e : byGroup.entrySet()) {
                    String gLabel = e.getKey();
                    for (String[] g : GROUPS) if (g[0].equals(e.getKey())) gLabel = g[1];
                    chipsHolder.addView(k.strong(gLabel, Kit.T_CAP, h.th.SUB), k.fullTop(12));
                    LinearLayout wrapRow = k.col();
                    // 每行 3 个
                    List<JSONObject> list = e.getValue();
                    for (int i = 0; i < list.size(); i += 3) {
                        LinearLayout line = k.row();
                        for (int j = i; j < Math.min(i + 3, list.size()); j++) {
                            final JSONObject m = list.get(j);
                            final String id = m.optString("id");
                            final TextView chip = k.chip(m.optString("label", id), on.contains(id), null);
                            chip.setGravity(Gravity.CENTER);
                            if (canEdit) {
                                k.tap(chip, Kit.R_PILL, () -> {
                                    if (on.contains(id)) on.remove(id); else on.add(id);
                                    boolean selected = on.contains(id);
                                    chip.setTextColor(selected ? k.onAccent() : h.th.SUB);
                                    chip.setBackground(selected ? k.solid(h.th.ACC, Kit.R_PILL)
                                        : k.roundStroke(Kit.R_PILL, h.th.PANEL2, h.th.hairline(), 1f));
                                });
                            }
                            LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(0, -2, 1f);
                            cp.bottomMargin = k.dp(7);
                            if (j > i) cp.leftMargin = k.dp(7);
                            line.addView(chip, cp);
                        }
                        wrapRow.addView(line);
                    }
                    chipsHolder.addView(wrapRow);
                }
                c2.addView(chipsHolder, k.full(0));

                if (canEdit) {
                    c2.addView(k.primaryBtn("保存模块配置", () -> {
                        JSONArray arr = new JSONArray();
                        for (String s : on) arr.put(s);
                        JSONObject body = new JSONObject();
                        try { body.put("features", arr); } catch (Exception ignore) { }
                        h.hideSheet();
                        h.bg(() -> {
                            try {
                                Api.put(h, "/api/settings/features", body);
                                h.ui(() -> {
                                    h.toast("模块配置已保存");
                                    // 重新拉取，让导航即刻反映
                                    h.loadMe();
                                });
                            } catch (Exception e) { h.ui(() -> h.toastErr(e)); }
                        });
                    }), k.fullTop(16));
                    c2.addView(k.textBtn("恢复为本行业推荐配置", h.th.DIM, () -> {
                        h.hideSheet();
                        h.bg(() -> {
                            try {
                                Api.postNoBody(h, "/api/settings/features/reset");
                                h.ui(() -> { h.toast("已按行业重置"); h.loadMe(); });
                            } catch (Exception e) { h.ui(() -> h.toastErr(e)); }
                        });
                    }), k.fullTop(10));
                }
                if (h.overlay().getVisibility() == View.VISIBLE) {
                    h.showSheet("功能模块", "已启用 " + on.size() + " / " + allIds.size() + " 个", c2);
                }
            });
        });
    }

    private ScreenMine() { }
}
