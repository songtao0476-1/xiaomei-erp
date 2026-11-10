package com.xiaomei.erp;

import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * 业绩提成 · 按业务员汇总 / 单据明细（v3.108）
 *
 * 后端 v3.71（员工业绩提成）早已完工，Web 端有独立「业绩提成」屏（PAGES.commission，
 * feature:'employees'），手机端此前完全无法查看。本屏补齐店长 / 老板最关心的这条链路：
 *
 *   GET /api/commission/stats?from=&to=&emp_id=   按业务员聚合
 *        → { rows:[{ salesperson_emp_id, emp_name, order_count, sales_amount, commission_amount }],
 *            total_sales }
 *   GET /api/commission/detail?emp_id=&from=&to=&limit=  单据明细
 *        → { rows:[{ id, code, total, coupon_discount, points_discount,
 *                    commission_rate, commission_amount, created_at, pay_method, member_name }] }
 *
 * 口径（与 store.js commissionStats 严格一致）：
 *   sales_amount      = SUM(total − coupon_discount − points_discount)，即销售额已扣券与积分抵扣
 *   commission_amount = SUM(commission_amount)，销售确认（status='confirmed'）时计提
 *   平均提成率        = commission_amount / sales_amount × 100（Web 同算法）
 *   commission_rate   = 单行提成率，单位是百分数（3.5 表示 3.5%），不是小数
 *
 * 两处刻意的口径收敛：
 *   1) detail 接口不返回业务员字段（SQL 未 select salesperson_emp_id / name，Web 那里
 *      x.salesperson_name 恒为空、只能显示「—」）。本屏只允许「点某个业务员看他的明细」，
 *      明细天然归属该业务员，既避开后端字段缺失，也不会把单据错记到别人头上。
 *   2) 业务员下拉不走 /api/hr/employees（需 employees 权限，低角色会 403），而是从
 *      「未筛选时的 stats 行」派生 —— 既零额外权限依赖，也只列出真有业绩的人。
 *
 * 只读屏：提成比例在开单时录入、销售确认时自动计提（Web 同样只读），手机端不提供改价入口，
 * 避免出现「手机改了提成、账实对不上」的两套真相。
 */
public class ScreenCommission {

    private final MainActivity h;
    private final Kit k;
    private final XTheme th;

    private FrameLayout hostBox;
    private LinearLayout rootCol;
    private LinearLayout summaryBox;
    private LinearLayout listBox;
    private TextView empBtn;
    private boolean loading = false;

    /** 区间：0 本月 / 1 上月 / 2 近 7 天 / 3 近 30 天 */
    private int rangeIdx = 0;
    private String from = "";
    private String to = "";

    /** 业务员筛选：0 = 全部 */
    private int empId = 0;
    private String empName = "";

    private final List<JSONObject> rows = new ArrayList<>();
    /** 业务员候选：来自「未筛选」查询的 stats 行，避免额外权限依赖 */
    private final List<JSONObject> empOptions = new ArrayList<>();

    public static View build(MainActivity h, Object arg) {
        return new ScreenCommission(h).assemble();
    }

    private ScreenCommission(MainActivity h) {
        this.h = h;
        this.k = h.k;
        this.th = h.th;
        applyRange(0);
    }

    private View assemble() {
        hostBox = new FrameLayout(h);
        rootCol = k.page();
        rootCol.addView(buildTopBar());
        summaryBox = k.col();
        rootCol.addView(summaryBox);
        listBox = k.col();
        rootCol.addView(listBox);
        hostBox.addView(k.scroll(rootCol), new ViewGroup.LayoutParams(-1, -1));
        h.setRefresh(this::load);
        load();
        return hostBox;
    }

    // ============ 顶部：区间 + 业务员筛选（构建一次，不重建） ============

    private View buildTopBar() {
        LinearLayout box = k.col();
        LinearLayout top = k.row();
        top.setGravity(Gravity.CENTER_VERTICAL);
        top.setPadding(0, k.dp(2), 0, k.dp(6));
        top.addView(k.txt("按业务员聚合已确认销售单", Kit.T_CAP, th.DIM),
            new LinearLayout.LayoutParams(0, -2, 1f));
        top.addView(k.textBtn("刷新", th.ACC, this::load));
        box.addView(top);

        box.addView(chipGroup(new String[]{"本月", "上月", "近 7 天", "近 30 天"}, rangeIdx, idx -> {
            applyRange(idx);
            load();
        }), k.full(8));

        LinearLayout empRow = k.row();
        empBtn = k.chip(empLabel(), empId > 0, this::openEmpPicker);
        empRow.addView(empBtn, new LinearLayout.LayoutParams(-2, -2));
        box.addView(empRow, k.full(6));
        return box;
    }

    private String empLabel() {
        return empId > 0 ? ("业务员：" + empName + " ▾") : "业务员：全部 ▾";
    }

    private void updateEmpBtn() {
        if (empBtn == null) return;
        empBtn.setText(empLabel());
        empBtn.setBackground(empId > 0 ? k.solid(th.ACC, Kit.R_PILL)
            : k.roundStroke(Kit.R_PILL, th.PANEL2, th.hairline(), 1f));
        empBtn.setTextColor(empId > 0 ? k.onAccent() : th.SUB);
    }

    private LinearLayout chipGroup(String[] labels, int current, final java.util.function.IntConsumer onPick) {
        final LinearLayout row = k.row();
        final List<TextView> chips = new ArrayList<>();
        for (int i = 0; i < labels.length; i++) {
            final int idx = i;
            final boolean on = (i == current);
            final TextView chip = k.chip(labels[i], on, () -> {
                for (int j = 0; j < chips.size(); j++) {
                    boolean on2 = (j == idx);
                    TextView t = chips.get(j);
                    t.setBackground(on2 ? k.solid(th.ACC, Kit.R_PILL)
                        : k.roundStroke(Kit.R_PILL, th.PANEL2, th.hairline(), 1f));
                    t.setTextColor(on2 ? k.onAccent() : th.SUB);
                }
                onPick.accept(idx);
            });
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-2, -2);
            lp.rightMargin = k.dp(8);
            row.addView(chip, lp);
            chips.add(chip);
        }
        return row;
    }

    // ============ 区间计算 ============

    private void applyRange(int idx) {
        rangeIdx = idx;
        java.util.Calendar c = java.util.Calendar.getInstance();
        java.text.SimpleDateFormat f = new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.CHINA);
        String today = f.format(new java.util.Date());
        if (idx == 1) {                       // 上月：上月 1 号 ~ 上月最后一天
            c.set(java.util.Calendar.DAY_OF_MONTH, 1);
            c.add(java.util.Calendar.DAY_OF_MONTH, -1);
            to = f.format(c.getTime());
            c.set(java.util.Calendar.DAY_OF_MONTH, 1);
            from = f.format(c.getTime());
        } else if (idx == 2) {                 // 近 7 天（含今天）
            c.add(java.util.Calendar.DAY_OF_MONTH, -6);
            from = f.format(c.getTime());
            to = today;
        } else if (idx == 3) {                 // 近 30 天（含今天）
            c.add(java.util.Calendar.DAY_OF_MONTH, -29);
            from = f.format(c.getTime());
            to = today;
        } else {                               // 本月 1 号 ~ 今天
            c.set(java.util.Calendar.DAY_OF_MONTH, 1);
            from = f.format(c.getTime());
            to = today;
        }
    }

    private String rangeQuery() {
        StringBuilder sb = new StringBuilder();
        if (!from.isEmpty()) sb.append("&from=").append(from);
        if (!to.isEmpty()) sb.append("&to=").append(to);
        return sb.toString();
    }

    // ============ 数据加载 ============

    private void load() {
        if (loading) return;
        loading = true;
        h.bg(() -> {
            JSONObject data = null;
            Exception err = null;
            try {
                String path = "/api/commission/stats?_=1" + rangeQuery();
                if (empId > 0) path += "&emp_id=" + empId;
                data = Api.get(h, path);
            } catch (Exception e) { err = e; }
            final JSONObject d = data;
            final Exception e2 = err;
            h.ui(() -> {
                loading = false;
                renderSummary(d, e2);
                renderList(d, e2);
                h.doneRefresh();
            });
        });
    }

    private void renderSummary(JSONObject data, Exception err) {
        summaryBox.removeAllViews();
        if (err != null || data == null) return;   // 错误由列表区统一展示，避免双份红字

        double totalSales = data.optDouble("total_sales", 0);
        JSONArray arr = data.optJSONArray("rows");
        double totalComm = 0;
        int emps = 0;
        for (int i = 0; arr != null && i < arr.length(); i++) {
            JSONObject r = arr.optJSONObject(i);
            if (r == null) continue;
            totalComm += r.optDouble("commission_amount", 0);
            emps++;
        }

        LinearLayout card = k.card();
        LinearLayout r = k.row();
        r.addView(bigStat("合计销售额", k.money(totalSales), th.TXT),
            new LinearLayout.LayoutParams(0, -2, 1f));
        r.addView(bigStat("提成合计", k.money(totalComm), th.OK),
            new LinearLayout.LayoutParams(0, -2, 1f));
        card.addView(r);

        StringBuilder foot = new StringBuilder();
        foot.append(emps).append(" 位业务员 · 平均提成率 ").append(pct(rate(totalComm, totalSales)));
        card.addView(k.txt(foot.toString(), Kit.T_MICRO, th.DIM), k.fullTop(10));
        card.addView(k.txt("区间 " + from + " ~ " + to, Kit.T_MICRO, th.DIM), k.fullTop(2));
        summaryBox.addView(card, k.full(10));
        summaryBox.addView(k.txt("提成在开单时按提成比例录入，销售确认后自动计提；"
            + "销售额已扣除券与积分抵扣。", Kit.T_MICRO, th.DIM), k.full(10));
    }

    private LinearLayout bigStat(String label, String value, int color) {
        LinearLayout c = k.col();
        c.addView(k.txt(label, Kit.T_MICRO, th.DIM));
        TextView v = k.num(value, Kit.T_H3, color, true);
        v.setPadding(0, k.dp(5), 0, 0);
        v.setSingleLine(true);
        v.setEllipsize(android.text.TextUtils.TruncateAt.END);
        c.addView(v);
        return c;
    }

    private void renderList(JSONObject data, Exception err) {
        rows.clear();
        listBox.removeAllViews();

        if (data == null) {
            listBox.addView(k.emptyState(Ico.ALERT, "提成数据加载失败",
                err instanceof Api.ApiException ? err.getMessage() : "请检查网络后下拉重试",
                "重新加载", this::load), k.full(10));
            return;
        }

        JSONArray arr = data.optJSONArray("rows");
        for (int i = 0; arr != null && i < arr.length(); i++) {
            JSONObject r = arr.optJSONObject(i);
            if (r != null) rows.add(r);
        }
        // 只在未按业务员筛选时刷新候选，避免筛完后候选塌缩成一个
        if (empId == 0) {
            empOptions.clear();
            empOptions.addAll(rows);
        }

        if (rows.isEmpty()) {
            listBox.addView(k.emptyState(Ico.CHART, "所选区间暂无已确认销售单",
                empId > 0
                    ? "该业务员在 " + from + " ~ " + to + " 没有已确认销售单。"
                    : "开单时选择业务员并填写提成比例，销售确认后即自动计提。",
                empId > 0 ? "看全部业务员" : null,
                empId > 0 ? () -> { empId = 0; empName = ""; updateEmpBtn(); load(); } : null), k.full(10));
            return;
        }

        listBox.addView(k.sectionHeader("按业务员汇总", rows.size() + " 人"), k.full(8));
        for (int i = 0; i < rows.size(); i++) {
            listBox.addView(empCard(rows.get(i)), k.full(10));
        }
    }

    // ============ 业务员卡片 ============

    private View empCard(final JSONObject r) {
        final double sales = r.optDouble("sales_amount", 0);
        final double comm = r.optDouble("commission_amount", 0);
        final int orders = r.optInt("order_count", 0);
        final String name = r.optString("emp_name", "未知业务员");

        LinearLayout card = k.card();
        LinearLayout row = k.row();
        row.setGravity(Gravity.CENTER_VERTICAL);

        IconView ic = new IconView(h, Ico.USERS, th.GREEN, k.dp(17), 1f);
        LinearLayout.LayoutParams ip = new LinearLayout.LayoutParams(k.dp(17), k.dp(17));
        ip.rightMargin = k.dp(10);
        row.addView(ic, ip);

        LinearLayout mid = k.col();
        TextView nm = k.strong(name, Kit.T_BODY, th.TXT);
        nm.setSingleLine(true);
        nm.setEllipsize(android.text.TextUtils.TruncateAt.END);
        mid.addView(nm);
        mid.addView(k.txt(orders + " 单 · 平均提成率 " + pct(rate(comm, sales)), Kit.T_CAP, th.DIM),
            k.fullTop(3));
        row.addView(mid, new LinearLayout.LayoutParams(0, -2, 1f));

        LinearLayout right = k.col();
        right.setGravity(Gravity.END);
        right.addView(k.num(k.money(comm), Kit.T_SM, th.OK, true));
        right.addView(k.txt("销额 " + k.money(sales), Kit.T_MICRO, th.DIM), k.fullTop(2));
        row.addView(right);

        card.addView(row);
        k.tap(card, Kit.R_CARD, () -> openDetail(r));
        return card;
    }

    // ============ 明细浮层 ============

    private void openDetail(final JSONObject statRow) {
        final int eid = statRow.optInt("salesperson_emp_id", 0);
        final String name = statRow.optString("emp_name", "未命名");
        final String sheetTitle = "提成明细 · " + name;

        LinearLayout wrap = k.col();
        wrap.addView(k.loadingRow("加载单据明细…"));
        h.showSheet(sheetTitle, null, wrap);

        h.bg(() -> {
            JSONArray det = null;
            Exception err = null;
            try {
                String path = "/api/commission/detail?_=1" + rangeQuery()
                    + "&emp_id=" + eid + "&limit=200";
                JSONObject o = Api.get(h, path);
                det = o.optJSONArray("rows");
            } catch (Exception e) { err = e; }
            final JSONArray dt = det;
            final Exception e2 = err;
            h.ui(() -> {
                if (h.overlay().getVisibility() != View.VISIBLE) return;
                h.showSheet(sheetTitle, null, buildDetail(statRow, dt, e2));
            });
        });
    }

    private View buildDetail(JSONObject statRow, JSONArray det, Exception err) {
        LinearLayout c = k.col();
        final double sales = statRow.optDouble("sales_amount", 0);
        final double comm = statRow.optDouble("commission_amount", 0);
        final int orders = statRow.optInt("order_count", 0);
        final String name = statRow.optString("emp_name", "未命名");

        LinearLayout info = k.card();
        info.addView(k.kvRow("业务员", name));
        info.addView(k.kvRow("区间", from + " ~ " + to));
        info.addView(k.kvRow("订单数", orders + " 单"));
        info.addView(k.kvRow("销售额", k.money(sales)));
        info.addView(k.kvRow("提成额", k.money(comm)));
        info.addView(k.kvRow("平均提成率", pct(rate(comm, sales))));
        c.addView(info, k.full(10));

        c.addView(k.sectionHeader("单据明细", det == null ? null : (det.length() + " 单")), k.full(8));
        if (err != null) {
            String msg = err instanceof Api.ApiException ? err.getMessage() : null;
            c.addView(k.txt("明细加载失败：" + (msg == null || msg.isEmpty() ? "请重试" : msg),
                Kit.T_CAP, th.DANGER));
            return c;
        }
        if (det == null || det.length() == 0) {
            c.addView(k.txt("该区间没有已确认单据", Kit.T_CAP, th.DIM));
            return c;
        }
        for (int i = 0; i < det.length(); i++) {
            JSONObject d = det.optJSONObject(i);
            if (d == null) continue;
            c.addView(orderCard(d), k.full(8));
        }
        c.addView(k.txt("提成率以开单时录入的比例为准，单行提成额 = 销售额 × 提成率。",
            Kit.T_MICRO, th.DIM), k.fullTop(4));
        return c;
    }

    private View orderCard(JSONObject d) {
        final double total = d.optDouble("total", 0);
        final double coupon = d.optDouble("coupon_discount", 0);
        final double points = d.optDouble("points_discount", 0);
        final double rate = d.optDouble("commission_rate", 0);
        final double comm = d.optDouble("commission_amount", 0);
        final long at = d.optLong("created_at", 0);

        LinearLayout card = k.card();
        LinearLayout row = k.row();
        row.setGravity(Gravity.CENTER_VERTICAL);

        LinearLayout mid = k.col();
        String code = d.optString("code", "");
        if (code.isEmpty()) code = "#" + d.optLong("id", 0);
        TextView cd = k.strong(code, Kit.T_SM, th.TXT);
        cd.setSingleLine(true);
        cd.setEllipsize(android.text.TextUtils.TruncateAt.END);
        mid.addView(cd);

        StringBuilder meta = new StringBuilder();
        if (at > 0) meta.append(k.ago(at));
        String pay = d.optString("pay_method", "");
        if (!pay.isEmpty()) meta.append(meta.length() > 0 ? " · " : "").append(pay);
        String mem = d.optString("member_name", "");
        if (!mem.isEmpty()) meta.append(meta.length() > 0 ? " · " : "").append(mem);
        if (meta.length() > 0) mid.addView(k.txt(meta.toString(), Kit.T_MICRO, th.DIM), k.fullTop(2));

        StringBuilder amt = new StringBuilder("应收 " + k.money(total));
        if (coupon > 0) amt.append(" · 券减 " + k.money(coupon));
        if (points > 0) amt.append(" · 积分抵 " + k.money(points));
        amt.append(" · 提成率 ").append(trim(rate)).append("%");
        mid.addView(k.txt(amt.toString(), Kit.T_MICRO, th.SUB), k.fullTop(2));
        row.addView(mid, new LinearLayout.LayoutParams(0, -2, 1f));

        row.addView(k.num(k.money(comm), Kit.T_SM, th.OK, true));
        card.addView(row);
        return card;
    }

    // ============ 业务员选择 ============

    private void openEmpPicker() {
        LinearLayout c = k.col();
        c.addView(k.txt("按业务员筛选后，汇总与明细都只统计该业务员；"
            + "候选来自当前区间有业绩的人。", Kit.T_CAP, th.DIM), k.full(10));

        LinearLayout card = k.card();
        card.setPadding(k.dp(8), k.dp(6), k.dp(8), k.dp(6));
        card.addView(k.listRow(Ico.USERS, th.ACC, "全部业务员", "不筛选，汇总所有业务员",
            empId == 0 ? "当前" : "", () -> {
                empId = 0;
                empName = "";
                updateEmpBtn();
                h.hideSheet();
                load();
            }));
        for (int i = 0; i < empOptions.size(); i++) {
            final JSONObject r = empOptions.get(i);
            final int id = r.optInt("salesperson_emp_id", 0);
            final String nm = r.optString("emp_name", "未命名");
            final int orders = r.optInt("order_count", 0);
            if (id <= 0) continue;
            card.addView(k.divider());
            card.addView(k.listRow(Ico.USERS, th.GREEN, nm, orders + " 单 · 提成 "
                    + k.money(r.optDouble("commission_amount", 0)),
                id == empId ? "当前" : "", () -> {
                    empId = id;
                    empName = nm;
                    updateEmpBtn();
                    h.hideSheet();
                    load();
                }));
        }
        c.addView(card);
        h.showSheet("按业务员筛选", null, c);
    }

    // ============ 口径工具 ============

    /** 平均提成率（百分数）：与 Web renderCommission 同算法 */
    private static double rate(double commission, double sales) {
        return sales > 0 ? commission / sales * 100 : 0;
    }

    private static String pct(double v) {
        return trim(v) + "%";
    }

    /** 去掉多余的 .00 / 尾零，避免「3.50%」这类噪音；保留最多两位小数 */
    private static String trim(double v) {
        String s = String.format(java.util.Locale.CHINA, "%.2f", v);
        if (s.endsWith(".00")) s = s.substring(0, s.length() - 3);
        else if (s.endsWith("0")) s = s.substring(0, s.length() - 1);
        return s;
    }
}
