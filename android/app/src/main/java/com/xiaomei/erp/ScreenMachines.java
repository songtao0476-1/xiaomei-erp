package com.xiaomei.erp;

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
 * 整机屏（v3.27 · 手机端补齐六大业务屏之一）
 *
 * 对齐网页端「整机档案 / 机型适配」：
 *   整机档案（机号检索 · 状态筛选 · 去向追踪 · 服务历史 · 现场快速建档）
 *   机型字典（型号 / 品牌 / 类别 · 适配配件数 · 在档整机数）
 */
public class ScreenMachines {

    private final MainActivity h;
    private final Kit k;
    private final XTheme th;

    private static final String[] TAB = {"整机档案", "机型字典"};
    private static final String[] ST_NAME = {"全部", "在库", "已售", "保修", "报废"};
    private static final String[] ST_KEY = {"", "instock", "sold", "warranty", "retired"};

    private int tab = 0;
    private int status = 0;
    private LinearLayout tabBox, listBox, kpiBox, stBox;
    private EditText searchEt;
    private String q = "";
    private int page = 1;
    private boolean loading = false, noMore = false;
    private final List<JSONObject> rows = new ArrayList<>();
    private int total = 0;

    public static View build(MainActivity h, Object arg) {
        ScreenMachines s = new ScreenMachines(h);
        if ("models".equals(arg)) s.tab = 1;
        return s.assemble();
    }

    private ScreenMachines(MainActivity h) {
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
        searchEt = k.field("搜索机号 / 底盘号 / 客户");
        searchEt.setSingleLine(true);
        searchEt.setOnEditorActionListener((v, a, e) -> { q = searchEt.getText().toString().trim(); reload(); return true; });
        bar.addView(searchEt, new LinearLayout.LayoutParams(0, -2, 1f));
        View go = k.iconBtn("搜索", Ico.SEARCH, () -> { q = searchEt.getText().toString().trim(); reload(); });
        LinearLayout.LayoutParams gp = new LinearLayout.LayoutParams(-2, -2);
        gp.leftMargin = k.dp(8);
        bar.addView(go, gp);
        page.addView(bar, k.full(10));

        stBox = k.row();
        page.addView(stBox, k.full(10));

        TextView add = k.primaryBtn("＋ 整机快速建档", this::newMachineSheet);
        page.addView(add, k.full(10));

        listBox = k.col();
        page.addView(listBox);

        renderTabs();
        renderStatus();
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
                renderStatus();
                reload();
            });
            LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, -2, 1f);
            if (i > 0) p.leftMargin = k.dp(7);
            tabBox.addView(c, p);
        }
        if (searchEt != null) searchEt.setVisibility(tab == 0 ? View.VISIBLE : View.GONE);
    }

    private void renderStatus() {
        stBox.removeAllViews();
        stBox.setVisibility(tab == 0 ? View.VISIBLE : View.GONE);
        if (tab != 0) return;
        for (int i = 0; i < ST_NAME.length; i++) {
            final int fi = i;
            TextView c = k.chip(ST_NAME[i], status == i, () -> {
                if (status == fi) return;
                status = fi;
                renderStatus();
                reload();
            });
            LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, -2, 1f);
            if (i > 0) p.leftMargin = k.dp(5);
            stBox.addView(c, p);
        }
    }

    private void renderKpi() {
        h.bg(() -> {
            JSONObject o = null;
            try { o = Api.get(h, "/api/machines?page=1&pageSize=200"); } catch (Exception ignore) { }
            final JSONObject oo = o;
            h.ui(() -> {
                kpiBox.removeAllViews();
                if (oo == null) return;
                int inStock = 0, sold = 0, warranty = 0, retired = 0;
                JSONArray a = oo.optJSONArray("rows");
                for (int i = 0; a != null && i < a.length(); i++) {
                    JSONObject r = a.optJSONObject(i);
                    if (r == null) continue;
                    switch (Mob.str(r, "status")) {
                        case "instock": inStock++; break;
                        case "sold": sold++; break;
                        case "warranty": warranty++; break;
                        case "retired": retired++; break;
                        default: break;
                    }
                }
                total = oo.optInt("total", a == null ? 0 : a.length());
                LinearLayout card = k.card();
                card.addView(Mob.triple(k, th, new String[][]{
                    {"在档整机", String.valueOf(total), "全部状态"},
                    {"在库", String.valueOf(inStock), "可售 / 可发"},
                    {"已售", String.valueOf(sold), "已交付客户"}
                }), k.full(10));
                card.addView(Mob.triple(k, th, new String[][]{
                    {"保修中", String.valueOf(warranty), ""},
                    {"已报废", String.valueOf(retired), ""},
                    {"本屏统计", String.valueOf(a == null ? 0 : a.length()), "前 200 条"}
                }));
                kpiBox.addView(card);
            });
        });
    }

    private void reload() {
        page = 1;
        noMore = false;
        rows.clear();
        load(false);
    }

    private void load(final boolean more) {
        if (loading) return;
        loading = true;
        if (!more) { listBox.removeAllViews(); listBox.addView(k.skeletonList(2)); }
        else renderList();
        final String url = tab == 1
            ? "/api/machine-models" + (q.isEmpty() ? "" : "?q=" + android.net.Uri.encode(q))
            : "/api/machines?page=" + page + "&pageSize=20"
                + (ST_KEY[status].isEmpty() ? "" : "&status=" + ST_KEY[status])
                + (q.isEmpty() ? "" : "&q=" + android.net.Uri.encode(q));
        h.bg(() -> {
            JSONObject o = null; String err = null;
            try { o = Api.get(h, url); } catch (Exception e) { err = e.getMessage(); }
            final JSONObject oo = o; final String ee = err;
            h.ui(() -> {
                loading = false;
                h.doneRefresh();
                if (ee != null) {
                    listBox.removeAllViews();
                    listBox.addView(k.txt(ee, Kit.T_SM, th.DANGER));
                    listBox.addView(k.ghostBtn("重试", () -> reload()), k.fullTop(10));
                    return;
                }
                if (!more) rows.clear();
                JSONArray a = oo == null ? null : oo.optJSONArray("rows");
                int got = 0;
                for (int i = 0; a != null && i < a.length(); i++) {
                    JSONObject r = a.optJSONObject(i);
                    if (r == null) continue;
                    rows.add(r);
                    got++;
                }
                noMore = tab == 1 || got < 20;
                renderList();
            });
        });
    }

    private void renderList() {
        listBox.removeAllViews();
        if (rows.isEmpty() && !loading) {
            listBox.addView(k.emptyState(tab == 0 ? Ico.TRUCK : Ico.LAYERS,
                tab == 0 ? "暂无整机档案" : "暂无机型",
                tab == 0 ? "点击上方「整机快速建档」录入机号与型号。" : "机型可在网页端「机型 / 适配」中维护。",
                null, null));
        }
        for (JSONObject r : rows) {
            listBox.addView(tab == 1 ? rowModel(r) : rowMachine(r), k.full(9));
        }
        if (tab == 0) listBox.addView(Mob.footer(k, th, loading, noMore, rows.size(), () -> { page++; load(true); }));
    }

    private LinearLayout rowMachine(final JSONObject r) {
        String st = Mob.str(r, "status");
        String sub = Mob.dash(Mob.firstNonEmpty(Mob.str(r, "model_name"), Mob.str(r, "mtype")))
            + " · " + Mob.dash(Mob.str(r, "customer_name"))
            + (Mob.str(r, "wh_name").isEmpty() ? "" : " · " + Mob.str(r, "wh_name"));
        LinearLayout row = k.listRow(Ico.TRUCK, Mob.macColor(th, st),
            Mob.dash(Mob.str(r, "machine_no")), sub, Mob.macText(st), null);
        k.tap(row, Kit.R_CTRL, () -> detail(r));
        return row;
    }

    private LinearLayout rowModel(final JSONObject r) {
        String sub = Mob.dash(Mob.str(r, "brand")) + " · " + Mob.dash(Mob.str(r, "mtype"))
            + " · 在档 " + Mob.intg(r, "machine_count") + " 台";
        LinearLayout row = k.listRow(Ico.LAYERS, th.ACC, Mob.str(r, "name"), sub,
            "适配 " + Mob.intg(r, "fit_count"), null);
        return row;
    }

    private void detail(final JSONObject r) {
        final long id = r.optLong("id");
        LinearLayout c = k.col();
        LinearLayout head = k.card();
        head.addView(Mob.line(k, th, "机号", Mob.dash(Mob.str(r, "machine_no")), th.TXT));
        head.addView(Mob.line(k, th, "底盘号", Mob.dash(Mob.str(r, "chassis_no")), th.SUB));
        head.addView(Mob.line(k, th, "发动机号", Mob.dash(Mob.str(r, "engine_no")), th.SUB));
        head.addView(Mob.line(k, th, "机型", Mob.dash(Mob.firstNonEmpty(Mob.str(r, "model_name"), Mob.str(r, "mtype"))), th.SUB));
        head.addView(Mob.line(k, th, "状态", Mob.macText(Mob.str(r, "status")), Mob.macColor(th, Mob.str(r, "status"))));
        head.addView(Mob.line(k, th, "客户", Mob.dash(Mob.str(r, "customer_name")), th.SUB));
        head.addView(Mob.line(k, th, "所在仓", Mob.dash(Mob.str(r, "wh_name")), th.SUB));
        c.addView(head, k.full(12));

        c.addView(k.strong("服务历史", Kit.T_CAP, th.SUB), k.full(8));
        LinearLayout his = k.card();
        his.addView(k.txt("加载中…", Kit.T_CAP, th.DIM));
        c.addView(his);
        h.showSheet("整机档案", Mob.dash(Mob.str(r, "machine_no")), c);

        h.bg(() -> {
            JSONObject o = null;
            try { o = Api.get(h, "/api/machines/history?machine_id=" + id); } catch (Exception ignore) { }
            final JSONObject oo = o;
            h.ui(() -> {
                if (oo == null) { his.removeAllViews(); his.addView(k.txt("服务历史加载失败", Kit.T_CAP, th.DIM)); }
                else {
                    JSONArray a = oo.optJSONArray("rows");
                    his.removeAllViews();
                    if (a == null || a.length() == 0) his.addView(k.txt("暂无服务记录", Kit.T_CAP, th.DIM));
                    for (int i = 0; a != null && i < a.length(); i++) {
                        JSONObject s = a.optJSONObject(i);
                        if (s == null) continue;
                        if (i > 0) his.addView(k.divider());
                        his.addView(k.listRow(Ico.JOB, th.AMBER,
                            Mob.dash(Mob.str(s, "code")) + " · " + Mob.svcText(Mob.str(s, "status")),
                            Mob.dash(Mob.str(s, "fault_desc")),
                            k.money(Mob.num(s, "total")), null));
                    }
                }
                if (h.overlay().getVisibility() == View.VISIBLE) h.showSheet("整机档案", Mob.dash(Mob.str(r, "machine_no")), c);
            });
        });
    }

    private void newMachineSheet() {
        final LinearLayout c = k.col();
        final long[] mid = {0}, wh = {0}, cid = {0};
        final EditText no = k.field("① 机号（必填），如 ZE370E-0001");
        c.addView(no, k.full(9));
        final EditText chassis = k.field("底盘号（可选）");
        c.addView(chassis, k.full(9));
        final EditText engine = k.field("发动机号（可选）");
        c.addView(engine, k.full(9));

        final TextView mBtn = k.ghostBtn("② 选择机型（可选）", null);
        k.tap(mBtn, Kit.R_CTRL, () -> h.pickEntity("选择机型", "/api/machine-models", "name", "brand",
            0, false, null, (id, nm) -> { mid[0] = id; mBtn.setText("② 机型：" + nm); }));
        c.addView(mBtn, k.full(9));

        final TextView wBtn = k.ghostBtn("③ 所在仓（可选）", null);
        k.tap(wBtn, Kit.R_CTRL, () -> h.pickEntity("选择所在仓", "/api/warehouses", "name", "location",
            0, false, null, (id, nm) -> { wh[0] = id; wBtn.setText("③ 所在仓：" + nm); }));
        c.addView(wBtn, k.full(9));

        final TextView cBtn = k.ghostBtn("④ 归属客户（可选）", null);
        k.tap(cBtn, Kit.R_CTRL, () -> h.pickEntity("选择客户", "/api/customers", "name", "phone",
            0, false, null, (id, nm) -> { cid[0] = id; cBtn.setText("④ 客户：" + nm); }));
        c.addView(cBtn, k.full(9));

        c.addView(k.primaryBtn("创建整机档案", () -> {
            String mn = no.getText().toString().trim();
            if (mn.isEmpty()) { h.toast("请填写机号"); return; }
            JSONObject b = new JSONObject();
            try {
                b.put("machine_no", mn);
                b.put("chassis_no", chassis.getText().toString().trim());
                b.put("engine_no", engine.getText().toString().trim());
                if (mid[0] > 0) b.put("model_id", mid[0]);
                if (wh[0] > 0) b.put("warehouse_id", wh[0]);
                if (cid[0] > 0) b.put("customer_id", cid[0]);
                b.put("status", wh[0] > 0 ? "instock" : "sold");
            } catch (Exception ignore) { }
            h.hideSheet();
            h.bg(() -> {
                try {
                    Api.post(h, "/api/machines", b);
                    h.ui(() -> { h.toast("整机档案已创建"); reload(); renderKpi(); });
                } catch (Exception e) { h.ui(() -> h.toastErr(e)); }
            });
        }), k.fullTop(14));
        c.addView(k.txt("填了所在仓即在库；只填客户视为已交付。后续售后工单可直接挂到该机号。", Kit.T_MICRO, th.DIM), k.fullTop(10));
        h.showSheet("整机快速建档", "现场录入机号", c);
    }
}
