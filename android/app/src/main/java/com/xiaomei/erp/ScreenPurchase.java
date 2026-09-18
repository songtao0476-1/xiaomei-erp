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
 * 采购屏（v3.27 · 手机端补齐六大业务屏之一）
 *
 * 对齐网页端「采购进货」：单据列表（状态筛选）→ 详情（明细）→ 确认入库 / 取消，
 * 并支持手机端现场新建采购单（供应商 + 到货仓 + 商品数量单价）。
 * 入库语义与网页端一致：只有「确认」才真正加库存并刷新成本价。
 */
import java.util.function.Consumer;

public class ScreenPurchase {

    private final MainActivity h;
    private final Kit k;
    private final XTheme th;

    private static final String[] FILTER_NAME = {"全部", "待确认", "已确认"};
    private static final String[] FILTER_KEY = {"", "draft", "confirmed"};

    private int filter = 0;
    private LinearLayout chipsBox, listBox, kpiBox;
    private final List<JSONObject> rows = new ArrayList<>();
    private int page = 1;
    private boolean loading = false, noMore = false;

    public static View build(MainActivity h, Object arg) {
        ScreenPurchase s = new ScreenPurchase(h);
        if ("draft".equals(arg)) s.filter = 1;
        return s.assemble();
    }

    private ScreenPurchase(MainActivity h) {
        this.h = h;
        this.k = h.k;
        this.th = h.th;
    }

    private View assemble() {
        LinearLayout page = k.page();
        page.setPadding(k.dp(16), k.dp(10), k.dp(16), k.dp(96));

        kpiBox = k.col();
        page.addView(kpiBox, k.full(10));

        chipsBox = k.row();
        page.addView(chipsBox, k.full(10));

        TextView add = k.primaryBtn("＋ 新建采购单", this::newPurchaseSheet);
        page.addView(add, k.full(10));

        // 智能补货：由「该补什么」反推采购，补上「手机端只能单商品录入」的短板
        page.addView(k.listRow(Ico.SPARKLES, th.ACC, "智能补货建议",
            "按销量与安全库存算出该补什么、补多少，勾选即生成多品采购草稿", null,
            () -> h.push("reorder", null)), k.full(10));

        // 退货是采购的另一半：收货发现不合格要当场退给供应商
        page.addView(k.listRow(Ico.RETURN, th.WARN, "采购退货",
            "按原采购单退回供应商（自动列出已退 / 可退），或补录历史退货", null,
            () -> h.push("returns", 1)), k.full(10));

        listBox = k.col();
        page.addView(listBox);

        renderChips();
        renderKpi();
        reload();

        h.setRefresh(() -> { renderKpi(); reload(); });
        h.setScanConsumer(code -> ScreenPurchase.newPurchaseSheetWithCode(h, code));
        return k.scroll(page);
    }

    private void renderChips() {
        chipsBox.removeAllViews();
        for (int i = 0; i < FILTER_NAME.length; i++) {
            final int fi = i;
            TextView c = k.chip(FILTER_NAME[i], filter == i, () -> {
                if (filter == fi) return;
                filter = fi;
                renderChips();
                reload();
            });
            LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, -2, 1f);
            if (i > 0) p.leftMargin = k.dp(7);
            chipsBox.addView(c, p);
        }
    }

    private void renderKpi() {
        h.bg(() -> {
            JSONObject pnl = null, fo = null;
            try { pnl = Api.get(h, "/api/finance/pnl?days=30"); } catch (Exception ignore) { }
            try { fo = Api.get(h, "/api/finance/overview"); } catch (Exception ignore) { }
            final JSONObject p = pnl, f = fo;
            h.ui(() -> {
                kpiBox.removeAllViews();
                double purchased = p == null ? 0 : p.optDouble("purchased", 0);
                double payable = f == null ? 0 : Mob.num(Mob.obj(f, "payable"), "total_due");
                LinearLayout card = k.card();
                card.addView(Mob.triple(k, th, new String[][]{
                    {"本月采购额", k.shortMoney(purchased), "近 30 天已确认"},
                    {"应付余额", k.shortMoney(payable), "含未结采购单"},
                    {"当前筛选", String.valueOf(rows.size()), FILTER_NAME[filter]}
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
        final String url = "/api/purchases?page=" + page + "&pageSize=20"
            + (FILTER_KEY[filter].isEmpty() ? "" : "&status=" + FILTER_KEY[filter]);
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
                JSONArray a = oo == null ? null : oo.optJSONArray("rows");
                int got = 0;
                for (int i = 0; a != null && i < a.length(); i++) {
                    JSONObject r = a.optJSONObject(i);
                    if (r == null) continue;
                    rows.add(r);
                    got++;
                }
                noMore = got < 20;
                renderList();
            });
        });
    }

    private void renderList() {
        listBox.removeAllViews();
        if (rows.isEmpty() && !loading) {
            listBox.addView(k.emptyState(Ico.TRUCK, "暂无采购单",
                "点击上方「新建采购单」现场开单，或在网页端录入。", null, null));
        }
        for (JSONObject r : rows) listBox.addView(row(r), k.full(9));
        listBox.addView(Mob.footer(k, th, loading, noMore, rows.size(), () -> { page++; load(true); }));
    }

    private LinearLayout row(final JSONObject r) {
        String st = Mob.str(r, "status");
        double total = Mob.num(r, "total"), settle = Mob.num(r, "settle");
        double due = Math.max(0, total - settle);
        LinearLayout card = k.cardFlush();
        card.setPadding(k.dp(14), k.dp(12), k.dp(14), k.dp(12));

        LinearLayout top = k.row();
        top.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout mid = k.col();
        mid.addView(k.strong(Mob.dash(Mob.str(r, "supplier_name")), Kit.T_BODY, th.TXT));
        mid.addView(k.txt(Mob.dash(Mob.str(r, "code")) + " · " + Mob.dash(Mob.str(r, "warehouse_name"))
            + " · " + k.ago(r.optLong("created_at")), Kit.T_MICRO, th.DIM), k.fullTop(4));
        top.addView(mid, new LinearLayout.LayoutParams(0, -2, 1f));
        LinearLayout right = k.col();
        right.setGravity(Gravity.RIGHT);
        right.addView(k.num(k.money(total), Kit.T_BODY, th.TXT, true));
        TextView tag = Mob.pill(k, th, Mob.docText(st), Mob.docColor(th, st));
        LinearLayout.LayoutParams tp = new LinearLayout.LayoutParams(-2, -2);
        tp.topMargin = k.dp(5);
        right.addView(tag, tp);
        top.addView(right);
        card.addView(top, k.full(due > 0 ? 8 : 0));

        if (due > 0) card.addView(k.txt("未付款 " + k.money(due), Kit.T_MICRO, th.AMBER));

        k.tap(card, Kit.R_CARD, () -> detail(r.optLong("id")));
        return card;
    }

    private void detail(final long id) {
        LinearLayout c = k.col();
        c.addView(k.txt("加载中…", Kit.T_SM, th.DIM));
        h.showSheet("采购单", "#" + id, c);
        h.bg(() -> {
            JSONObject o = null; String err = null;
            try { o = Api.get(h, "/api/purchases/" + id); } catch (Exception e) { err = e.getMessage(); }
            final JSONObject oo = o; final String ee = err;
            h.ui(() -> {
                LinearLayout c2 = k.col();
                if (ee != null) c2.addView(k.txt(ee, Kit.T_SM, th.DANGER));
                else if (oo != null) {
                    String st = Mob.str(oo, "status");
                    double total = Mob.num(oo, "total"), settle = Mob.num(oo, "settle");
                    LinearLayout head = k.card();
                    head.addView(Mob.line(k, th, "单号", Mob.str(oo, "code"), th.TXT));
                    head.addView(Mob.line(k, th, "供应商", Mob.dash(Mob.str(oo, "supplier_name")), th.SUB));
                    head.addView(Mob.line(k, th, "到货仓", Mob.dash(Mob.str(oo, "warehouse_name")), th.SUB));
                    head.addView(Mob.line(k, th, "状态", Mob.docText(st), Mob.docColor(th, st)));
                    head.addView(Mob.line(k, th, "合计", k.money(total), th.TXT));
                    head.addView(Mob.line(k, th, "已付", k.money(settle), th.SUB));
                    head.addView(Mob.line(k, th, "未付", k.money(Math.max(0, total - settle)), th.AMBER));
                    c2.addView(head, k.full(12));

                    c2.addView(k.strong("采购明细", Kit.T_CAP, th.SUB), k.full(8));
                    JSONArray items = Mob.arr(oo, "items");
                    LinearLayout list = k.card();
                    for (int i = 0; i < items.length(); i++) {
                        JSONObject it = items.optJSONObject(i);
                        if (it == null) continue;
                        if (i > 0) list.addView(k.divider());
                        double qv = Mob.num(it, "qty"), pv = Mob.num(it, "price");
                        list.addView(k.listRow(Ico.BOX, th.BLUE, Mob.str(it, "product_name"),
                            k.money(pv) + " × " + trim(qv) + " " + Mob.dash(Mob.str(it, "unit")),
                            k.money(qv * pv), null));
                    }
                    if (items.length() == 0) list.addView(k.txt("无明细", Kit.T_CAP, th.DIM));
                    c2.addView(list, k.full(12));

                    if ("draft".equals(st)) {
                        c2.addView(k.primaryBtn("确认入库", () -> act(id, "confirm", "已确认入库，库存与成本已更新")), k.fullTop(6));
                    }
                    if (!"cancelled".equals(st) && !"confirmed".equals(st)) {
                        TextView v = k.ghostBtn("取消该采购单", () -> act(id, "cancel", "采购单已取消"));
                        v.setTextColor(th.DANGER);
                        c2.addView(v, k.fullTop(10));
                    }
                }
                if (h.overlay().getVisibility() == View.VISIBLE) h.showSheet("采购单", Mob.dash(Mob.str(oo, "code")), c2);
            });
        });
    }

    private static String trim(double d) {
        if (d == Math.floor(d)) return String.valueOf((long) d);
        return String.valueOf(d);
    }

    private void act(final long id, final String a, final String ok) {
        h.hideSheet();
        h.bg(() -> {
            try {
                Api.postNoBody(h, "/api/purchases/" + id + "/" + a);
                h.ui(() -> { h.toast(ok); reload(); renderKpi(); });
            } catch (Exception e) { h.ui(() -> h.toastErr(e)); }
        });
    }

    // ==================== 新建采购 ====================

    private void newPurchaseSheet() {
        openNewPurchase(null);
    }

    private static void newPurchaseSheetWithCode(final MainActivity h, final String initCode) {
        new ScreenPurchase(h).openNewPurchase(initCode);
    }

    /** 现场新建采购单；initCode 非空时按条码自动预填商品 */
    private void openNewPurchase(final String initCode) {
        final LinearLayout c = k.col();
        final long[] sup = {0}, wh = {0}, pid = {0};

        final TextView supBtn = k.ghostBtn("① 选择供应商", null);
        k.tap(supBtn, Kit.R_CTRL, () -> h.pickEntity("选择供应商", "/api/suppliers", "name", "phone",
            0, false, null, (id, nm) -> { sup[0] = id; supBtn.setText("① 供应商：" + nm); }));
        c.addView(supBtn, k.full(9));

        final TextView whBtn = k.ghostBtn("② 选择到货仓", null);
        k.tap(whBtn, Kit.R_CTRL, () -> h.pickEntity("选择到货仓", "/api/warehouses", "name", "location",
            0, false, null, (id, nm) -> { wh[0] = id; whBtn.setText("② 到货仓：" + nm); }));
        c.addView(whBtn, k.full(9));

        final TextView pBtn = k.ghostBtn("③ 选择商品", null);
        k.tap(pBtn, Kit.R_CTRL, () -> h.pickEntity("选择商品", "/api/products?pageSize=100", "name", "sku",
            0, false, null, (id, nm) -> { pid[0] = id; pBtn.setText("③ 商品：" + nm); }));
        c.addView(pBtn, k.full(9));

        c.addView(k.txt("提示：按设备扫描键可扫码快速填入商品", Kit.T_MICRO, th.DIM), k.fullTop(8));

        final EditText qty = k.field("④ 数量，如 20");
        qty.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        c.addView(qty, k.full(9));

        final EditText price = k.field("⑤ 进货单价，如 78.5");
        price.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        c.addView(price, k.full(9));

        c.addView(k.primaryBtn("创建采购单", () -> {
            if (sup[0] == 0) { h.toast("请选择供应商"); return; }
            if (wh[0] == 0) { h.toast("请选择到货仓"); return; }
            if (pid[0] == 0) { h.toast("请选择商品"); return; }
            double qv, pv;
            try { qv = Double.parseDouble(qty.getText().toString().trim()); } catch (Exception e) { h.toast("数量不正确"); return; }
            try { pv = Double.parseDouble(price.getText().toString().trim()); } catch (Exception e) { h.toast("单价不正确"); return; }
            if (qv <= 0) { h.toast("数量必须大于 0"); return; }
            JSONObject b = new JSONObject();
            try {
                JSONObject it = new JSONObject();
                it.put("product_id", pid[0]);
                it.put("qty", qv);
                it.put("price", pv);
                JSONArray arr = new JSONArray();
                arr.put(it);
                b.put("supplier_id", sup[0]);
                b.put("warehouse_id", wh[0]);
                b.put("items", arr);
            } catch (Exception ignore) { }
            h.hideSheet();
            h.bg(() -> {
                try {
                    Api.post(h, "/api/purchases", b);
                    h.ui(() -> { h.toast("采购单已创建，待确认入库"); filter = 1; renderChips(); reload(); });
                } catch (Exception e) { h.ui(() -> h.toastErr(e)); }
            });
        }), k.fullTop(14));
        c.addView(k.txt("手机端单次录入一个商品；多品采购可创建后在网页端补明细。", Kit.T_MICRO, th.DIM), k.fullTop(10));

        // 浮层内：硬件扫描键直接填当前商品（单商品采购场景），关闭浮层自动恢复页面级消费者
        final Consumer<String> onScan = c2 -> fillProduct(c2, pid, pBtn);
        h.showSheet("新建采购单", "现场进货 · 五步完成", c, onScan);
        if (initCode != null && !initCode.isEmpty()) fillProduct(initCode, pid, pBtn);
    }

    /** 按条码查询商品并填入采购单商品字段 */
    private void fillProduct(final String code, final long[] pid, final TextView pBtn) {
        h.bg(() -> {
            JSONObject p = null;
            String err = null;
            try {
                p = Api.get(h, "/api/products/by-code?code=" + android.net.Uri.encode(code)).optJSONObject("product");
            } catch (Exception e) { err = e.getMessage(); }
            final JSONObject pp = p;
            final String ee = err;
            h.ui(() -> {
                if (ee != null) { h.toast("查询失败：" + ee); return; }
                if (pp == null) { h.toast("未找到编码 " + code); h.vibrate(false); return; }
                pid[0] = pp.optLong("id");
                pBtn.setText("③ 商品：" + pp.optString("name"));
                h.vibrate(true);
            });
        });
    }
}
