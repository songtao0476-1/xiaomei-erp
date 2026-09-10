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
 * 客户屏（v3.27 · 手机端补齐六大业务屏之一）
 *
 * 对齐网页端「客户关系」模块，三段式：
 *   客户 360（概览 KPI + 客户列表 + 余额/跟进记录/商机/近期销售 + 现场记跟进）
 *   线索池（/api/crm/leads，含一键转客户）
 *   商机漏斗（/api/crm/opportunities）
 * 等级 / 跟进方式 / 商机阶段文案与网页端 CRM_LEVEL、CRM_KIND、CRM_STAGE_DEF 完全一致。
 */
public class ScreenCrm {

    private final MainActivity h;
    private final Kit k;
    private final XTheme th;

    private static final String[] TAB = {"客户 360", "线索池", "商机漏斗"};

    private int tab = 0;
    private LinearLayout tabBox, kpiBox, listBox;
    private EditText searchEt;
    private String kw = "";
    private final List<JSONObject> rows = new ArrayList<>();
    private boolean loading = false;

    public static View build(MainActivity h, Object arg) {
        ScreenCrm s = new ScreenCrm(h);
        if (arg instanceof String) {
            if ("leads".equals(arg)) s.tab = 1;
            if ("opps".equals(arg)) s.tab = 2;
        }
        return s.assemble();
    }

    private ScreenCrm(MainActivity h) {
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

        LinearLayout bar = k.row();
        bar.setGravity(Gravity.CENTER_VERTICAL);
        searchEt = k.field("搜索客户名称 / 电话");
        searchEt.setSingleLine(true);
        searchEt.setOnEditorActionListener((v, a, e) -> { kw = searchEt.getText().toString().trim(); load(); return true; });
        bar.addView(searchEt, new LinearLayout.LayoutParams(0, -2, 1f));
        View go = k.iconBtn("搜索", Ico.SEARCH, () -> { kw = searchEt.getText().toString().trim(); load(); });
        LinearLayout.LayoutParams gp = new LinearLayout.LayoutParams(-2, -2);
        gp.leftMargin = k.dp(8);
        bar.addView(go, gp);
        page.addView(bar, k.full(10));

        listBox = k.col();
        page.addView(listBox);

        renderTabs();
        renderKpi();
        load();

        h.setRefresh(() -> { renderKpi(); load(); });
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
                load();
            });
            LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, -2, 1f);
            if (i > 0) p.leftMargin = k.dp(7);
            tabBox.addView(c, p);
        }
        if (searchEt != null) searchEt.setVisibility(tab == 0 ? View.VISIBLE : View.GONE);
    }

    private void renderKpi() {
        h.bg(() -> {
            JSONObject o = null;
            try { o = Api.get(h, "/api/crm/overview"); } catch (Exception ignore) { }
            final JSONObject oo = o;
            h.ui(() -> {
                kpiBox.removeAllViews();
                if (oo == null) return;
                JSONObject cus = Mob.obj(oo, "customers");
                JSONObject fu = Mob.obj(oo, "followup");
                JSONObject ld = Mob.obj(oo, "leads");
                LinearLayout card = k.card();
                card.addView(Mob.triple(k, th, new String[][]{
                    {"客户总数", String.valueOf(Mob.intg(cus, "total")), "分级维护"},
                    {"挂账客户", String.valueOf(Mob.intg(cus, "receivable")), "有应收余额"},
                    {"逾期客户", String.valueOf(Mob.intg(cus, "overdue")), "超 30 天未动"}
                }), k.full(10));
                card.addView(Mob.triple(k, th, new String[][]{
                    {"待跟进", String.valueOf(Mob.intg(fu, "due")), "已到计划时间"},
                    {"本周跟进", String.valueOf(Mob.intg(fu, "week")), "7 天内到期"},
                    {"活跃线索", String.valueOf(Mob.intg(ld, "active")), "新 / 跟进中"}
                }));
                kpiBox.addView(card);
            });
        });
    }

    private void load() {
        if (loading) return;
        loading = true;
        listBox.removeAllViews();
        listBox.addView(k.skeletonList(2));
        final String url;
        if (tab == 1) url = "/api/crm/leads";
        else if (tab == 2) url = "/api/crm/opportunities";
        else url = "/api/crm/customers?kw=" + android.net.Uri.encode(kw);
        h.bg(() -> {
            JSONObject o = null; String err = null;
            try { o = Api.get(h, url); } catch (Exception e) { err = e.getMessage(); }
            final JSONObject oo = o; final String ee = err;
            h.ui(() -> {
                loading = false;
                h.doneRefresh();
                listBox.removeAllViews();
                if (ee != null) {
                    listBox.addView(k.txt(ee, Kit.T_SM, th.DANGER));
                    listBox.addView(k.ghostBtn("重试", () -> load()), k.fullTop(10));
                    return;
                }
                rows.clear();
                JSONArray a = oo == null ? null : oo.optJSONArray("rows");
                for (int i = 0; a != null && i < a.length(); i++) {
                    JSONObject r = a.optJSONObject(i);
                    if (r != null) rows.add(r);
                }
                if (rows.isEmpty()) {
                    String[] t = {"暂无客户", "线索池为空", "暂无商机"};
                    String[] d = {"新建客户请到网页端「客户关系」或销售开单时录入。",
                        "网页端可录入展会 / 电话等来源线索。", "在客户 360 里可新建商机并推进阶段。"};
                    listBox.addView(k.emptyState(tab == 0 ? Ico.USERS : Ico.TREND_UP, t[tab], d[tab], null, null));
                }
                for (JSONObject r : rows) {
                    if (tab == 1) listBox.addView(rowLead(r), k.full(9));
                    else if (tab == 2) listBox.addView(rowOpp(r), k.full(9));
                    else listBox.addView(rowCustomer(r), k.full(9));
                }
            });
        });
    }

    private LinearLayout rowCustomer(final JSONObject r) {
        String lv = Mob.str(r, "level");
        double due = Mob.num(r, "due_est");
        long next = r.optLong("next_follow_at");
        LinearLayout row = k.listRow(Ico.USERS, Mob.levelColor(th, lv),
            Mob.str(r, "name"),
            Mob.crmLevel(lv) + " · 累计 " + k.shortMoney(Mob.num(r, "total_sales")) + " · " + Mob.intg(r, "sales_count") + " 单"
                + (next > 0 ? " · 跟进 " + k.ago(next).replace("前", "后") : ""),
            due > 0 ? k.money(due) : Mob.dash(Mob.str(r, "phone")), null);
        k.tap(row, Kit.R_CTRL, () -> detail(r.optLong("id"), Mob.str(r, "name")));
        return row;
    }

    private LinearLayout rowLead(final JSONObject r) {
        String st = Mob.str(r, "status");
        int color = "converted".equals(st) ? th.OK : ("contacting".equals(st) ? th.WARN : ("discarded".equals(st) ? th.DIM : th.BLUE));
        LinearLayout row = k.listRow(Ico.SPARKLES, color,
            Mob.str(r, "name"),
            Mob.dash(Mob.str(r, "phone")) + " · 来源 " + Mob.dash(Mob.str(r, "source")),
            Mob.leadStatus(st), null);
        k.tap(row, Kit.R_CTRL, () -> leadSheet(r));
        return row;
    }

    private LinearLayout rowOpp(final JSONObject r) {
        String st = Mob.str(r, "stage");
        String sub = "阶段 " + Mob.crmStage(st) + " · 赢率 " + (int) Mob.num(r, "win_rate") + "%"
            + (Mob.str(r, "expect_close_at").isEmpty() ? "" : " · 预计 " + Mob.str(r, "expect_close_at"));
        LinearLayout row = k.listRow(Ico.CHART, "won".equals(st) ? th.OK : ("lost".equals(st) ? th.DIM : th.ACC),
            Mob.str(r, "name"), sub, k.money(Mob.num(r, "amount")), null);
        k.tap(row, Kit.R_CTRL, () -> h.toast("商机阶段推进请在网页端完成"));
        return row;
    }

    // ==================== 客户 360 ====================

    private void detail(final long id, String name) {
        LinearLayout c = k.col();
        c.addView(k.txt("加载中…", Kit.T_SM, th.DIM));
        h.showSheet("客户 360", name, c);
        h.bg(() -> {
            JSONObject o = null; String err = null;
            try { o = Api.get(h, "/api/crm/customers/" + id); } catch (Exception e) { err = e.getMessage(); }
            final JSONObject oo = o; final String ee = err;
            h.ui(() -> {
                LinearLayout c2 = k.col();
                if (ee != null) c2.addView(k.txt(ee, Kit.T_SM, th.DANGER));
                else if (oo != null) {
                    JSONObject bal = Mob.obj(oo, "balance");
                    LinearLayout head = k.card();
                    head.addView(Mob.line(k, th, "等级", Mob.crmLevel(Mob.str(oo, "level")), Mob.levelColor(th, Mob.str(oo, "level"))));
                    head.addView(Mob.line(k, th, "电话", Mob.dash(Mob.str(oo, "phone")), th.SUB));
                    head.addView(Mob.line(k, th, "地址", Mob.dash(Mob.str(oo, "address")), th.SUB));
                    head.addView(Mob.line(k, th, "累计成交", k.money(Mob.num(bal, "total")), th.TXT));
                    head.addView(Mob.line(k, th, "已结算", k.money(Mob.num(bal, "settled")), th.SUB));
                    head.addView(Mob.line(k, th, "应收余额", k.money(Mob.num(bal, "due")), Mob.num(bal, "due") > 0 ? th.DANGER : th.OK));
                    c2.addView(head, k.full(12));

                    c2.addView(k.primaryBtn("＋ 记录一次跟进", () -> followSheet(id, Mob.str(oo, "name"))), k.full(12));

                    JSONArray acts = Mob.arr(oo, "activities");
                    c2.addView(k.strong("跟进记录（" + acts.length() + "）", Kit.T_CAP, th.SUB), k.full(8));
                    LinearLayout aBox = k.card();
                    if (acts.length() == 0) aBox.addView(k.txt("还没有跟进记录", Kit.T_CAP, th.DIM));
                    for (int i = 0; i < acts.length(); i++) {
                        JSONObject a = acts.optJSONObject(i);
                        if (a == null) continue;
                        if (i > 0) aBox.addView(k.divider());
                        aBox.addView(k.listRow(Mob.crmKindIcon(Mob.str(a, "kind")), th.BLUE,
                            Mob.crmKind(Mob.str(a, "kind")) + " · " + k.ago(a.optLong("created_at")),
                            Mob.dash(Mob.str(a, "content")),
                            a.optLong("next_follow_at") > 0 ? "下次 " + k.ago(a.optLong("next_follow_at")).replace("前", "后") : "", null));
                    }
                    c2.addView(aBox, k.full(12));

                    JSONArray opps = Mob.arr(oo, "opportunities");
                    c2.addView(k.strong("商机（" + opps.length() + "）", Kit.T_CAP, th.SUB), k.full(8));
                    LinearLayout oBox = k.card();
                    if (opps.length() == 0) oBox.addView(k.txt("暂无商机", Kit.T_CAP, th.DIM));
                    for (int i = 0; i < opps.length(); i++) {
                        JSONObject a = opps.optJSONObject(i);
                        if (a == null) continue;
                        if (i > 0) oBox.addView(k.divider());
                        oBox.addView(k.listRow(Ico.CHART, th.ACC, Mob.str(a, "name"),
                            "阶段 " + Mob.crmStage(Mob.str(a, "stage")) + " · 赢率 " + (int) Mob.num(a, "win_rate") + "%",
                            k.money(Mob.num(a, "amount")), null));
                    }
                    c2.addView(oBox, k.full(12));

                    JSONArray sales = Mob.arr(oo, "recent_sales");
                    c2.addView(k.strong("近期销售（" + sales.length() + "）", Kit.T_CAP, th.SUB), k.full(8));
                    LinearLayout sBox = k.card();
                    if (sales.length() == 0) sBox.addView(k.txt("暂无销售记录", Kit.T_CAP, th.DIM));
                    for (int i = 0; i < sales.length(); i++) {
                        JSONObject a = sales.optJSONObject(i);
                        if (a == null) continue;
                        if (i > 0) sBox.addView(k.divider());
                        sBox.addView(k.listRow(Ico.RECEIPT, Mob.docColor(th, Mob.str(a, "status")),
                            Mob.dash(Mob.str(a, "code")),
                            k.ago(a.optLong("created_at")) + " · " + Mob.docText(Mob.str(a, "status")),
                            k.money(Mob.num(a, "total")), null));
                    }
                    c2.addView(sBox, k.full(12));
                }
                if (h.overlay().getVisibility() == View.VISIBLE) h.showSheet("客户 360", name, c2);
            });
        });
    }

    private void followSheet(final long cid, String name) {
        final LinearLayout c = k.col();
        final String[] kind = {"visit"};
        final String[] KIND_LABEL = {"拜访", "电话", "微信", "售后", "其他"};
        final String[] KIND_KEY = {"visit", "call", "wechat", "after_sale", "other"};

        c.addView(k.txt("客户：" + name, Kit.T_CAP, th.SUB), k.full(10));
        LinearLayout chips = k.row();
        final List<TextView> cs = new ArrayList<>();
        for (int i = 0; i < KIND_LABEL.length; i++) {
            final int fi = i;
            TextView ch = k.chip(KIND_LABEL[i], kind[0].equals(KIND_KEY[i]), () -> {
                kind[0] = KIND_KEY[fi];
                for (int j = 0; j < cs.size(); j++) {
                    boolean on = KIND_KEY[j].equals(kind[0]);
                    TextView t = cs.get(j);
                    t.setTextColor(on ? k.onAccent() : th.SUB);
                    t.setBackground(on ? k.solid(th.ACC, Kit.R_PILL) : k.roundStroke(Kit.R_PILL, th.PANEL2, th.hairline(), 1f));
                }
            });
            cs.add(ch);
            LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, -2, 1f);
            if (i > 0) p.leftMargin = k.dp(6);
            chips.addView(ch, p);
        }
        c.addView(chips, k.full(12));

        final EditText content = k.field("跟进内容，如：上门确认配件需求，报价已发");
        c.addView(content, k.full(10));
        final EditText days = k.field("下次跟进：几天后（留空表示不计划）");
        days.setInputType(InputType.TYPE_CLASS_NUMBER);
        c.addView(days, k.full(10));

        c.addView(k.primaryBtn("保存跟进", () -> {
            String ct = content.getText().toString().trim();
            if (ct.isEmpty()) { h.toast("请填写跟进内容"); return; }
            JSONObject b = new JSONObject();
            try {
                b.put("kind", kind[0]);
                b.put("content", ct);
                String dv = days.getText().toString().trim();
                if (!dv.isEmpty()) b.put("next_follow_at", System.currentTimeMillis() + (long) (Double.parseDouble(dv) * 86400000L));
            } catch (Exception ignore) { }
            h.hideSheet();
            h.bg(() -> {
                try {
                    Api.post(h, "/api/crm/customers/" + cid + "/activities", b);
                    h.ui(() -> { h.toast("跟进已记录"); detail(cid, name); });
                } catch (Exception e) { h.ui(() -> h.toastErr(e)); }
            });
        }), k.fullTop(14));
        h.showSheet("记录跟进", "现场拜访随手记", c);
    }

    private void leadSheet(final JSONObject r) {
        final long id = r.optLong("id");
        LinearLayout c = k.col();
        LinearLayout card = k.card();
        card.addView(Mob.line(k, th, "线索", Mob.str(r, "name"), th.TXT));
        card.addView(Mob.line(k, th, "电话", Mob.dash(Mob.str(r, "phone")), th.SUB));
        card.addView(Mob.line(k, th, "来源", Mob.dash(Mob.str(r, "source")), th.SUB));
        card.addView(Mob.line(k, th, "状态", Mob.leadStatus(Mob.str(r, "status")), th.BLUE));
        card.addView(Mob.line(k, th, "备注", Mob.dash(Mob.str(r, "note")), th.SUB));
        c.addView(card, k.full(12));
        if (!"converted".equals(Mob.str(r, "status")) && !"discarded".equals(Mob.str(r, "status"))) {
            c.addView(k.primaryBtn("转化为客户", () -> {
                h.hideSheet();
                h.bg(() -> {
                    try {
                        Api.postNoBody(h, "/api/crm/leads/" + id + "/convert");
                        h.ui(() -> { h.toast("已转化为客户"); tab = 0; renderTabs(); load(); });
                    } catch (Exception e) { h.ui(() -> h.toastErr(e)); }
                });
            }), k.fullTop(6));
            c.addView(k.txt("转化后可在「客户 360」中查看并继续跟进。", Kit.T_MICRO, th.DIM), k.fullTop(10));
        }
        h.showSheet("线索详情", Mob.str(r, "name"), c);
    }
}
