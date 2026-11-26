package com.xiaomei.erp;

import android.view.Gravity;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 报表屏（v3.27 · 手机端补齐六大业务屏之一）
 *
 * 数据全部取自对象型接口（cockpit / profit / warehouses），与网页端「报表分析 · 网点报表 · 库存健康」同源：
 *   概览 KPI → 销售趋势 → 商品排行 → 毛利与费用（7/30/90 天切换）→ 网点对比 → 库存健康与呆滞
 * 图表用 Charts（自绘，零依赖、随主题换色）。
 */
public class ScreenReports {

    private final MainActivity h;
    private final Kit k;
    private final XTheme th;

    private static final int[] DAYS = {7, 30, 90};
    private int dayIdx = 1;
    private LinearLayout profitBox, dayChips;

    public static View build(MainActivity h, Object arg) {
        return new ScreenReports(h).assemble();
    }

    private ScreenReports(MainActivity h) {
        this.h = h;
        this.k = h.k;
        this.th = h.th;
    }

    private View assemble() {
        LinearLayout page = k.page();
        page.setPadding(k.dp(16), k.dp(10), k.dp(16), k.dp(96));

        final LinearLayout body = k.col();
        page.addView(body);
        body.addView(k.skeletonCard());
        body.addView(k.skeletonCard(), k.fullTop(12));

        load(body);

        h.setRefresh(() -> {
            body.removeAllViews();
            body.addView(k.skeletonCard());
            load(body);
        });
        return k.scroll(page);
    }

    private void load(final LinearLayout body) {
        h.bg(() -> {
            JSONObject ck = null, warehouses = null;
            try { ck = Api.get(h, "/api/reports/cockpit"); } catch (Exception ignore) { }
            try { warehouses = Api.get(h, "/api/reports/warehouses"); } catch (Exception ignore) { }
            final JSONObject c = ck, w = warehouses;
            h.ui(() -> {
                h.doneRefresh();
                body.removeAllViews();
                if (c == null) {
                    body.addView(k.txt("报表加载失败，下拉重试", Kit.T_SM, th.DANGER));
                    return;
                }
                renderOverview(body, c);
                renderTrend(body, c);
                renderTop(body, c);
                renderProfit(body);
                renderWarehouses(body, w);
                renderHealth(body, c);
            });
        });
    }

    // ==================== 1. 概览 ====================

    private void renderOverview(LinearLayout body, JSONObject c) {
        JSONObject ov = Mob.obj(c, "overview");
        JSONObject pf = Mob.obj(c, "profit");
        body.addView(k.sectionHeader("经营概览", null, null));
        LinearLayout card = k.card();
        card.addView(Mob.triple(k, th, new String[][]{
            {"今日销售", k.shortMoney(Mob.num(ov, "today_sales")), "累计 " + Mob.intg(ov, "products") + " 个商品"},
            {"本月销售", k.shortMoney(Mob.num(ov, "month_sales")), "客户 " + Mob.intg(ov, "customers") + " 家"},
            {"本月净利", k.shortMoney(Mob.num(pf, "net_profit")), "毛利 " + k.shortMoney(Mob.num(pf, "gross"))}
        }), k.full(10));
        card.addView(Mob.triple(k, th, new String[][]{
            {"应收", k.shortMoney(Mob.num(ov, "receivable")), "客户欠款"},
            {"应付", k.shortMoney(Mob.num(ov, "payable")), "供应商欠款"},
            {"库存货值", k.shortMoney(Mob.num(ov, "inventory_value")), "按成本计"}
        }));
        body.addView(card, k.full(14));
    }

    // ==================== 2. 销售趋势 ====================

    private void renderTrend(LinearLayout body, JSONObject c) {
        JSONArray s = Mob.arr(c, "sales14");
        body.addView(k.sectionHeader("近 14 日销售趋势",
            "合计 " + k.shortMoney(sum(s, "total")), null));
        LinearLayout card = k.card();
        if (s.length() == 0) {
            card.addView(k.txt("暂无销售数据", Kit.T_CAP, th.DIM));
        } else {
            double[] v = new double[s.length()];
            String[] lb = new String[s.length()];
            for (int i = 0; i < s.length(); i++) {
                JSONObject o = s.optJSONObject(i);
                v[i] = Mob.num(o, "total");
                String d = Mob.str(o, "day");
                lb[i] = d.length() >= 10 ? d.substring(5) : d;
            }
            Charts.Trend t = new Charts.Trend(h, k, th);
            t.setData(v, lb);
            card.addView(t, new LinearLayout.LayoutParams(-1, k.dp(150)));
            t.animateIn();
            card.addView(k.txt("共 " + (int) sum(s, "cnt") + " 单 · 日均 " + k.shortMoney(sum(s, "total") / Math.max(1, s.length())),
                Kit.T_MICRO, th.DIM), k.fullTop(8));
        }
        body.addView(card, k.full(14));
    }

    private double sum(JSONArray a, String key) {
        double s = 0;
        for (int i = 0; i < a.length(); i++) s += Mob.num(a.optJSONObject(i), key);
        return s;
    }

    // ==================== 3. 商品排行 ====================

    private void renderTop(LinearLayout body, JSONObject c) {
        JSONArray top = Mob.arr(c, "top_products");
        body.addView(k.sectionHeader("商品销售排行", "TOP " + top.length(), null));
        LinearLayout card = k.card();
        if (top.length() == 0) {
            card.addView(k.txt("暂无销售明细", Kit.T_CAP, th.DIM));
        } else {
            double max = 0;
            for (int i = 0; i < top.length(); i++) max = Math.max(max, Mob.num(top.optJSONObject(i), "revenue"));
            for (int i = 0; i < top.length(); i++) {
                JSONObject p = top.optJSONObject(i);
                double rev = Mob.num(p, "revenue");
                View r = Charts.hBar(k, th, (i + 1) + ". " + Mob.str(p, "name"),
                    k.shortMoney(rev), max > 0 ? (float) (rev / max) : 0f, Charts.pick(th, i));
                LinearLayout.LayoutParams rp = new LinearLayout.LayoutParams(-1, -2);
                if (i > 0) rp.topMargin = k.dp(10);
                card.addView(r, rp);
                card.addView(k.txt("售出 " + Mob.intg(p, "qty") + " " + Mob.dash(Mob.str(p, "unit"))
                    + " · 毛利 " + k.shortMoney(Mob.num(p, "profit")), Kit.T_MICRO, th.DIM));
            }
        }
        body.addView(card, k.full(14));
    }

    // ==================== 4. 毛利与费用 ====================

    private void renderProfit(LinearLayout body) {
        body.addView(k.sectionHeader("毛利与费用", "切换统计区间", null));
        dayChips = k.row();
        renderDayChips();
        body.addView(dayChips, k.full(10));
        profitBox = k.col();
        body.addView(profitBox);
        loadProfit();
    }

    private void renderDayChips() {
        dayChips.removeAllViews();
        for (int i = 0; i < DAYS.length; i++) {
            final int fi = i;
            TextView c = k.chip("近 " + DAYS[i] + " 天", dayIdx == i, () -> {
                if (dayIdx == fi) return;
                dayIdx = fi;
                renderDayChips();
                loadProfit();
            });
            LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, -2, 1f);
            if (i > 0) p.leftMargin = k.dp(7);
            dayChips.addView(c, p);
        }
    }

    private void loadProfit() {
        profitBox.removeAllViews();
        profitBox.addView(k.skeletonCard());
        final int days = DAYS[dayIdx];
        h.bg(() -> {
            JSONObject o = null;
            try { o = Api.get(h, "/api/reports/profit?days=" + days); } catch (Exception ignore) { }
            final JSONObject oo = o;
            h.ui(() -> {
                profitBox.removeAllViews();
                if (oo == null) {
                    profitBox.addView(k.txt("毛利数据加载失败", Kit.T_CAP, th.DANGER));
                    return;
                }
                LinearLayout card = k.card();
                card.addView(Mob.triple(k, th, new String[][]{
                    {"销售额", k.shortMoney(Mob.num(oo, "revenue")), Mob.intg(oo, "orders") + " 单"},
                    {"毛利", k.shortMoney(Mob.num(oo, "gross")), "成本 " + k.shortMoney(Mob.num(oo, "cost"))},
                    {"毛利率", trim1(Mob.num(oo, "margin")) + "%", "期间 " + days + " 天"}
                }), k.full(10));
                card.addView(Mob.triple(k, th, new String[][]{
                    {"进货额", k.shortMoney(Mob.num(oo, "purchased")), ""},
                    {"退货额", k.shortMoney(Mob.num(Mob.obj(oo, "returns"), "revenue")), ""},
                    {"期末库存", k.shortMoney(Mob.num(oo, "inventory_value")), "成本口径"}
                }));
                profitBox.addView(card, k.full(12));

                JSONArray byDay = Mob.arr(oo, "byDay");
                if (byDay.length() > 0) {
                    LinearLayout c2 = k.card();
                    c2.addView(k.strong("毛利走势", Kit.T_CAP, th.SUB), k.full(10));
                    double[] v = new double[byDay.length()];
                    String[] lb = new String[byDay.length()];
                    for (int i = 0; i < byDay.length(); i++) {
                        JSONObject d = byDay.optJSONObject(i);
                        v[i] = Mob.num(d, "gross");
                        String ds = Mob.str(d, "day");
                        lb[i] = ds.length() >= 10 ? ds.substring(5) : ds;
                    }
                    Charts.Trend t = new Charts.Trend(h, k, th);
                    t.setData(v, lb);
                    c2.addView(t, new LinearLayout.LayoutParams(-1, k.dp(130)));
                    t.animateIn();
                    profitBox.addView(c2);
                }
            });
        });
    }

    private static String trim1(double d) {
        return String.valueOf(Math.round(d * 10) / 10.0);
    }

    // ==================== 5. 网点报表 ====================

    private void renderWarehouses(LinearLayout body, JSONObject w) {
        body.addView(k.sectionHeader("网点经营对比", w == null ? null : ("共 " + Mob.arr(w, "rows").length() + " 个网点"), null));
        LinearLayout card = k.card();
        if (w == null) {
            card.addView(k.txt("网点报表加载失败", Kit.T_CAP, th.DIM));
        } else {
            JSONObject tot = Mob.obj(w, "total");
            card.addView(Mob.triple(k, th, new String[][]{
                {"网点库存", k.shortMoney(Mob.num(tot, "stock_value")), Mob.intg(tot, "stock_qty") + " 件"},
                {"网点销售", k.shortMoney(Mob.num(tot, "sale_total")), Mob.intg(tot, "sale_cnt") + " 单"},
                {"网点毛利", k.shortMoney(Mob.num(tot, "gross")), "采购 " + k.shortMoney(Mob.num(tot, "purch_total"))}
            }), k.full(12));
            JSONArray rows = Mob.arr(w, "rows");
            for (int i = 0; i < rows.length(); i++) {
                JSONObject r = rows.optJSONObject(i);
                if (r == null) continue;
                card.addView(k.divider());
                String kind = Mob.str(r, "kind");
                String kindText = "hub".equals(kind) ? "中心库" : ("station".equals(kind) ? "服务站" : "网点");
                card.addView(k.listRow(Ico.WAREHOUSE, th.ACC,
                    Mob.str(r, "name") + "　" + kindText,
                    "库存 " + k.shortMoney(Mob.num(r, "stock_value")) + " · " + Mob.intg(r, "stock_kinds") + " 个品类"
                        + " · 服务 " + Mob.intg(r, "svc_cnt") + " 单",
                    k.shortMoney(Mob.num(r, "sale_total")), null));
            }
            if (rows.length() == 0) card.addView(k.txt("暂无网点数据", Kit.T_CAP, th.DIM));
        }
        body.addView(card, k.full(14));
    }

    // ==================== 6. 库存健康 ====================

    private void renderHealth(LinearLayout body, JSONObject c) {
        JSONObject inv = Mob.obj(c, "inventory");
        body.addView(k.sectionHeader("库存健康与呆滞", "口径 " + Mob.intg(inv, "window_days") + " 天", null));
        LinearLayout card = k.card();
        JSONObject turn = Mob.obj(inv, "turnover");
        JSONObject slow = Mob.obj(inv, "slow");
        card.addView(Mob.triple(k, th, new String[][]{
            {"库存总量", String.valueOf(Mob.intg(inv, "total_qty")), Mob.intg(inv, "sku_count") + " 个 SKU"},
            {"库存货值", k.shortMoney(Mob.num(inv, "total_value")), "按成本"},
            {"周转天数", Mob.intg(turn, "days") + " 天", "日均出货 " + k.shortMoney(Mob.num(turn, "avg_daily_cogs"))}
        }), k.full(12));

        JSONArray aging = Mob.arr(inv, "aging");
        card.addView(k.strong("库龄结构", Kit.T_CAP, th.SUB), k.full(10));
        double maxV = 0;
        for (int i = 0; i < aging.length(); i++) maxV = Math.max(maxV, Mob.num(aging.optJSONObject(i), "value"));
        int[] colors = {th.OK, th.AMBER, th.DANGER, th.DANGER};
        for (int i = 0; i < aging.length(); i++) {
            JSONObject a = aging.optJSONObject(i);
            double val = Mob.num(a, "value");
            View r = Charts.hBar(k, th, Mob.str(a, "label"),
                k.shortMoney(val) + " · " + Mob.intg(a, "count") + " 项",
                maxV > 0 ? (float) (val / maxV) : 0f, colors[Math.min(i, colors.length - 1)]);
            LinearLayout.LayoutParams rp = new LinearLayout.LayoutParams(-1, -2);
            if (i > 0) rp.topMargin = k.dp(9);
            card.addView(r, rp);
        }
        card.addView(k.txt("呆滞（超 " + Mob.intg(inv, "slow_days") + " 天未动）："
            + Mob.intg(slow, "count") + " 项 · " + k.shortMoney(Mob.num(slow, "value"))
            + "（占比 " + trim1(Mob.num(slow, "ratio_value")) + "%）", Kit.T_MICRO, th.DIM), k.fullTop(12));

        JSONArray tops = Mob.arr(inv, "top_slow");
        if (tops.length() > 0) {
            card.addView(k.divider(), k.fullTop(10));
            card.addView(k.strong("呆滞 TOP", Kit.T_CAP, th.SUB), k.full(8));
            for (int i = 0; i < Math.min(5, tops.length()); i++) {
                JSONObject p = tops.optJSONObject(i);
                card.addView(k.listRow(Ico.CLOCK, th.AMBER,
                    Mob.str(p, "name"),
                    "库存 " + Mob.intg(p, "qty") + " " + Mob.dash(Mob.str(p, "unit"))
                        + " · " + Mob.intg(inv, "window_days") + " 天出货 " + Mob.intg(p, "out_qty_window"),
                    k.shortMoney(Mob.num(p, "value")), null));
            }
        }
        body.addView(card, k.full(14));
    }
}
