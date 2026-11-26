package com.xiaomei.erp;

import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * 财务屏（v3.27 · 手机端补齐六大业务屏之一）
 *
 * 对齐网页端「财务管理」，四段式：
 *   资金流水（/api/finance/transactions，收款 / 付款 / 费用一屏看全）
 *   经营损益（/api/finance/pnl，含按日走势）
 *   费用管理（/api/finance/expenses，含现场记费用与作废）
 *   账龄分析（/api/aging/receive | /api/aging/pay，应收 / 应付分档）
 * 并支持手机端现场「记收款 / 记付款」（/api/payments，语义与网页端一致：
 * dir=receive|pay，order_kind=sale|purchase，金额不得超过未结金额）。
 */
public class ScreenFinance {

    private final MainActivity h;
    private final Kit k;
    private final XTheme th;

    private static final String[] TAB = {"资金流水", "经营损益", "费用管理", "账龄分析"};
    private static final String[] KIND_NAME = {"全部", "收款", "付款", "费用"};
    private static final String[] KIND_KEY = {"", "in", "out", "fee"};
    private static final String[] EXP_CAT = {"房租", "员工工资", "水电燃气", "物流运费", "营销推广", "办公用品", "维修保养", "税费", "其他"};
    private static final String[] METHOD = {"现金", "微信", "支付宝", "银行转账"};

    private int tab = 0;
    private int kindIdx = 0;
    private int ageDir = 0;                 // 0 应收 1 应付
    private LinearLayout tabBox, kpiBox, bodyBox, kindBox, ageBox;
    private final List<JSONObject> rows = new ArrayList<>();

    public static View build(MainActivity h, Object arg) {
        ScreenFinance s = new ScreenFinance(h);
        if (arg instanceof String) {
            if ("pnl".equals(arg)) s.tab = 1;
            if ("expense".equals(arg)) s.tab = 2;
            if ("aging".equals(arg)) s.tab = 3;
        }
        return s.assemble();
    }

    private ScreenFinance(MainActivity h) {
        this.h = h;
        this.k = h.k;
        this.th = h.th;
    }

    private View assemble() {
        LinearLayout page = k.page();
        page.setPadding(k.dp(16), k.dp(10), k.dp(16), k.dp(96));

        kpiBox = k.col();
        page.addView(kpiBox, k.full(10));

        tabBox = k.row();
        page.addView(tabBox, k.full(10));

        LinearLayout ops = k.row();
        ops.addView(k.ghostBtn("＋ 记收款", () -> paySheet("receive")), new LinearLayout.LayoutParams(0, -2, 1f));
        LinearLayout.LayoutParams p2 = new LinearLayout.LayoutParams(0, -2, 1f);
        p2.leftMargin = k.dp(8);
        ops.addView(k.ghostBtn("＋ 记付款", () -> paySheet("pay")), p2);
        LinearLayout.LayoutParams p3 = new LinearLayout.LayoutParams(0, -2, 1f);
        p3.leftMargin = k.dp(8);
        ops.addView(k.ghostBtn("＋ 记费用", this::expenseSheet), p3);
        page.addView(ops, k.full(10));

        kindBox = k.row();
        page.addView(kindBox, k.full(8));

        ageBox = k.row();
        page.addView(ageBox, k.full(8));

        bodyBox = k.col();
        page.addView(bodyBox);

        renderTabs();
        renderKpi();
        reload();

        h.setRefresh(() -> { renderKpi(); reload(); });
        return k.scroll(page);
    }

    private void renderTabs() {
        tabBox.removeAllViews();
        for (int i = 0; i < TAB.length; i++) {
            final int fi = i;
            TextView c = k.chip(TAB[i], tab == i, () -> {
                if (tab == fi) return;
                tab = fi;
                renderTabs();
                renderSubChips();
                reload();
            });
            LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, -2, 1f);
            if (i > 0) p.leftMargin = k.dp(6);
            tabBox.addView(c, p);
        }
    }

    private void renderSubChips() {
        kindBox.removeAllViews();
        ageBox.removeAllViews();
        kindBox.setVisibility(tab == 0 ? View.VISIBLE : View.GONE);
        ageBox.setVisibility(tab == 3 ? View.VISIBLE : View.GONE);
        if (tab == 0) {
            for (int i = 0; i < KIND_NAME.length; i++) {
                final int fi = i;
                TextView c = k.chip(KIND_NAME[i], kindIdx == i, () -> {
                    if (kindIdx == fi) return;
                    kindIdx = fi;
                    renderSubChips();
                    reload();
                });
                LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, -2, 1f);
                if (i > 0) p.leftMargin = k.dp(6);
                kindBox.addView(c, p);
            }
        }
        if (tab == 3) {
            String[] n = {"应收（客户欠我）", "应付（我欠供应商）"};
            for (int i = 0; i < n.length; i++) {
                final int fi = i;
                TextView c = k.chip(n[i], ageDir == i, () -> {
                    if (ageDir == fi) return;
                    ageDir = fi;
                    renderSubChips();
                    reload();
                });
                LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, -2, 1f);
                if (i > 0) p.leftMargin = k.dp(6);
                ageBox.addView(c, p);
            }
        }
    }

    private void renderKpi() {
        h.bg(() -> {
            JSONObject o = null;
            try { o = Api.get(h, "/api/finance/overview"); } catch (Exception ignore) { }
            final JSONObject oo = o;
            h.ui(() -> {
                kpiBox.removeAllViews();
                if (oo == null) return;
                JSONObject m = Mob.obj(oo, "month");
                double recv = Mob.num(Mob.obj(oo, "receivable"), "total_due");
                double pay = Mob.num(Mob.obj(oo, "payable"), "total_due");
                LinearLayout card = k.card();
                card.addView(Mob.triple(k, th, new String[][]{
                    {"本月收入", k.shortMoney(Mob.num(m, "income")), "累计 " + k.shortMoney(Mob.num(Mob.obj(oo, "cum"), "income"))},
                    {"本月支出", k.shortMoney(Mob.num(m, "expense") + Mob.num(m, "fee")), "费用 " + k.shortMoney(Mob.num(m, "fee"))},
                    {"本月净额", k.shortMoney(Mob.num(m, "net")), "收入 - 支出"}
                }), k.full(10));
                card.addView(Mob.triple(k, th, new String[][]{
                    {"应收余额", k.shortMoney(recv), "客户欠款"},
                    {"应付余额", k.shortMoney(pay), "待付供应商"},
                    {"现金净流", k.shortMoney(Mob.num(m, "net")), "本月口径"}
                }));
                kpiBox.addView(card);
            });
        });
    }

    private void reload() {
        bodyBox.removeAllViews();
        bodyBox.addView(k.skeletonList(2));
        final String url;
        switch (tab) {
            case 1: url = "/api/finance/pnl?days=30"; break;
            case 2: url = "/api/finance/expenses"; break;
            case 3: url = ageDir == 0 ? "/api/aging/receive" : "/api/aging/pay"; break;
            default: url = "/api/finance/transactions" + (KIND_KEY[kindIdx].isEmpty() ? "" : "?kind=" + KIND_KEY[kindIdx]);
        }
        h.bg(() -> {
            JSONObject o = null; String err = null;
            try { o = Api.get(h, url); } catch (Exception e) { err = e.getMessage(); }
            final JSONObject oo = o; final String ee = err;
            h.ui(() -> {
                h.doneRefresh();
                bodyBox.removeAllViews();
                if (ee != null) {
                    bodyBox.addView(k.txt(ee, Kit.T_SM, th.DANGER));
                    bodyBox.addView(k.ghostBtn("重试", () -> reload()), k.fullTop(10));
                    return;
                }
                if (oo == null) return;
                switch (tab) {
                    case 1: renderPnl(oo); break;
                    case 2: renderExpenses(oo); break;
                    case 3: renderAging(oo); break;
                    default: renderTransactions(oo); break;
                }
            });
        });
    }

    // ==================== 资金流水 ====================

    private void renderTransactions(JSONObject o) {
        JSONArray a = Mob.arr(o, "rows");
        if (a.length() == 0) {
            bodyBox.addView(k.emptyState(Ico.WALLET, "暂无资金流水",
                "销售收款、采购付款、日常费用都会汇总到这里。", null, null));
            return;
        }
        LinearLayout card = k.card();
        for (int i = 0; i < a.length(); i++) {
            JSONObject r = a.optJSONObject(i);
            if (r == null) continue;
            if (i > 0) card.addView(k.divider());
            String kind = Mob.str(r, "kind");
            String label = "in".equals(kind) ? "收款" : ("out".equals(kind) ? "付款" : "费用");
            int color = "in".equals(kind) ? th.UP : ("out".equals(kind) ? th.DOWN : th.AMBER);
            String src = Mob.str(r, "source");
            String sub = Mob.dash(Mob.str(r, "category").isEmpty() ? src : Mob.str(r, "category"))
                + (Mob.str(r, "method").isEmpty() ? "" : " · " + Mob.str(r, "method"))
                + (Mob.str(r, "order_no").isEmpty() ? "" : " · " + Mob.str(r, "order_no"))
                + " · " + k.ago(r.optLong("created_at"))
                + (Mob.intg(r, "voided") == 1 ? " · 已作废" : "");
            LinearLayout row = k.listRow("in".equals(kind) ? Ico.ARROW_DOWN : Ico.ARROW_UP, color,
                label + "　" + k.money(Mob.num(r, "amount")), sub, null, null);
            card.addView(row);
        }
        bodyBox.addView(card, k.full(12));
        bodyBox.addView(k.txt("流水按发生时间倒序，作废单不影响净额统计。", Kit.T_MICRO, th.DIM));
    }

    // ==================== 经营损益 ====================

    private void renderPnl(JSONObject o) {
        LinearLayout card = k.card();
        card.addView(Mob.triple(k, th, new String[][]{
            {"营业收入", k.shortMoney(Mob.num(o, "revenue")), "近 " + Mob.intg(o, "days") + " 天"},
            {"营业成本", k.shortMoney(Mob.num(o, "cost")), ""},
            {"毛利", k.shortMoney(Mob.num(o, "gross")), "毛利率 " + trim1(Mob.num(o, "margin")) + "%"}
        }), k.full(10));
        card.addView(Mob.triple(k, th, new String[][]{
            {"期间费用", k.shortMoney(Mob.num(o, "fees")), ""},
            {"净利润", k.shortMoney(Mob.num(o, "net")), "净利率 " + trim1(Mob.num(o, "net_margin")) + "%"},
            {"进货额", k.shortMoney(Mob.num(o, "purchased")), "期末库存 " + k.shortMoney(Mob.num(o, "inventory_value"))}
        }));
        bodyBox.addView(card, k.full(12));

        JSONArray byDay = Mob.arr(o, "byDay");
        if (byDay.length() > 0) {
            LinearLayout c2 = k.card();
            c2.addView(k.strong("净利走势", Kit.T_CAP, th.SUB), k.full(10));
            double[] v = new double[byDay.length()];
            String[] lb = new String[byDay.length()];
            for (int i = 0; i < byDay.length(); i++) {
                JSONObject d = byDay.optJSONObject(i);
                v[i] = Mob.num(d, "net");
                String ds = Mob.str(d, "day");
                lb[i] = ds.length() >= 10 ? ds.substring(5) : ds;
            }
            Charts.Trend t = new Charts.Trend(h, k, th);
            t.setData(v, lb);
            c2.addView(t, new LinearLayout.LayoutParams(-1, k.dp(140)));
            t.animateIn();
            bodyBox.addView(c2, k.full(12));
        }
    }

    private static String trim1(double d) { return String.valueOf(Math.round(d * 10) / 10.0); }

    // ==================== 费用管理 ====================

    private void renderExpenses(JSONObject o) {
        JSONArray a = Mob.arr(o, "rows");
        LinearLayout head = k.card();
        head.addView(Mob.triple(k, th, new String[][]{
            {"费用合计", k.money(Mob.num(o, "total")), "共 " + Mob.intg(o, "count") + " 笔"},
            {"平均单笔", k.money(Mob.num(o, "total") / Math.max(1, Mob.intg(o, "count"))), ""},
            {"最近一笔", a.length() > 0 ? k.ago(Mob.arr(o, "rows").optJSONObject(0).optLong("created_at")) : "—", ""}
        }));
        bodyBox.addView(head, k.full(12));

        if (a.length() == 0) {
            bodyBox.addView(k.emptyState(Ico.RECEIPT, "暂无费用记录",
                "点击上方「＋ 记费用」记录房租、运费等日常开支。", null, null));
            return;
        }
        LinearLayout card = k.card();
        for (int i = 0; i < a.length(); i++) {
            final JSONObject r = a.optJSONObject(i);
            if (r == null) continue;
            if (i > 0) card.addView(k.divider());
            boolean voided = Mob.intg(r, "voided") == 1;
            String sub = Mob.dash(Mob.str(r, "method")) + " · " + k.ago(r.optLong("created_at"))
                + (Mob.str(r, "note").isEmpty() ? "" : " · " + Mob.str(r, "note"))
                + (voided ? " · 已作废" : "");
            LinearLayout row = k.listRow(Ico.RECEIPT, voided ? th.DIM : th.AMBER,
                Mob.dash(Mob.str(r, "category")), sub, k.money(Mob.num(r, "amount")), null);
            final long id = r.optLong("id");
            k.tap(row, Kit.R_CTRL, () -> {
                LinearLayout c = k.col();
                c.addView(Mob.line(k, th, "分类", Mob.dash(Mob.str(r, "category")), th.TXT), k.full(6));
                c.addView(Mob.line(k, th, "金额", k.money(Mob.num(r, "amount")), th.TXT));
                c.addView(Mob.line(k, th, "支付方式", Mob.dash(Mob.str(r, "method")), th.SUB));
                c.addView(Mob.line(k, th, "时间", k.ago(r.optLong("created_at")), th.SUB));
                c.addView(Mob.line(k, th, "备注", Mob.dash(Mob.str(r, "note")), th.SUB));
                if (!voided) {
                    TextView v = k.ghostBtn("作废该笔费用", () -> {
                        h.hideSheet();
                        h.bg(() -> {
                            try {
                                Api.postNoBody(h, "/api/finance/expenses/" + id + "/void");
                                h.ui(() -> { h.toast("费用已作废"); reload(); renderKpi(); });
                            } catch (Exception e) { h.ui(() -> h.toastErr(e)); }
                        });
                    });
                    v.setTextColor(th.DANGER);
                    c.addView(v, k.fullTop(14));
                }
                h.showSheet("费用详情", Mob.dash(Mob.str(r, "category")), c);
            });
            card.addView(row);
        }
        bodyBox.addView(card);
    }

    // ==================== 账龄分析 ====================

    private void renderAging(JSONObject o) {
        JSONArray a = Mob.arr(o, "rows");
        LinearLayout head = k.card();
        head.addView(Mob.triple(k, th, new String[][]{
            {ageDir == 0 ? "应收合计" : "应付合计", k.shortMoney(Mob.num(o, "total_due")), a.length() + " 户"},
            {"30 天内", k.shortMoney(sumBucket(a, "b30")), "占比最大"},
            {"90 天以上", k.shortMoney(sumBucket(a, "b90p")), "重点关注"}
        }));
        bodyBox.addView(head, k.full(12));

        if (a.length() == 0) {
            bodyBox.addView(k.emptyState(Ico.CLOCK, ageDir == 0 ? "没有应收挂账" : "没有应付挂账",
                "往来款项结清后会从这里消失。", null, null));
            return;
        }
        LinearLayout card = k.card();
        for (int i = 0; i < a.length(); i++) {
            JSONObject r = a.optJSONObject(i);
            if (r == null) continue;
            if (i > 0) card.addView(k.divider());
            double due = Mob.num(r, "due_total");
            String sub = "0-30 " + k.shortMoney(Mob.num(r, "b30"))
                + " · 30-60 " + k.shortMoney(Mob.num(r, "b60"))
                + " · 60-90 " + k.shortMoney(Mob.num(r, "b90"))
                + (Mob.num(r, "b90p") > 0 ? " · 90+ " + k.shortMoney(Mob.num(r, "b90p")) : "");
            card.addView(k.listRow(Ico.USERS, due > 0 ? th.AMBER : th.OK,
                Mob.str(r, "party_name"), sub, k.money(due), null));
        }
        bodyBox.addView(card);
    }

    private double sumBucket(JSONArray a, String key) {
        double s = 0;
        for (int i = 0; i < a.length(); i++) s += Mob.num(a.optJSONObject(i), key);
        return s;
    }

    // ==================== 记收付款 ====================

    private void paySheet(final String dir) {
        final boolean receive = "receive".equals(dir);
        final LinearLayout c = k.col();
        final JSONObject[] picked = {null};
        final String[] method = {METHOD[0]};

        c.addView(k.txt(receive ? "选择客户后，列出该客户未结清的销售单。" : "选择供应商后，列出未结清的采购单。",
            Kit.T_MICRO, th.DIM), k.full(10));

        final TextView partyBtn = k.ghostBtn(receive ? "① 选择客户" : "① 选择供应商", null);
        final LinearLayout ordersBox = k.col();
        k.tap(partyBtn, Kit.R_CTRL, () -> h.pickEntity(receive ? "选择客户" : "选择供应商",
            receive ? "/api/customers" : "/api/suppliers", "name", "phone", 0, false, null,
            (id, nm) -> {
                partyBtn.setText((receive ? "① 客户：" : "① 供应商：") + nm);
                picked[0] = new JSONObject();
                try { picked[0].put("party_id", id); picked[0].put("name", nm); } catch (Exception ignore) { }
                loadOrders(ordersBox, dir, id, picked);
            }));
        c.addView(partyBtn, k.full(10));
        c.addView(ordersBox, k.full(10));

        final EditText amount = k.field("② 金额，如 5550");
        amount.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        c.addView(amount, k.full(8));

        LinearLayout ms = k.row();
        final List<TextView> cts = new ArrayList<>();
        for (int i = 0; i < METHOD.length; i++) {
            final int fi = i;
            TextView ch = k.chip(METHOD[i], i == 0, () -> {
                method[0] = METHOD[fi];
                for (int j = 0; j < cts.size(); j++) {
                    boolean on = METHOD[j].equals(method[0]);
                    TextView t = cts.get(j);
                    t.setTextColor(on ? k.onAccent() : th.SUB);
                    t.setBackground(on ? k.solid(th.ACC, Kit.R_PILL) : k.roundStroke(Kit.R_PILL, th.PANEL2, th.hairline(), 1f));
                }
            });
            cts.add(ch);
            LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, -2, 1f);
            if (i > 0) p.leftMargin = k.dp(6);
            ms.addView(ch, p);
        }
        c.addView(ms, k.full(8));

        final EditText note = k.field("备注（可选）");
        c.addView(note, k.full(8));

        c.addView(k.primaryBtn(receive ? "确认收款" : "确认付款", () -> {
            if (picked[0] == null || picked[0].optLong("order_id") == 0) { h.toast("请先选择要核销的单据"); return; }
            double amt;
            try { amt = Double.parseDouble(amount.getText().toString().trim()); } catch (Exception e) { h.toast("金额不正确"); return; }
            if (amt <= 0) { h.toast("金额必须大于 0"); return; }
            JSONObject b = new JSONObject();
            try {
                b.put("dir", dir);
                b.put("order_kind", picked[0].optString("order_kind", "sale"));
                b.put("order_id", picked[0].optLong("order_id"));
                b.put("party_id", picked[0].optLong("party_id"));
                b.put("amount", amt);
                b.put("method", method[0]);
                b.put("note", note.getText().toString().trim());
            } catch (Exception ignore) { }
            h.hideSheet();
            h.bg(() -> {
                try {
                    Api.post(h, "/api/payments", b);
                    h.ui(() -> { h.toast(receive ? "收款已记录" : "付款已记录"); renderKpi(); reload(); });
                } catch (Exception e) { h.ui(() -> h.toastErr(e)); }
            });
        }), k.fullTop(14));
        h.showSheet(receive ? "记收款" : "记付款", "核销到具体单据", c);
    }

    /** 拉该往来单位未结清的单据，点选即锁定 order_id */
    private void loadOrders(final LinearLayout box, final String dir, final long partyId, final JSONObject[] picked) {
        box.removeAllViews();
        box.addView(k.txt("加载未结单据…", Kit.T_CAP, th.DIM));
        final String url = "receive".equals(dir)
            ? "/api/sales?status=confirmed&pageSize=50"
            : "/api/purchases?status=confirmed&pageSize=50";
        final String idKey = "receive".equals(dir) ? "customer_id" : "supplier_id";
        final String okKind = "receive".equals(dir) ? "sale" : "purchase";
        h.bg(() -> {
            JSONObject o = null;
            try { o = Api.get(h, url); } catch (Exception ignore) { }
            final JSONObject oo = o;
            h.ui(() -> {
                box.removeAllViews();
                if (oo == null) { box.addView(k.txt("单据加载失败", Kit.T_CAP, th.DANGER)); return; }
                JSONArray a = Mob.arr(oo, "rows");
                int shown = 0;
                LinearLayout list = k.card();
                for (int i = 0; i < a.length(); i++) {
                    final JSONObject r = a.optJSONObject(i);
                    if (r == null || r.optLong(idKey) != partyId) continue;
                    final double due = Math.max(0, Mob.num(r, "total") - Mob.num(r, "settle"));
                    if (due <= 0) continue;
                    if (shown > 0) list.addView(k.divider());
                    LinearLayout row = k.listRow(Ico.RECEIPT, th.ACC,
                        Mob.dash(Mob.str(r, "code")),
                        "合计 " + k.money(Mob.num(r, "total")) + " · 已结 " + k.money(Mob.num(r, "settle")),
                        "未结 " + k.money(due), null);
                    k.tap(row, Kit.R_CTRL, () -> {
                        try {
                            picked[0].put("order_id", r.optLong("id"));
                            picked[0].put("order_kind", okKind);
                            picked[0].put("due", due);
                        } catch (Exception ignore) { }
                        h.toast("已选单据 " + Mob.str(r, "code") + "，未结 " + k.money(due));
                    });
                    list.addView(row);
                    shown++;
                }
                if (shown == 0) {
                    box.addView(k.txt("该往来单位没有未结单据", Kit.T_CAP, th.DIM));
                } else {
                    box.addView(list);
                    box.addView(k.txt("点选一行即锁定要核销的单据（最多显示 50 条已确认单）", Kit.T_MICRO, th.DIM), k.fullTop(8));
                }
            });
        });
    }

    // ==================== 记费用 ====================

    private void expenseSheet() {
        final LinearLayout c = k.col();
        final String[] cat = {EXP_CAT[0]};
        final String[] method = {METHOD[0]};

        LinearLayout cs = k.col();
        final List<TextView> cts = new ArrayList<>();
        for (int i = 0; i < EXP_CAT.length; i += 3) {
            LinearLayout line = k.row();
            for (int j = i; j < Math.min(i + 3, EXP_CAT.length); j++) {
                final int fi = j;
                TextView ch = k.chip(EXP_CAT[j], j == 0, () -> {
                    cat[0] = EXP_CAT[fi];
                    for (int x = 0; x < cts.size(); x++) {
                        boolean on = EXP_CAT[x].equals(cat[0]);
                        TextView t = cts.get(x);
                        t.setTextColor(on ? k.onAccent() : th.SUB);
                        t.setBackground(on ? k.solid(th.ACC, Kit.R_PILL) : k.roundStroke(Kit.R_PILL, th.PANEL2, th.hairline(), 1f));
                    }
                });
                ch.setGravity(Gravity.CENTER);
                cts.add(ch);
                LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, -2, 1f);
                if (j > i) p.leftMargin = k.dp(6);
                p.bottomMargin = k.dp(7);
                line.addView(ch, p);
            }
            cs.addView(line);
        }
        c.addView(k.txt("费用分类（与网页端一致）", Kit.T_MICRO, th.DIM), k.full(8));
        c.addView(cs, k.full(6));

        final EditText amount = k.field("金额，如 1200");
        amount.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        c.addView(amount, k.full(8));

        LinearLayout ms = k.row();
        final List<TextView> mts = new ArrayList<>();
        for (int i = 0; i < METHOD.length; i++) {
            final int fi = i;
            TextView ch = k.chip(METHOD[i], i == 0, () -> {
                method[0] = METHOD[fi];
                for (int j = 0; j < mts.size(); j++) {
                    boolean on = METHOD[j].equals(method[0]);
                    TextView t = mts.get(j);
                    t.setTextColor(on ? k.onAccent() : th.SUB);
                    t.setBackground(on ? k.solid(th.ACC, Kit.R_PILL) : k.roundStroke(Kit.R_PILL, th.PANEL2, th.hairline(), 1f));
                }
            });
            mts.add(ch);
            LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, -2, 1f);
            if (i > 0) p.leftMargin = k.dp(6);
            ms.addView(ch, p);
        }
        c.addView(ms, k.full(8));

        final EditText note = k.field("备注（可选）");
        c.addView(note, k.full(8));

        c.addView(k.primaryBtn("保存费用", () -> {
            double amt;
            try { amt = Double.parseDouble(amount.getText().toString().trim()); } catch (Exception e) { h.toast("金额不正确"); return; }
            if (amt <= 0) { h.toast("金额必须大于 0"); return; }
            JSONObject b = new JSONObject();
            try {
                b.put("category", cat[0]);
                b.put("amount", amt);
                b.put("method", method[0]);
                b.put("note", note.getText().toString().trim());
                b.put("happened_at", System.currentTimeMillis());
            } catch (Exception ignore) { }
            h.hideSheet();
            h.bg(() -> {
                try {
                    Api.post(h, "/api/finance/expenses", b);
                    h.ui(() -> { h.toast("费用已记录"); tab = 2; renderTabs(); renderSubChips(); renderKpi(); reload(); });
                } catch (Exception e) { h.ui(() -> h.toastErr(e)); }
            });
        }), k.fullTop(14));
        h.showSheet("记费用", "计入当期损益", c);
    }
}
