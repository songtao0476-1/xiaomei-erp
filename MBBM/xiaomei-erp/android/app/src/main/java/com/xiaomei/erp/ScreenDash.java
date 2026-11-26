package com.xiaomei.erp;

import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * 工作台 · 经营看板
 *
 * 一次 /api/reports/cockpit 请求即取回全部决策数据（后端已在 v3.23 聚合），
 * 页面按「今天 → 本月 → 趋势 → 资金 → 风险 → 榜单 → 快捷」的信息金字塔排布，
 * 让老板三秒看懂今天的生意。
 */
public class ScreenDash {

    public static View build(final MainActivity h) {
        final FrameLayout host = new FrameLayout(h);
        host.addView(h.k.scroll(h.k.skeletonList(3)), new ViewGroup.LayoutParams(-1, -1));
        h.setRefresh(() -> load(h, host));
        load(h, host);
        return host;
    }

    private static void load(final MainActivity h, final FrameLayout host) {
        h.bg(() -> {
            JSONObject cp = null;
            Exception err = null;
            try { cp = Api.get(h, "/api/reports/cockpit"); } catch (Exception e) { err = e; }
            final JSONObject data = cp;
            final Exception e2 = err;
            h.ui(() -> {
                host.removeAllViews();
                try {
                    host.addView(data == null ? errorView(h, e2) : content(h, data),
                        new ViewGroup.LayoutParams(-1, -1));
                } catch (Throwable t) {
                    // 兜底：字段口径变化 / 脏数据导致的构建异常，绝不能把整页留白（v1.7.0 血泪教训）
                    android.util.Log.e("XMERP", "看板渲染失败，降级为错误态", t);
                    host.removeAllViews();
                    host.addView(errorView(h, t instanceof Exception ? (Exception) t : null),
                        new ViewGroup.LayoutParams(-1, -1));
                }
                h.doneRefresh();
            });
        });
    }

    private static View errorView(MainActivity h, Exception e) {
        Kit k = h.k;
        LinearLayout col = k.page();
        col.addView(k.emptyState(Ico.ALERT, "看板数据加载失败",
            e instanceof Api.ApiException ? e.getMessage() : "请检查网络后下拉重试",
            "重新加载", () -> { h.render(); }));
        return k.scroll(col);
    }

    // ============================================================

    private static View content(final MainActivity h, JSONObject cp) {
        final Kit k = h.k;
        final XTheme th = h.th;

        JSONObject ov = cp.optJSONObject("overview");
        if (ov == null) ov = new JSONObject();
        JSONObject profit = cp.optJSONObject("profit");
        if (profit == null) profit = new JSONObject();
        JSONObject cash = cp.optJSONObject("cash");
        if (cash == null) cash = new JSONObject();
        JSONObject inv = cp.optJSONObject("inventory");
        if (inv == null) inv = new JSONObject();
        JSONObject ar = cp.optJSONObject("ar");
        if (ar == null) ar = new JSONObject();
        JSONObject ap = cp.optJSONObject("ap");
        if (ap == null) ap = new JSONObject();
        JSONArray sales14 = cp.optJSONArray("sales14");
        JSONArray low = cp.optJSONArray("low_stock");
        JSONArray top = cp.optJSONArray("top_products");
        int svcOpen = cp.optInt("service_open", 0);

        LinearLayout col = k.page();

        // ==================== 问候 ====================
        LinearLayout greetRow = k.row();
        LinearLayout gl = k.col();
        String who = h.activeWsName.isEmpty() ? "" : "，" + h.activeWsName;
        String hello = k.greet() + who;
        TextView hi = k.h1(hello.length() > 16 ? hello.substring(0, 15) + "…" : hello);
        gl.addView(hi);
        String sub = k.todayLabel();
        if (h.needSetup) sub += " · 账套未开账";
        TextView subT = k.txt(sub, Kit.T_CAP, h.needSetup ? th.WARN : th.DIM);
        subT.setPadding(0, k.dp(5), 0, 0);
        gl.addView(subT);
        greetRow.addView(gl, new LinearLayout.LayoutParams(0, -2, 1f));

        // 数据刷新时间
        long nowTs = cp.optLong("now", System.currentTimeMillis());
        TextView stamp = k.txt(k.ago(nowTs), Kit.T_MICRO, th.DIM);
        greetRow.addView(stamp);
        col.addView(greetRow, k.full(14));

        // ==================== 今日销售（英雄卡） ====================
        double todaySales = ov.optDouble("today_sales", 0);
        double monthSales = ov.optDouble("month_sales", 0);
        int todayCnt = todayOrders(sales14);
        String foot = "今日 " + todayCnt + " 单　·　本月累计 " + k.shortMoney(monthSales);
        col.addView(k.heroCard("今日销售额", k.yuan(todaySales), "元", foot, Ico.TREND_UP, null), k.full(14));

        // ==================== 本月经营 KPI 2×2 ====================
        double netProfit = profit.optDouble("net_profit", 0);
        double gross = profit.optDouble("gross", 0);
        double margin = profit.optDouble("margin", 0);
        double invValue = ov.optDouble("inventory_value", inv.optDouble("total_value", 0));
        double arDue = ar.optDouble("total_due", 0);
        double apDue = ap.optDouble("total_due", 0);

        LinearLayout row1 = k.row();
        row1.addView(k.statTile("本月销售", k.shortMoney(profit.optDouble("revenue", monthSales)),
            th.ACC, Ico.CHART, profit.optInt("orders", 0) + " 单"), weight(k, true));
        row1.addView(k.statTile("本月净利", signed(k, netProfit),
            netProfit >= 0 ? th.OK : th.DANGER, Ico.WALLET,
            "毛利 " + k.shortMoney(gross) + " · " + trimPct(margin)), weight(k, false));
        col.addView(row1, k.full(10));

        LinearLayout row2 = k.row();
        row2.addView(k.statTile("库存成本", k.shortMoney(invValue), th.BLUE, Ico.BOX,
            inv.optInt("sku_count", 0) + " 个有货 SKU"), weight(k, true));
        row2.addView(k.statTile("应收 / 应付", k.shortMoney(arDue) + " / " + k.shortMoney(apDue),
            th.WARN, Ico.RECEIPT, "净敞口 " + k.shortMoney(arDue - apDue)), weight(k, false));
        col.addView(row2, k.full(14));

        // ==================== 近 14 日销售趋势 ====================
        LinearLayout trendCard = k.card();
        LinearLayout th0 = k.sectionHeader("近 14 日销售", "报表", () -> h.nav("products"));
        trendCard.addView(th0);

        double[] series = new double[14];
        String[] labels = new String[14];
        double sum14 = 0, peak = 0;
        int peakIdx = 0;
        String[] days = lastDays(14);
        Map<String, Double> dayMap = new HashMap<>();
        for (int i = 0; sales14 != null && i < sales14.length(); i++) {
            JSONObject r = sales14.optJSONObject(i);
            if (r == null) continue;
            dayMap.put(r.optString("day"), r.optDouble("total", 0));
        }
        SimpleDateFormat mdf = new SimpleDateFormat("M/d", Locale.CHINA);
        Calendar cc = Calendar.getInstance();
        cc.add(Calendar.DAY_OF_MONTH, -13);
        for (int i = 0; i < 14; i++) {
            Double v = dayMap.get(days[i]);
            series[i] = v == null ? 0 : v;
            labels[i] = mdf.format(cc.getTime());
            cc.add(Calendar.DAY_OF_MONTH, 1);
            sum14 += series[i];
            if (series[i] > peak) { peak = series[i]; peakIdx = i; }
        }

        Charts.Trend chart = new Charts.Trend(h, k, th);
        chart.setData(series, labels);
        LinearLayout.LayoutParams chp = new LinearLayout.LayoutParams(-1, k.dp(128));
        chp.topMargin = 0;
        trendCard.addView(chart, chp);

        LinearLayout sums = k.row();
        sums.setPadding(0, k.dp(10), 0, 0);
        sums.addView(miniStat(k, "区间合计", k.shortMoney(sum14)), weight(k, true));
        sums.addView(miniStat(k, "日均", k.shortMoney(sum14 / 14)), weight(k, true));
        sums.addView(miniStat(k, "峰值", peak > 0 ? k.shortMoney(peak) : "—"), weight(k, false));
        trendCard.addView(sums);
        col.addView(trendCard, k.full(14));
        chart.post(chart::animateIn);

        // ==================== 资金与库存健康 ====================
        LinearLayout moneyCard = k.card();
        moneyCard.addView(k.sectionHeader("近 30 日资金", null, null));
        double income = cash.optDouble("income", 0);
        double expense = cash.optDouble("expense", 0);
        LinearLayout cashRow = k.row();
        LinearLayout donutBox = k.col();
        donutBox.setGravity(Gravity.CENTER);
        Charts.Donut donut = new Charts.Donut(h, k, th);
        donut.setData(new double[]{Math.max(income, 0.0001), Math.max(expense, 0.0001)},
            new int[]{th.OK, th.ACC}, k.shortMoney(income - expense), "净流入");
        donutBox.addView(donut, new LinearLayout.LayoutParams(k.dp(112), k.dp(112)));
        cashRow.addView(donutBox, new LinearLayout.LayoutParams(k.dp(118), -2));

        LinearLayout cashList = k.col();
        cashList.setPadding(k.dp(10), 0, 0, 0);
        cashList.addView(cashLine(k, "回款", k.money(income), th.OK, Ico.ARROW_DOWN));
        cashList.addView(cashLine(k, "付款", k.money(expense), th.ACC, Ico.ARROW_UP));
        cashList.addView(cashLine(k, "净流入", k.money(income - expense),
            income - expense >= 0 ? th.OK : th.DANGER, Ico.WALLET));
        JSONObject turnover = inv.optJSONObject("turnover");
        int tDays = turnover == null ? -1 : turnover.optInt("days", -1);
        cashList.addView(cashLine(k, "库存周转", tDays > 0 ? tDays + " 天" : "数据不足", th.BLUE, Ico.REFRESH));
        cashRow.addView(cashList, new LinearLayout.LayoutParams(0, -2, 1f));
        moneyCard.addView(cashRow);
        col.addView(moneyCard, k.full(14));
        donut.post(donut::animateIn);

        // ==================== 风险预警 ====================
        int lowN = low == null ? 0 : low.length();
        JSONObject slow = inv.optJSONObject("slow");
        double slowVal = slow == null ? 0 : slow.optDouble("value", 0);
        boolean hasRisk = lowN > 0 || svcOpen > 0 || slowVal > 0 || arDue > 0;

        if (hasRisk) {
            LinearLayout risk = k.card();
            risk.addView(k.sectionHeader("风险与待办", "待办中心", h::showAlertSheet));

            if (lowN > 0) {
                risk.addView(riskLine(h, Ico.SPARKLES, th.WARN, "智能补货建议",
                    lowN + " 个商品已触达安全库存，勾选即生成多品采购草稿", "去补货",
                    () -> h.push("reorder", null)));
            }
            if (svcOpen > 0) {
                risk.addView(riskLine(h, Ico.JOB, th.AMBER, "在修工单",
                    "维修中 / 待结算 / 已完工共 " + svcOpen + " 张", "去处理",
                    () -> h.nav("service")));
            }
            if (slowVal > 0) {
                risk.addView(riskLine(h, Ico.CLOCK, th.BLUE, "呆滞库存",
                    "超 " + inv.optInt("slow_days", 90) + " 天未动销，占用资金 " + k.shortMoney(slowVal),
                    null, null));
            }
            if (arDue > 0) {
                risk.addView(riskLine(h, Ico.RECEIPT, th.DANGER, "应收账款",
                    "共 " + (ar.optJSONArray("rows") == null ? 0 : ar.optJSONArray("rows").length())
                        + " 个客户有欠款，合计 " + k.shortMoney(arDue),
                    null, null));
            }
            col.addView(risk, k.full(14));
        }
        android.util.Log.e("XMERP-DASH", "after risk hasRisk=" + hasRisk + " top=" + (top==null?0:top.length()));

        // ==================== 畅销榜 ====================
        if (top != null && top.length() > 0) {
            LinearLayout topCard = k.card();
            topCard.addView(k.sectionHeader("热销商品 Top " + top.length(), null, null));
            double max = 0;
            for (int i = 0; i < top.length(); i++) {
                JSONObject p = top.optJSONObject(i);
                if (p != null) max = Math.max(max, p.optDouble("revenue", 0));
            }
            for (int i = 0; i < top.length(); i++) {
                JSONObject p = top.optJSONObject(i);
                if (p == null) continue;
                double rev = p.optDouble("revenue", 0);
                View bar = Charts.hBar(k, th, (i + 1) + ". " + p.optString("name", "—"),
                    k.shortMoney(rev), max > 0 ? (float) (rev / max) : 0f, Charts.pick(th, i));
                LinearLayout.LayoutParams bp = new LinearLayout.LayoutParams(-1, -2);
                bp.topMargin = k.dp(9);
                topCard.addView(bar, bp);
            }
            col.addView(topCard, k.full(14));
        }

        // ==================== 业务中心（v3.27：六大业务屏入口，受模块开关控制） ====================
        List<String[]> biz = new ArrayList<>();
        if (h.moduleOn("inventory")) biz.add(new String[]{Ico.WAREHOUSE, "库存管理", "inventory"});
        if (h.moduleOn("purchase")) biz.add(new String[]{Ico.TRUCK, "采购进货", "purchase"});
        if (h.moduleOn("crm")) biz.add(new String[]{Ico.USERS, "客户关系", "crm"});
        if (h.moduleOn("machines")) biz.add(new String[]{Ico.TAG, "整机档案", "machines"});
        if (h.moduleOn("reports")) biz.add(new String[]{Ico.CHART, "报表分析", "reports"});
        if (h.moduleOn("finance")) biz.add(new String[]{Ico.WALLET, "财务管理", "finance"});
        if (h.moduleOn("finance")) biz.add(new String[]{Ico.RECEIPT, "在线收款", "fpq"});
        android.util.Log.e("XMERP-DASH", "biz size=" + biz.size() + " featuresAll=" + h.moduleOn("purchase"));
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

        // ==================== 快捷操作 ====================
        android.util.Log.e("XMERP-DASH", "quick section reached");
        col.addView(k.sectionHeader("快捷操作", null, null));
        LinearLayout grid = k.col();
        grid.setBackground(k.cardBg());
        grid.setPadding(k.dp(6), k.dp(12), k.dp(6), k.dp(12));
        List<Runnable> acts = new ArrayList<>();
        List<String[]> icons = new ArrayList<>();
        // ⚠ 与下面 acts 必须逐项同序同长（idx 直接索引两表）；末行按 4 列对齐，故取 12 项满格
        icons.add(new String[]{Ico.SPARKLES, "AI 开单"});
        icons.add(new String[]{Ico.CART, "销售开单"});
        icons.add(new String[]{Ico.RETURN, "退货办理"});
        icons.add(new String[]{Ico.TAG, "序列号追溯"});
        icons.add(new String[]{Ico.BOX, "智能补货"});
        icons.add(new String[]{Ico.PLUS, "新增商品"});
        icons.add(new String[]{Ico.JOB, "新建报修"});
        icons.add(new String[]{Ico.SCAN, "扫码查货"});
        icons.add(new String[]{Ico.ALERT, "库存预警"});
        icons.add(new String[]{Ico.BELL, "待办中心"});
        icons.add(new String[]{Ico.PALETTE, "外观主题"});
        icons.add(new String[]{Ico.SWAP, "切换账套"});

        acts.add(() -> h.nav("aiorder"));
        acts.add(() -> h.nav("order"));
        acts.add(() -> h.nav("returns"));
        acts.add(() -> h.nav("serial"));
        acts.add(() -> h.nav("reorder"));
        acts.add(() -> ScreenProducts.newProductSheet(h));
        acts.add(() -> h.nav("service", 2));
        acts.add(() -> ScreenProducts.scanSheet(h));
        acts.add(() -> h.nav("products", "low"));
        acts.add(h::showAlertSheet);
        acts.add(h::showThemeSheet);
        acts.add(h::showWorkspaceSheet);

        // 行数按条目数自适应（原先是写死的 2 行 × 4 列：多一个入口就 IndexOutOfBounds，
        // 少一个又会空出半行 —— 这类「条目数与循环上界必须手工同步」的写法是隐性雷）
        // 两表长度仍可能被单独改短，故索引同时校验 acts，避免退化成 IndexOutOfBoundsException
        for (int r = 0; r * 4 < icons.size(); r++) {
            LinearLayout line = k.row();
            for (int c = 0; c < 4; c++) {
                int idx = r * 4 + c;
                if (idx < icons.size() && idx < acts.size()) {
                    line.addView(quickCell(h, icons.get(idx)[0], icons.get(idx)[1], acts.get(idx)),
                        new LinearLayout.LayoutParams(0, -2, 1f));
                } else {
                    line.addView(new View(h), new LinearLayout.LayoutParams(0, -2, 1f));
                }
            }
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
            if (r > 0) lp.topMargin = k.dp(6);
            grid.addView(line, lp);
        }
        col.addView(grid, k.full(6));

        TextView tip = k.txt("数据实时来自云端账套，下拉即可刷新。", Kit.T_MICRO, th.DIM);
        tip.setGravity(Gravity.CENTER);
        tip.setPadding(0, k.dp(10), 0, 0);
        col.addView(tip);

        return k.scroll(col);
    }

    // ==================== 局部小部件 ====================

    private static LinearLayout.LayoutParams weight(Kit k, boolean left) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, -2, 1f);
        if (left) p.rightMargin = k.dp(5);
        else p.leftMargin = k.dp(5);
        return p;
    }

    private static LinearLayout miniStat(Kit k, String label, String value) {
        LinearLayout c = k.col();
        c.setGravity(Gravity.CENTER);
        c.addView(k.txt(label, Kit.T_MICRO, k.th.DIM));
        TextView v = k.num(value, Kit.T_SM, k.th.TXT, true);
        v.setPadding(0, k.dp(4), 0, 0);
        c.addView(v);
        return c;
    }

    private static LinearLayout cashLine(Kit k, String label, String value, int color, String icon) {
        LinearLayout r = k.row();
        r.setPadding(0, k.dp(6), 0, k.dp(6));
        r.addView(IconView.badge(k.act, icon, color, XTheme.alpha(color, k.th.light ? 0.12f : 0.18f), 26, 0.54f),
            new LinearLayout.LayoutParams(k.dp(26), k.dp(26)));
        TextView l = k.txt(label, Kit.T_SM, k.th.SUB);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, -2, 1f);
        lp.leftMargin = k.dp(9);
        r.addView(l, lp);
        r.addView(k.num(value, Kit.T_SM, color, true));
        return r;
    }

    private static LinearLayout riskLine(final MainActivity h, String icon, int color,
                                         String title, String desc, String action, final Runnable onClick) {
        final Kit k = h.k;
        LinearLayout r = k.row();
        r.setPadding(0, k.dp(9), 0, k.dp(9));
        r.addView(IconView.badge(h, icon, color, XTheme.alpha(color, h.th.light ? 0.12f : 0.18f), 34, 0.54f),
            new LinearLayout.LayoutParams(k.dp(34), k.dp(34)));
        LinearLayout mid = k.col();
        LinearLayout.LayoutParams mp = new LinearLayout.LayoutParams(0, -2, 1f);
        mp.leftMargin = k.dp(11);
        mid.addView(k.strong(title, Kit.T_SM, h.th.TXT));
        TextView d = k.txt(desc, Kit.T_MICRO, h.th.DIM);
        d.setPadding(0, k.dp(3), 0, 0);
        d.setLineSpacing(k.dp(2), 1.2f);
        mid.addView(d);
        r.addView(mid, mp);
        if (action != null) {
            TextView a = k.strong(action, Kit.T_MICRO, h.th.ACC_HI);
            a.setBackground(k.softPill(h.th.ACC));
            a.setPadding(k.dp(10), k.dp(5), k.dp(10), k.dp(5));
            k.tap(a, Kit.R_PILL, onClick);
            r.addView(a);
        }
        return r;
    }

    private static LinearLayout quickCell(final MainActivity h, String icon, String label, final Runnable r) {
        final Kit k = h.k;
        LinearLayout c = k.col();
        c.setGravity(Gravity.CENTER);
        c.setPadding(0, k.dp(8), 0, k.dp(8));
        c.addView(IconView.badge(h, icon, h.th.ACC, h.th.accSoft(), 42, 0.5f),
            new LinearLayout.LayoutParams(k.dp(42), k.dp(42)));
        TextView l = k.txt(label, 10.5f, h.th.SUB);
        l.setGravity(Gravity.CENTER);
        l.setPadding(0, k.dp(7), 0, 0);
        c.addView(l);
        k.tap(c, 14f, r);
        return c;
    }

    // ==================== 工具 ====================

    private static String signed(Kit k, double v) {
        return (v < 0 ? "-" : "") + k.shortMoney(Math.abs(v));
    }

    private static String trimPct(double v) {
        if (Math.abs(v) >= 100) return Math.round(v) + "%";
        return String.format(Locale.CHINA, "%.1f%%", v);
    }

    private static String[] lastDays(int n) {
        String[] out = new String[n];
        Calendar c = Calendar.getInstance();
        c.add(Calendar.DAY_OF_MONTH, -(n - 1));
        SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd", Locale.CHINA);
        for (int i = 0; i < n; i++) {
            out[i] = f.format(c.getTime());
            c.add(Calendar.DAY_OF_MONTH, 1);
        }
        return out;
    }

    /** sales14 里今日的单数（无今日数据则为 0） */
    private static int todayOrders(JSONArray sales14) {
        if (sales14 == null) return 0;
        String today = new SimpleDateFormat("yyyy-MM-dd", Locale.CHINA).format(new java.util.Date());
        for (int i = 0; i < sales14.length(); i++) {
            JSONObject r = sales14.optJSONObject(i);
            if (r != null && today.equals(r.optString("day"))) return r.optInt("cnt", 0);
        }
        return 0;
    }

    private ScreenDash() { }
}
