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

    private static String kindLabel(String kind) {
        if ("hub".equals(kind)) return "中心库";
        if ("station".equals(kind)) return "服务站";
        if ("store".equals(kind)) return "门店";
        return kind;
    }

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
                // v3.99：采购确认回执带 serials（登记/跳过件数，作废带件退回），不能整包丢掉
                final String warn = Api.receiptWarn(Api.postNoBody(h, "/api/purchases/" + id + "/" + a));
                h.ui(() -> { if (warn != null) h.toast(warn); else h.toast(ok); reload(); renderKpi(); });
            } catch (Api.ApiException e) {
                // v3.104：采购入库撞供应商信用额度时，弹窗展示明细并提供强制通过（与销售一致）
                if ("confirm".equals(a) && Api.isCreditExceeded(e)) {
                    final JSONObject body = e.body;
                    final long fid = id;
                    h.ui(() -> h.showCreditExceeded(body, () -> forceConfirmPurchase(fid)));
                    return;
                }
                h.ui(() -> h.toastErr(e));
            } catch (Exception e) { h.ui(() -> h.toastErr(e)); }
        });
    }

    /** v3.104 信用超限后强制通过：带 force=true 重确认，成功回到原提示与列表刷新 */
    private void forceConfirmPurchase(final long id) {
        h.bg(() -> {
            try {
                JSONObject b = new JSONObject();
                b.put("force", true);
                final String warn = Api.receiptWarn(Api.post(h, "/api/purchases/" + id + "/confirm", b));
                h.ui(() -> { if (warn != null) h.toast(warn); else h.toast("已确认入库，库存与成本已更新"); reload(); renderKpi(); });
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
        android.util.Log.e("XMERP-TAP", "openNewPurchase entered");
        new PurchaseSheet().open(initCode);
    }

    /**
     * 新建采购弹层（v1.16.0 重构）。
     * 修复：原实现通过 pickEntity 弹实体选择，其 showSheet 会替换并最终关闭整个弹层，
     *       导致选中供应商/到货仓/商品后采购表单直接丢失、无法继续录入。
     * 现在表单视图与实体选择列表在同一个弹层内来回切换，选中后自动回表单。
     */
    private class PurchaseSheet {
        private long supId, whId, pid;
        private String supName = "", whName = "", pName = "";
        private EditText qty, price;

        void open(final String initCode) {
            renderForm();
            if (initCode != null && !initCode.isEmpty()) fillProduct(initCode);
        }

        /** 渲染五步表单；qty/price 通过文本保留已输入内容（每次重建视图，避免旧实例残留父节点导致 addView 崩溃） */
        private void renderForm() {
            LinearLayout c = k.col();
            String qtyText = qty == null ? "" : qty.getText().toString();
            String priceText = price == null ? "" : price.getText().toString();

            TextView supBtn = k.ghostBtn(supId == 0 ? "① 选择供应商" : "① 供应商：" + supName, null);
            k.tap(supBtn, Kit.R_CTRL, () -> loadPick("选择供应商", "/api/suppliers", "name", "phone", o -> {
                supId = o.optLong("id"); supName = o.optString("name");
            }));
            c.addView(supBtn, k.full(9));

            TextView whBtn = k.ghostBtn(whId == 0 ? "② 选择到货仓" : "② 到货仓：" + whName, null);
            k.tap(whBtn, Kit.R_CTRL, () -> loadPick("选择到货仓", "/api/warehouses", "name", "location", o -> {
                whId = o.optLong("id"); whName = o.optString("name");
            }));
            c.addView(whBtn, k.full(9));

            TextView pBtn = k.ghostBtn(pid == 0 ? "③ 选择商品" : "③ 商品：" + pName, null);
            k.tap(pBtn, Kit.R_CTRL, () -> loadPick("选择商品", "/api/products?pageSize=100", "name", "sku", o -> {
                pid = o.optLong("id"); pName = o.optString("name");
            }));
            c.addView(pBtn, k.full(9));

            c.addView(k.txt("提示：按设备扫描键可扫码快速填入商品", Kit.T_MICRO, th.DIM), k.fullTop(8));

            qty = k.field("④ 数量，如 20");
            qty.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
            if (!qtyText.isEmpty()) qty.setText(qtyText);
            c.addView(qty, k.full(9));

            price = k.field("⑤ 进货单价，如 78.5");
            price.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
            if (!priceText.isEmpty()) price.setText(priceText);
            c.addView(price, k.full(9));

            c.addView(k.primaryBtn("创建采购单", this::create), k.fullTop(14));
            c.addView(k.txt("手机端单次录入一个商品；多品采购可创建后在网页端补明细。", Kit.T_MICRO, th.DIM), k.fullTop(10));

            h.showSheet("新建采购单", "现场进货 · 五步完成", c, this::fillProduct);
        }

        /** 实体选择列表：与表单在同一弹层内切换，选中后回表单 */
        private void loadPick(final String title, final String url, final String nameKey, final String subKey,
                              final Consumer<JSONObject> cb) {
            LinearLayout c = k.col();
            c.addView(k.txt("加载中…", Kit.T_SM, th.DIM));
            h.showSheet(title, null, c, null);
            h.bg(() -> {
                JSONArray rows = null; String err = null;
                try { rows = Api.get(h, url).optJSONArray("rows"); }
                catch (Exception e) { err = e.getMessage(); }
                final JSONArray rs = rows; final String ee = err;
                h.ui(() -> {
                    if (h.overlay().getVisibility() != View.VISIBLE) return;
                    LinearLayout c2 = k.col();
                    c2.addView(k.ghostBtn("← 返回表单", this::renderForm), k.full(9));
                    if (ee != null) {
                        c2.addView(k.txt(ee, Kit.T_SM, th.DANGER));
                        c2.addView(k.ghostBtn("重试", () -> loadPick(title, url, nameKey, subKey, cb)), k.fullTop(12));
                    } else if (rs == null || rs.length() == 0) {
                        c2.addView(k.emptyState(Ico.WAREHOUSE, "暂无数据", "请先到网页端建立" + title.replace("选择", "") + "档案。", null, null));
                    } else {
                        for (int i = 0; i < rs.length(); i++) {
                            JSONObject o = rs.optJSONObject(i);
                            if (o == null) continue;
                            String nm = o.optString(nameKey, "—");
                            String sub = o.optString(subKey, "");
                            LinearLayout r = k.row();
                            r.setPadding(k.dp(2), k.dp(12), k.dp(2), k.dp(12));
                            r.addView(IconView.badge(h, Ico.WAREHOUSE, th.ACC, th.accSoft(), 34, 0.52f),
                                new LinearLayout.LayoutParams(k.dp(34), k.dp(34)));
                            LinearLayout mid = k.col();
                            LinearLayout.LayoutParams mp = new LinearLayout.LayoutParams(0, -2, 1f);
                            mp.leftMargin = k.dp(11);
                            mid.addView(k.strong(nm, Kit.T_BODY, th.TXT));
                            String code = o.optString("code", "");
                            String kind = o.optString("kind", "");
                            StringBuilder sb = new StringBuilder();
                            if (sub != null && !sub.isEmpty() && !"null".equals(sub)) sb.append(sub);
                            if (!kind.isEmpty()) { if (sb.length() > 0) sb.append(" · "); sb.append(kindLabel(kind)); }
                            if (!code.isEmpty()) { if (sb.length() > 0) sb.append(" · "); sb.append("编号 ").append(code); }
                            mid.addView(k.txt(sb.length() == 0 ? "—" : sb.toString(), Kit.T_MICRO, th.DIM));
                            r.addView(mid, mp);
                            k.tap(r, Kit.R_CTRL, () -> { cb.accept(o); renderForm(); });
                            c2.addView(r);
                            c2.addView(k.divider());
                        }
                    }
                    h.showSheet(title, rs == null ? null : ("共 " + rs.length() + " 条"), c2, null);
                });
            });
        }

        private void create() {
            if (supId == 0) { h.toast("请选择供应商"); return; }
            if (whId == 0) { h.toast("请选择到货仓"); return; }
            if (pid == 0) { h.toast("请选择商品"); return; }
            double qv, pv;
            try { qv = Double.parseDouble(qty.getText().toString().trim()); } catch (Exception e) { h.toast("数量不正确"); return; }
            try { pv = Double.parseDouble(price.getText().toString().trim()); } catch (Exception e) { h.toast("单价不正确"); return; }
            if (qv <= 0) { h.toast("数量必须大于 0"); return; }
            JSONObject b = new JSONObject();
            try {
                JSONObject it = new JSONObject();
                it.put("product_id", pid);
                it.put("qty", qv);
                it.put("price", pv);
                JSONArray arr = new JSONArray();
                arr.put(it);
                b.put("supplier_id", supId);
                b.put("warehouse_id", whId);
                b.put("items", arr);
            } catch (Exception ignore) { }
            h.hideSheet();
            h.bg(() -> {
                try {
                    Api.post(h, "/api/purchases", b);
                    h.ui(() -> { h.toast("采购单已创建，待确认入库"); filter = 1; renderChips(); reload(); });
                } catch (Exception e) { h.ui(() -> h.toastErr(e)); }
            });
        }

        /** 按条码查询商品并填入采购单商品字段 */
        private void fillProduct(final String code) {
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
                    pid = pp.optLong("id");
                    pName = pp.optString("name");
                    h.vibrate(true);
                    renderForm();
                });
            });
        }
    }
}
