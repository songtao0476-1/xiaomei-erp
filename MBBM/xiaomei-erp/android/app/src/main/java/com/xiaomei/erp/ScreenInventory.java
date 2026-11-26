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
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * 库存屏（v3.27 · 手机端补齐六大业务屏之一）
 *
 * 四个子页签对齐网页端「库存管理」模块：
 *   实时库存（/api/inventory + 分仓分布 + 现场调整）
 *   调拨（/api/transfers，含新建 / 确认 / 取消）
 *   盘点（/api/stocktakes，含实盘录入 / 提交复核 / 过账）
 *   批次效期（/api/batches + /api/batches/expiring 临期分桶）
 *
 * 数据源与网页端完全同源，模块开关由 MainActivity.moduleOn 统一控制。
 */
import java.util.function.Consumer;

public class ScreenInventory {

    private final MainActivity h;
    private final Kit k;
    private final XTheme th;

    private static final String[] TAB_NAME = {"实时库存", "调拨", "盘点", "批次"};

    private int tab = 0;
    private LinearLayout tabBox, bodyBox, kpiBox;
    private EditText searchEt;
    private TextView lowChip;

    private final List<JSONObject> rows = new ArrayList<>();
    private final List<JSONObject> whs = new ArrayList<>();
    private final Map<Long, String> whName = new HashMap<>();
    private int page = 1;
    private boolean loading = false, noMore = false;
    private String q = "";
    private long whId = 0;
    private boolean lowOnly = false;

    // ==================== 入口 ====================

    public static View build(MainActivity h, Object arg) {
        ScreenInventory s = new ScreenInventory(h);
        if (arg instanceof String) {
            String a = (String) arg;
            for (int i = 0; i < TAB_NAME.length; i++) {
                if (a.equals(tabKey(i))) s.tab = i;
            }
            s.lowOnly = "low".equals(a);
        }
        return s.assemble();
    }

    private static String tabKey(int i) {
        switch (i) {
            case 1: return "transfer";
            case 2: return "stocktake";
            case 3: return "batches";
            default: return "inventory";
        }
    }

    private ScreenInventory(MainActivity h) {
        this.h = h;
        this.k = h.k;
        this.th = h.th;
    }

    // ==================== 装配 ====================

    private View assemble() {
        LinearLayout page = k.page();
        page.setPadding(k.dp(16), k.dp(10), k.dp(16), k.dp(96));

        page.addView(buildTabs(), k.full(10));

        kpiBox = k.col();
        page.addView(kpiBox);

        LinearLayout bar = k.row();
        bar.setGravity(Gravity.CENTER_VERTICAL);
        searchEt = k.field("搜索商品 / 单号 / 批次号");
        searchEt.setSingleLine(true);
        searchEt.setOnEditorActionListener((v, a, e) -> { q = searchEt.getText().toString().trim(); reload(); return true; });
        bar.addView(searchEt, new LinearLayout.LayoutParams(0, -2, 1f));
        View go = k.iconBtn("搜索", Ico.SEARCH, () -> { q = searchEt.getText().toString().trim(); reload(); });
        LinearLayout.LayoutParams gp = new LinearLayout.LayoutParams(-2, -2);
        gp.leftMargin = k.dp(8);
        bar.addView(go, gp);
        page.addView(bar, k.full(10));

        lowChip = k.chip("只看低库存", lowOnly, () -> {
            lowOnly = !lowOnly;
            renderTabs();
            reload();
        });
        page.addView(lowChip, k.full(8));

        bodyBox = k.col();
        page.addView(bodyBox);

        loadWarehouses();
        renderTabs();
        reload();

        h.setRefresh(() -> { loadWarehouses(); reload(); });
        return k.scroll(page);
    }

    private LinearLayout buildTabs() {
        tabBox = k.row();
        renderTabs();
        return tabBox;
    }

    private void renderTabs() {
        if (tabBox == null) return;
        tabBox.removeAllViews();
        for (int i = 0; i < TAB_NAME.length; i++) {
            final int fi = i;
            TextView c = k.chip(TAB_NAME[i], tab == i, () -> {
                if (tab == fi) return;
                tab = fi;
                renderTabs();
                reload();
            });
            LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, -2, 1f);
            if (i > 0) p.leftMargin = k.dp(7);
            tabBox.addView(c, p);
        }
        if (lowChip != null) {
            lowChip.setVisibility(tab == 0 ? View.VISIBLE : View.GONE);
        }
    }

    // ==================== 数据 ====================

    private void loadWarehouses() {
        h.bg(() -> {
            try {
                JSONArray a = Api.get(h, "/api/warehouses").optJSONArray("rows");
                final List<JSONObject> list = new ArrayList<>();
                final Map<Long, String> map = new HashMap<>();
                for (int i = 0; a != null && i < a.length(); i++) {
                    JSONObject o = a.optJSONObject(i);
                    if (o == null) continue;
                    list.add(o);
                    map.put(o.optLong("id"), o.optString("name", "—"));
                }
                h.ui(() -> { whs.clear(); whs.addAll(list); whName.clear(); whName.putAll(map); });
            } catch (Exception ignore) { }
        });
    }

    private void reload() {
        page = 1;
        noMore = false;
        loading = false;
        rows.clear();
        load(false);
    }

    private void load(final boolean more) {
        if (loading) return;
        loading = true;
        if (!more) {
            bodyBox.removeAllViews();
            bodyBox.addView(k.skeletonList(2));
        } else {
            renderList();
        }
        final String url = listUrl();
        h.bg(() -> {
            JSONObject o = null;
            String err = null;
            try { o = Api.get(h, url); } catch (Exception e) { err = e.getMessage(); }
            final JSONObject oo = o;
            final String ee = err;
            h.ui(() -> {
                loading = false;
                h.doneRefresh();
                if (ee != null) {
                    bodyBox.removeAllViews();
                    bodyBox.addView(k.txt(ee, Kit.T_SM, th.DANGER));
                    bodyBox.addView(k.ghostBtn("重试", () -> reload()), k.fullTop(10));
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
                int pageSize = pageSize();
                noMore = got < pageSize;
                renderList();
            });
        });
    }

    private int pageSize() { return tab == 2 ? 15 : 20; }

    private String listUrl() {
        String enc = android.net.Uri.encode(q);
        String pg = "page=" + page;
        switch (tab) {
            case 1:
                return "/api/transfers?" + pg;
            case 2:
                return "/api/stocktakes?" + pg + "&pageSize=" + pageSize();
            case 3:
                return "/api/batches?" + pg + "&page_size=" + pageSize() + (q.isEmpty() ? "" : "&q=" + enc);
            default:
                return "/api/inventory?" + pg + "&pageSize=" + pageSize()
                    + (whId > 0 ? "&warehouseId=" + whId : "")
                    + (lowOnly ? "&lowStock=1" : "")
                    + (q.isEmpty() ? "" : "&q=" + enc);
        }
    }

    // ==================== 渲染 ====================

    private void renderList() {
        bodyBox.removeAllViews();

        if (tab == 0) renderWhChips();
        if (tab == 3) renderBatchKpi();

        if (rows.isEmpty() && !loading) {
            String[] tip = {"库存为空", "还没有调拨单", "还没有盘点单", "还没有批次记录"};
            bodyBox.addView(k.emptyState(tab == 0 ? Ico.WAREHOUSE : Ico.LAYERS, tip[tab],
                tab == 0 ? "先到网页端或商品页录入库存，或下拉刷新。" : "单据会在网页端 / 手机端操作后自动出现。",
                tab == 0 ? null : null, null));
        }

        for (JSONObject r : rows) {
            switch (tab) {
                case 1: bodyBox.addView(rowTransfer(r), k.full(9)); break;
                case 2: bodyBox.addView(rowTake(r), k.full(9)); break;
                case 3: bodyBox.addView(rowBatch(r), k.full(9)); break;
                default: bodyBox.addView(rowInv(r), k.full(9)); break;
            }
        }

        bodyBox.addView(Mob.footer(k, th, loading, noMore, rows.size(), () -> { page++; load(true); }));
    }

    /** 仓库筛选胶囊（实时库存子页） */
    private void renderWhChips() {
        LinearLayout box = k.col();
        LinearLayout line = k.row();
        final TextView all = k.chip("全部仓", whId == 0, () -> { whId = 0; reload(); });
        line.addView(all, new LinearLayout.LayoutParams(0, -2, 1f));
        int limit = 3;
        for (int i = 0; i < Math.min(limit, whs.size()); i++) {
            final JSONObject w = whs.get(i);
            TextView c = k.chip(w.optString("name", "仓"), whId == w.optLong("id"), () -> {
                whId = w.optLong("id");
                reload();
            });
            LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, -2, 1f);
            p.leftMargin = k.dp(7);
            line.addView(c, p);
        }
        box.addView(line, k.full(10));
        bodyBox.addView(box);
    }

    /** 批次临期分桶（批次子页） */
    private void renderBatchKpi() {
        kpiBox.removeAllViews();
        kpiBox.addView(k.txt("正在汇总临期批次…", Kit.T_MICRO, th.DIM), k.full(8));
        h.bg(() -> {
            JSONObject o = null;
            try { o = Api.get(h, "/api/batches/expiring?days=30"); } catch (Exception ignore) { }
            final JSONObject oo = o;
            h.ui(() -> {
                kpiBox.removeAllViews();
                if (oo == null) return;
                JSONObject b = Mob.obj(oo, "buckets");
                kpiBox.addView(Mob.triple(k, th, new String[][]{
                    {"已过期", String.valueOf(Mob.intg(Mob.obj(b, "expired"), "count")), ""},
                    {"7 天内", String.valueOf(Mob.intg(Mob.obj(b, "d7"), "count")), ""},
                    {"30 天内", String.valueOf(Mob.intg(Mob.obj(b, "d30"), "count")), ""}
                }), k.full(10));
                kpiBox.addView(Mob.triple(k, th, new String[][]{
                    {"90 天内", String.valueOf(Mob.intg(Mob.obj(b, "d90"), "count")), ""},
                    {"正常", String.valueOf(Mob.intg(Mob.obj(b, "ok"), "count")), ""},
                    {"临期货值", k.shortMoney(num(oo, "alert_value")), ""}
                }), k.full(12));
            });
        });
    }

    private double num(JSONObject o, String key) { return o == null ? 0 : o.optDouble(key, 0); }

    /** 实时库存行 */
    private LinearLayout rowInv(final JSONObject r) {
        LinearLayout card = k.cardFlush();
        card.setPadding(k.dp(14), k.dp(12), k.dp(14), k.dp(12));
        LinearLayout top = k.row();
        top.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout mid = k.col();
        mid.addView(k.strong(Mob.str(r, "name"), Kit.T_BODY, th.TXT));
        String sku = Mob.str(r, "sku");
        mid.addView(k.txt((sku.isEmpty() ? "无编码" : "SKU " + sku) + " · " + Mob.dash(Mob.str(r, "unit")),
            Kit.T_MICRO, th.DIM), k.fullTop(4));
        top.addView(mid, new LinearLayout.LayoutParams(0, -2, 1f));
        int qty = Mob.intg(r, "total_qty"), safety = Mob.intg(r, "safety_stock");
        int qc = qty <= 0 ? th.DANGER : (qty <= safety ? th.WARN : th.OK);
        top.addView(k.num(String.valueOf(qty), Kit.T_H2, qc, true));
        card.addView(top, k.full(10));

        LinearLayout bot = k.row();
        bot.setGravity(Gravity.CENTER_VERTICAL);
        bot.addView(k.stockBar(qty, safety), new LinearLayout.LayoutParams(0, -2, 1f));
        TextView adj = k.textBtn("调整", th.ACC, () -> adjustSheet(r));
        LinearLayout.LayoutParams ap = new LinearLayout.LayoutParams(-2, -2);
        ap.leftMargin = k.dp(10);
        bot.addView(adj, ap);
        card.addView(bot);

        final long pid = r.optLong("id");
        k.tap(card, Kit.R_CARD, () -> ScreenProducts.detailSheet(h, pid, Mob.str(r, "name")));
        return card;
    }

    /** 调拨行 */
    private LinearLayout rowTransfer(final JSONObject r) {
        long from = r.optLong("from_wh"), to = r.optLong("to_wh");
        String st = Mob.str(r, "status");
        LinearLayout row = k.listRow(Ico.SWAP, Mob.docColor(th, st),
            Mob.dash(Mob.str(r, "code")),
            name(from) + " → " + name(to) + " · " + k.ago(r.optLong("created_at")),
            Mob.docText(st), null);
        k.tap(row, Kit.R_CTRL, () -> transferDetail(r.optLong("id")));
        return row;
    }

    /** 盘点行 */
    private LinearLayout rowTake(final JSONObject r) {
        String st = Mob.str(r, "status");
        int diff = Mob.intg(r, "diff_count");
        String sub = Mob.dash(Mob.str(r, "warehouse_name")) + " · " + Mob.intg(r, "counted_count") + "/" + Mob.intg(r, "item_count") + " 已录"
            + (diff > 0 ? " · 差异 " + diff : "");
        LinearLayout row = k.listRow(Ico.FILTER, Mob.takeColor(th, st),
            Mob.dash(Mob.str(r, "code")), sub, Mob.takeText(st), null);
        k.tap(row, Kit.R_CTRL, () -> takeDetail(r.optLong("id")));
        return row;
    }

    /** 批次行 */
    private LinearLayout rowBatch(final JSONObject r) {
        String key = Mob.str(r, "status_key");
        String sub = "批次 " + Mob.dash(Mob.str(r, "batch_no")) + " · " + Mob.dash(Mob.str(r, "warehouse_name"))
            + (Mob.str(r, "expire_at").isEmpty() ? "" : " · 效期 " + Mob.str(r, "expire_at"));
        LinearLayout row = k.listRow(Ico.TAG, Mob.batchColor(th, key),
            Mob.str(r, "product_name") + " ×" + Mob.intg(r, "qty"),
            sub, Mob.dash(Mob.str(r, "status_label")), null);
        return row;
    }

    private String name(long id) {
        String s = whName.get(id);
        return s == null ? "仓#" + id : s;
    }

    // ==================== 库存调整 ====================

    private void adjustSheet(final JSONObject r) {
        LinearLayout c = k.col();
        final long pid = r.optLong("id");
        c.addView(k.txt(Mob.str(r, "name") + "　当前总库存 " + Mob.intg(r, "total_qty") + " " + Mob.dash(Mob.str(r, "unit")),
            Kit.T_CAP, th.SUB), k.full(12));
        final EditText delta = k.field("调整数量（正数入库 / 负数出库），如 -3");
        delta.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_SIGNED);
        c.addView(delta, k.full(10));
        final EditText note = k.field("原因备注，如 盘亏 / 破损 / 期初");
        c.addView(note, k.full(10));
        c.addView(k.txt("请选择调整仓库", Kit.T_MICRO, th.DIM), k.fullTop(4));

        final long[] wid = {whId > 0 ? whId : (whs.isEmpty() ? 0 : whs.get(0).optLong("id"))};
        final TextView whBtn = k.ghostBtn("仓库：" + name(wid[0]), null);
        k.tap(whBtn, Kit.R_CTRL, () -> h.pickEntity("选择调整仓库", "/api/warehouses", "name", "location",
            wid[0], false, null, (id, nm) -> { wid[0] = id; whBtn.setText("仓库：" + nm); }));
        c.addView(whBtn, k.full(14));

        c.addView(k.primaryBtn("提交调整", () -> {
            String d = delta.getText().toString().trim();
            if (d.isEmpty()) { h.toast("请填写调整数量"); return; }
            if (wid[0] == 0) { h.toast("请选择仓库"); return; }
            JSONObject b = new JSONObject();
            try {
                b.put("product_id", pid);
                b.put("warehouse_id", wid[0]);
                b.put("delta", Double.parseDouble(d));
                b.put("note", note.getText().toString().trim());
            } catch (Exception e) { h.toast("数量格式不正确"); return; }
            h.hideSheet();
            h.bg(() -> {
                try {
                    // 🔴 变量名不能叫 r：外层商品行参数已叫 r，lambda 内不可重复声明（真编译错误，v3.102 抓获）
                    final JSONObject resp = Api.post(h, "/api/inventory/adjust", b);
                    // v3.99 统一回执体检：warnings / serials.warnings / 结构化码都要露出来。
                    // 旧写法只读 warnings[0] 且忽略了 serials.warnings —— 整机件未回写时用户看到的是「库存已调整」。
                    h.ui(() -> {
                        final String warn = Api.receiptWarn(resp);
                        h.toast(warn != null ? warn : "库存已调整");
                        reload();
                    });
                } catch (Exception e) { h.ui(() -> h.toastErr(e)); }
            });
        }), k.fullTop(6));
        h.showSheet("库存调整", "调整会写入出入库流水台账", c);
    }

    // ==================== 调拨 ====================

    private void transferDetail(final long id) {
        LinearLayout c = k.col();
        c.addView(k.loadingRow("加载中…"));
        h.showSheet("调拨单", "单号 #" + id, c);
        h.bg(() -> {
            JSONObject o = null; String err = null;
            try { o = Api.get(h, "/api/transfers/" + id); } catch (Exception e) { err = e.getMessage(); }
            final JSONObject oo = o; final String ee = err;
            h.ui(() -> {
                LinearLayout c2 = k.col();
                if (ee != null) { c2.addView(k.txt(ee, Kit.T_SM, th.DANGER)); }
                else if (oo != null) {
                    String st = Mob.str(oo, "status");
                    LinearLayout head = k.card();
                    head.addView(Mob.line(k, th, "单号", Mob.str(oo, "code"), th.TXT));
                    head.addView(Mob.line(k, th, "调出仓", name(oo.optLong("from_wh")), th.SUB));
                    head.addView(Mob.line(k, th, "调入仓", name(oo.optLong("to_wh")), th.SUB));
                    head.addView(Mob.line(k, th, "状态", Mob.docText(st), Mob.docColor(th, st)));
                    head.addView(Mob.line(k, th, "备注", Mob.dash(Mob.str(oo, "note")), th.SUB));
                    c2.addView(head, k.full(12));

                    c2.addView(k.strong("调拨明细", Kit.T_CAP, th.SUB), k.full(8));
                    JSONArray items = Mob.arr(oo, "items");
                    LinearLayout list = k.card();
                    for (int i = 0; i < items.length(); i++) {
                        JSONObject it = items.optJSONObject(i);
                        if (it == null) continue;
                        if (i > 0) list.addView(k.divider());
                        list.addView(k.listRow(Ico.BOX, th.ACC, Mob.str(it, "product_name"),
                            "商品 #" + it.optLong("product_id"), "×" + it.optInt("qty"), null));
                    }
                    if (items.length() == 0) list.addView(k.txt("无明细", Kit.T_CAP, th.DIM));
                    c2.addView(list, k.full(12));

                    if ("draft".equals(st)) {
                        c2.addView(k.primaryBtn("确认出库", () -> transferAct(id, "confirm")), k.fullTop(6));
                    }
                    if (!"cancelled".equals(st) && !"confirmed".equals(st)) {
                        TextView v = k.ghostBtn("取消调拨单", () -> transferAct(id, "cancel"));
                        v.setTextColor(th.DANGER);
                        c2.addView(v, k.fullTop(10));
                    }
                }
                if (h.overlay().getVisibility() == View.VISIBLE) h.showSheet("调拨单", Mob.dash(Mob.str(oo, "code")), c2);
            });
        });
    }

    private void transferAct(final long id, final String act) {
        h.hideSheet();
        h.bg(() -> {
            try {
                // v3.99：确认调拨的「件未随货迁仓」在回执 warnings / serials.shortage 里，
                // 以前 postNoBody 直接丢回执 ⇒ 界面只说「已确认」，件其实留在源仓
                final String warn = Api.receiptWarn(Api.postNoBody(h, "/api/transfers/" + id + "/" + act));
                h.ui(() -> {
                    if (warn != null) h.toast(warn);
                    else h.toast("confirm".equals(act) ? "调拨已确认，库存已移库" : "调拨单已取消");
                    reload();
                });
            } catch (Exception e) { h.ui(() -> h.toastErr(e)); }
        });
    }

    /** 新建调拨：调出仓 → 调入仓 → 商品 → 数量 */
    private void newTransferSheet() {
        final LinearLayout c = k.col();
        final long[] from = {0}, to = {0}, pid = {0};
        final String[] pname = {""};

        final TextView fromBtn = k.ghostBtn("① 选择调出仓", null);
        k.tap(fromBtn, Kit.R_CTRL, () -> h.pickEntity("选择调出仓", "/api/warehouses", "name", "location",
            0, false, null, (id, nm) -> { from[0] = id; fromBtn.setText("① 调出仓：" + nm); }));
        c.addView(fromBtn, k.full(9));

        final TextView toBtn = k.ghostBtn("② 选择调入仓", null);
        k.tap(toBtn, Kit.R_CTRL, () -> h.pickEntity("选择调入仓", "/api/warehouses", "name", "location",
            0, false, null, (id, nm) -> { to[0] = id; toBtn.setText("② 调入仓：" + nm); }));
        c.addView(toBtn, k.full(9));

        final TextView pBtn = k.ghostBtn("③ 选择商品", null);
        k.tap(pBtn, Kit.R_CTRL, () -> h.pickEntity("选择商品", "/api/products?pageSize=100", "name", "sku",
            0, false, null, (id, nm) -> { pid[0] = id; pname[0] = nm; pBtn.setText("③ 商品：" + nm); }));
        c.addView(pBtn, k.full(9));

        final EditText qty = k.field("④ 调拨数量，如 10");
        qty.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        c.addView(qty, k.full(9));
        final EditText note = k.field("备注（可选）");
        c.addView(note, k.full(9));

        c.addView(k.primaryBtn("创建调拨单", () -> {
            if (from[0] == 0 || to[0] == 0) { h.toast("请选择调出 / 调入仓"); return; }
            if (from[0] == to[0]) { h.toast("调出仓与调入仓不能相同"); return; }
            if (pid[0] == 0) { h.toast("请选择商品"); return; }
            double n;
            try { n = Double.parseDouble(qty.getText().toString().trim()); } catch (Exception e) { h.toast("数量不正确"); return; }
            if (n <= 0) { h.toast("数量必须大于 0"); return; }
            JSONObject it = new JSONObject();
            JSONObject b = new JSONObject();
            try {
                it.put("product_id", pid[0]);
                it.put("qty", n);
                JSONArray arr = new JSONArray();
                arr.put(it);
                b.put("from_wh", from[0]);
                b.put("to_wh", to[0]);
                b.put("note", note.getText().toString().trim());
                b.put("items", arr);
            } catch (Exception ignore) { }
            h.hideSheet();
            h.bg(() -> {
                try {
                    Api.post(h, "/api/transfers", b);
                    h.ui(() -> { h.toast("调拨单已创建，待确认"); tab = 1; renderTabs(); reload(); });
                } catch (Exception e) { h.ui(() -> h.toastErr(e)); }
            });
        }), k.fullTop(14));
        c.addView(k.txt("创建后状态为「待确认」，确认后才会真正移库，与网页端口径一致。", Kit.T_MICRO, th.DIM), k.fullTop(10));

        h.showSheet("新建调拨", "跨仓移库 · 四步完成", c);
    }

    // ==================== 盘点 ====================

    private void takeDetail(final long id) {
        LinearLayout c = k.col();
        c.addView(k.loadingRow("加载中…"));
        h.showSheet("盘点单", "#" + id, c);
        h.bg(() -> {
            JSONObject o = null; String err = null;
            try { o = Api.get(h, "/api/stocktakes/" + id); } catch (Exception e) { err = e.getMessage(); }
            final JSONObject oo = o; final String ee = err;
            h.ui(() -> {
                LinearLayout c2 = k.col();
                final JSONArray[] itemsBox = { oo != null ? Mob.arr(oo, "items") : new JSONArray() };
                if (ee != null) {
                    c2.addView(k.txt(ee, Kit.T_SM, th.DANGER));
                } else if (oo != null) {
                    String st = Mob.str(oo, "status");
                    LinearLayout head = k.card();
                    head.addView(Mob.line(k, th, "单号", Mob.str(oo, "code"), th.TXT));
                    head.addView(Mob.line(k, th, "仓库", Mob.dash(Mob.str(oo, "warehouse_name")), th.SUB));
                    head.addView(Mob.line(k, th, "状态", Mob.takeText(st), Mob.takeColor(th, st)));
                    head.addView(Mob.line(k, th, "盘点人", Mob.dash(Mob.str(oo, "operator_name")), th.SUB));
                    c2.addView(head, k.full(12));

                    c2.addView(k.strong("盘点明细（点行录入实盘数）", Kit.T_CAP, th.SUB), k.full(8));
                    LinearLayout list = k.card();
                    boolean locked = "completed".equals(st) || "cancelled".equals(st);
                    for (int i = 0; i < itemsBox[0].length(); i++) {
                        final JSONObject it = itemsBox[0].optJSONObject(i);
                        if (it == null) continue;
                        if (i > 0) list.addView(k.divider());
                        int exp = Mob.intg(it, "expected_qty");
                        boolean counted = !it.isNull("counted_qty");
                        int cnt = Mob.intg(it, "counted_qty");
                        int diff = counted ? cnt - exp : 0;
                        String right = locked ? (counted ? String.valueOf(cnt) : "—")
                            : (counted ? cnt + " / " + exp : "录入");
                        LinearLayout row = k.listRow(Ico.BOX, counted && diff != 0 ? th.DANGER : th.ACC,
                            Mob.str(it, "product_name"),
                            "账面 " + exp + " " + Mob.dash(Mob.str(it, "unit"))
                                + (counted && diff != 0 ? " · 差异 " + (diff > 0 ? "+" : "") + diff : ""),
                            right, null);
                        if (!locked) k.tap(row, Kit.R_CTRL, () -> countSheet(id, it));
                        list.addView(row);
                    }
                    if (itemsBox[0].length() == 0) list.addView(k.txt("无明细", Kit.T_CAP, th.DIM));
                    c2.addView(list, k.full(12));

                    if ("counting".equals(st)) {
                        c2.addView(k.primaryBtn("提交复核", () -> takeAct(id, "submit", "已提交复核")), k.fullTop(6));
                    }
                    if ("reviewing".equals(st)) {
                        c2.addView(k.primaryBtn("复核过账", () -> takeAct(id, "complete", "已过账，库存已按实盘调整")), k.fullTop(6));
                    }
                    if (!locked) {
                        TextView v = k.ghostBtn("取消盘点单", () -> takeAct(id, "cancel", "盘点单已取消"));
                        v.setTextColor(th.DANGER);
                        c2.addView(v, k.fullTop(10));
                    }
                }
                if (h.overlay().getVisibility() == View.VISIBLE) h.showSheet("盘点单", Mob.dash(Mob.str(oo, "code")), c2, code -> locateItem(id, itemsBox[0], code));
            });
        });
    }

    /** EDA51 硬件扫码：盘点详情浮层内按条码定位盘点行 → 自动打开该行录入 */
    private void locateItem(final long takeId, final JSONArray items, final String code) {
        h.bg(() -> {
            JSONObject p = null; String err = null;
            try {
                p = Api.get(h, "/api/products/by-code?code=" + android.net.Uri.encode(code)).optJSONObject("product");
            } catch (Exception e) { err = e.getMessage(); }
            final JSONObject pp = p; final String ee = err;
            h.ui(() -> {
                if (ee != null) { h.toast("盘点定位失败：" + ee); h.vibrate(false); return; }
                if (pp == null) { h.toast("未找到编码 " + code); h.vibrate(false); return; }
                long pid = pp.optLong("id");
                JSONObject hit = null;
                for (int i = 0; i < items.length(); i++) {
                    JSONObject it = items.optJSONObject(i);
                    if (it != null && it.optLong("product_id") == pid) { hit = it; break; }
                }
                if (hit == null) { h.toast("盘点单无此商品：" + pp.optString("name")); h.vibrate(false); return; }
                h.vibrate(true);
                countSheet(takeId, hit);
            });
        });
    }

    private void countSheet(final long takeId, final JSONObject it) {
        final LinearLayout c = k.col();
        c.addView(k.txt(Mob.str(it, "product_name") + "　账面 " + Mob.intg(it, "expected_qty")
            + " " + Mob.dash(Mob.str(it, "unit")), Kit.T_CAP, th.SUB), k.full(12));
        final EditText cnt = k.field("实盘数量，如 18");
        cnt.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        if (!it.isNull("counted_qty")) cnt.setText(String.valueOf(Mob.intg(it, "counted_qty")));
        c.addView(cnt, k.full(10));
        final EditText reason = k.field("差异原因（盘盈 / 盘亏时填），如 破损");
        if (!it.isNull("loss_reason")) reason.setText(Mob.str(it, "loss_reason"));
        c.addView(reason, k.full(10));
        c.addView(k.primaryBtn("保存实盘数", () -> saveCount(takeId, it, cnt, reason)), k.fullTop(14));
        h.showSheet("录入实盘数", "差异将计入盘盈盘亏", c, c2 -> {
            if (cnt.getText().toString().trim().isEmpty()) { h.toast("请先输入实盘数量或返回"); return; }
            saveCount(takeId, it, cnt, reason);
        });
    }

    /** 保存实盘数（按钮 / 硬件键「保存并继续」共用）：存盘后重开盘点详情等待下一个扫码 */
    private void saveCount(final long takeId, final JSONObject it, final EditText cnt, final EditText reason) {
        String v = cnt.getText().toString().trim();
        if (v.isEmpty()) { h.toast("请填写实盘数量"); return; }
        JSONObject b = new JSONObject();
        try {
            b.put("counted", Double.parseDouble(v));
            b.put("loss_reason", reason.getText().toString().trim());
        } catch (Exception e) { h.toast("数量格式不正确"); return; }
        h.hideSheet();
        h.bg(() -> {
            try {
                Api.put(h, "/api/stocktakes/" + takeId + "/items/" + it.optLong("id"), b);
                h.ui(() -> { h.toast("已保存"); takeDetail(takeId); });
            } catch (Exception e) { h.ui(() -> h.toastErr(e)); }
        });
    }

    private void takeAct(final long id, final String act, final String okMsg) {
        if ("complete".equals(act)) {
            h.hideSheet();
            h.bg(() -> {
                try {
                    JSONObject b = new JSONObject();
                    b.put("reviewer", h.userEmail);
                    // v3.99：过账回执里的「件未回写」告警必须让人看见（v3.97 起后端会回）
                    final String warn = Api.receiptWarn(Api.post(h, "/api/stocktakes/" + id + "/" + act, b));
                    h.ui(() -> { if (warn != null) h.toast(warn); else h.toast(okMsg); reload(); });
                } catch (Exception e) { h.ui(() -> h.toastErr(e)); }
            });
            return;
        }
        h.hideSheet();
        h.bg(() -> {
            try {
                final String warn = Api.receiptWarn(Api.postNoBody(h, "/api/stocktakes/" + id + "/" + act));
                h.ui(() -> { if (warn != null) h.toast(warn); else h.toast(okMsg); reload(); });
            } catch (Exception e) { h.ui(() -> h.toastErr(e)); }
        });
    }

    // ==================== 顶部动作 ====================

    /** 供页面顶栏调用的快捷动作（新建调拨 / 新建盘点） */
    public static void quickAction(final MainActivity h, final String kind) {
        ScreenInventory s = new ScreenInventory(h);
        if ("transfer".equals(kind)) { s.newTransferSheet(); return; }
        s.newTakeSheet();
    }

    private void newTakeSheet() {
        LinearLayout c = k.col();
        final long[] wid = {whId > 0 ? whId : (whs.isEmpty() ? 0 : whs.get(0).optLong("id"))};
        c.addView(Mob.line(k, th, "盘点仓库", name(wid[0]), th.TXT), k.full(6));
        final TextView whBtn = k.ghostBtn("切换盘点仓库：" + name(wid[0]), null);
        k.tap(whBtn, Kit.R_CTRL, () -> h.pickEntity("选择盘点仓库", "/api/warehouses", "name", "location",
            wid[0], false, null, (id, nm) -> { wid[0] = id; whBtn.setText("切换盘点仓库：" + nm); }));
        c.addView(whBtn, k.full(12));
        final EditText op = k.field("盘点人（可选）");
        c.addView(op, k.full(10));
        c.addView(k.primaryBtn("创建盘点单", () -> {
            if (wid[0] == 0) { h.toast("请选择仓库"); return; }
            JSONObject b = new JSONObject();
            try {
                JSONArray a = new JSONArray();
                a.put(wid[0]);
                b.put("warehouse_ids", a);
                b.put("kind", "full");
                b.put("operator_name", op.getText().toString().trim());
            } catch (Exception ignore) { }
            h.hideSheet();
            h.bg(() -> {
                try {
                    JSONObject r = Api.post(h, "/api/stocktakes", b);
                    final int cnt = r.optInt("itemCount", 0);
                    h.ui(() -> { h.toast("盘点单已创建，共 " + cnt + " 项待盘"); tab = 2; renderTabs(); reload(); });
                } catch (Exception e) { h.ui(() -> h.toastErr(e)); }
            });
        }), k.fullTop(14));
        c.addView(k.txt("全盘会按当前库存生成明细，录入实盘数后提交复核、过账调整库存。", Kit.T_MICRO, th.DIM), k.fullTop(10));
        h.showSheet("新建盘点", "账实核对", c);
    }
}
