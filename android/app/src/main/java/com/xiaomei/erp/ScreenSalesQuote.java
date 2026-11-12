package com.xiaomei.erp;

import android.app.DatePickerDialog;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.widget.DatePicker;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * 销售报价单屏（v3.113 · 安卓端补齐 Web 销售报价单）
 *
 * 对齐网页端「销售报价」模块：列表 / 新建编辑 / 有效期 / 选客户自动套客户价 / 一键转销售单 / 删除。
 * 后端 /api/sales-quotes 已就绪（v3.113），本屏只做端上呈现与交互，价格口径与 Web 同源：
 *   选客户后拉「客户档价 + 客户专属价」自动回填未手填的明细行（专属价优先）。
 * 转销售单只生成草稿由销售模块确认出库，转后锁定（不可再改 / 删 / 重复转）。
 */
public class ScreenSalesQuote {

    private final MainActivity h;
    private final Kit k;
    private final XTheme th;

    private LinearLayout listBox;
    private EditText searchEt;
    private String kw = "";
    private final List<JSONObject> rows = new ArrayList<>();
    private boolean loading = false;

    // —— 表单暂存 ——
    private long formId = 0;            // 0=新建
    private long custId = 0;
    private String custName = "";
    private long whId = 0;
    private String whName = "";
    private String validUntil = "";     // yyyy-MM-dd
    private String note = "";
    private final List<JSONObject> items = new ArrayList<>();
    private final Map<Long, Double> custPrice = new HashMap<>(); // product_id -> 客户生效价
    private long priceSeq = 0;

    public static View build(MainActivity h) {
        return new ScreenSalesQuote(h).assemble();
    }

    private ScreenSalesQuote(MainActivity host) {
        h = host; k = host.k; th = host.th;
    }

    private View assemble() {
        LinearLayout page = k.page();
        page.setPadding(k.dp(16), k.dp(10), k.dp(16), k.dp(96));

        LinearLayout bar = k.row();
        bar.setGravity(Gravity.CENTER_VERTICAL);
        searchEt = k.field("搜索单号 / 客户");
        searchEt.setSingleLine(true);
        searchEt.setOnEditorActionListener((v, a, e) -> { kw = searchEt.getText().toString().trim(); load(); return true; });
        bar.addView(searchEt, new LinearLayout.LayoutParams(0, -2, 1f));
        View go = k.iconBtn("搜索", Ico.SEARCH, () -> { kw = searchEt.getText().toString().trim(); load(); });
        LinearLayout.LayoutParams gp = new LinearLayout.LayoutParams(-2, -2);
        gp.leftMargin = k.dp(8);
        bar.addView(go, gp);
        page.addView(bar, k.full(10));

        LinearLayout addRow = k.row();
        addRow.addView(k.primaryBtn("＋ 新建报价单", () -> openForm(null)),
            new LinearLayout.LayoutParams(0, -2, 1f));
        page.addView(addRow, k.fullTop(10));

        listBox = k.col();
        page.addView(listBox, k.fullTop(8));

        load();

        h.setRefresh(() -> load());
        return k.scroll(page);
    }

    // ==================== 列表加载 ====================

    private void load() {
        if (loading) return;
        loading = true;
        h.bg(() -> {
            JSONArray data = null;
            try {
                String url = "/api/sales-quotes?page=1&page_size=50";
                if (!kw.isEmpty()) url += "&kw=" + java.net.URLEncoder.encode(kw, "UTF-8");
                JSONObject o = Api.get(h, url);
                data = o == null ? null : o.optJSONArray("rows");
            } catch (Exception ignore) { }
            final JSONArray rs = data;
            h.ui(() -> {
                loading = false;
                rows.clear();
                if (rs != null) for (int i = 0; i < rs.length(); i++) {
                    JSONObject o = rs.optJSONObject(i);
                    if (o != null) rows.add(o);
                }
                render();
            });
        });
    }

    private void render() {
        listBox.removeAllViews();
        if (rows.isEmpty()) {
            listBox.addView(k.emptyState(null, "暂无报价单", "点「新建报价单」给客户出一份报价", "新建报价单", () -> openForm(null)), k.full(10));
            return;
        }
        for (int i = 0; i < rows.size(); i++) {
            listBox.addView(quoteCard(rows.get(i)), k.full(10));
            if (i < rows.size() - 1) listBox.addView(k.divider(), k.fullTop(8));
        }
    }

    private static String statusLabel(String s) {
        if ("draft".equals(s)) return "草稿";
        if ("sent".equals(s)) return "已发客户";
        if ("converted".equals(s)) return "已转销售单";
        if ("void".equals(s)) return "已作废";
        return s == null ? "草稿" : s;
    }

    private View quoteCard(final JSONObject q) {
        final long id = q.optLong("id");
        final String code = q.optString("code", "");
        final String cust = q.optString("customer_name", "散客");
        final double total = q.optDouble("total", 0);
        final String status = q.optString("status", "draft");
        final String valid = q.optString("valid_until", "");

        LinearLayout card = k.card();
        card.setPadding(k.dp(12), k.dp(10), k.dp(12), k.dp(10));

        LinearLayout hd = k.row();
        hd.addView(k.strong(code, Kit.T_H3, th.TXT), new LinearLayout.LayoutParams(0, -2, 1f));
        hd.addView(k.tag(statusLabel(status), "converted".equals(status) ? th.OK : th.ACC));
        card.addView(hd, k.full(6));

        card.addView(k.txt(cust, Kit.T_SM, th.SUB), k.fullTop(4));
        LinearLayout amtRow = k.row();
        amtRow.addView(k.txt("合计 ", Kit.T_SM, th.DIM));
        amtRow.addView(k.num(k.money(total), 18f, th.ACC, true));
        card.addView(amtRow, k.fullTop(6));
        if (!valid.isEmpty()) {
            card.addView(k.txt("有效期至 " + valid, Kit.T_MICRO, th.DIM), k.fullTop(3));
        }

        LinearLayout btns = k.row();
        btns.setPadding(0, k.dp(10), 0, 0);
        final boolean converted = "converted".equals(status);
        TextView edit = k.ghostBtn(converted ? "查看" : "编辑", () -> openForm(q));
        btns.addView(edit, new LinearLayout.LayoutParams(0, -2, 1f));
        if (!converted) {
            TextView conv = k.ghostBtn("转销售单", () -> confirmConvert(id, code));
            LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(0, -2, 1f);
            cp.leftMargin = k.dp(8);
            btns.addView(conv, cp);
            TextView del = k.ghostBtn("删除", () -> confirmDelete(id, code));
            LinearLayout.LayoutParams dp = new LinearLayout.LayoutParams(0, -2, 1f);
            dp.leftMargin = k.dp(8);
            btns.addView(del, dp);
        }
        card.addView(btns);
        return card;
    }

    // ==================== 新建 / 编辑表单 ====================

    private void openForm(final JSONObject existing) {
        formId = 0; custId = 0; custName = ""; whId = 0; whName = "";
        validUntil = ""; note = ""; items.clear(); custPrice.clear();
        if (existing != null) {
            formId = existing.optLong("id");
            custId = existing.optLong("customer_id");
            custName = existing.optString("customer_name", "");
            whId = existing.optLong("warehouse_id");
            whName = existing.optString("warehouse_name", "");
            validUntil = existing.optString("valid_until", "");
            note = existing.optString("note", "");
            JSONArray it = existing.optJSONArray("items");
            if (it != null) for (int i = 0; i < it.length(); i++) {
                JSONObject o = it.optJSONObject(i);
                if (o != null) items.add(o);
            }
            if (custId > 0) loadCustomerPriceMap(custId);
        } else {
            // 默认有效期 +30 天
            Calendar c = Calendar.getInstance();
            c.add(Calendar.DAY_OF_MONTH, 30);
            validUntil = fmt(c.getTime());
        }
        buildFormSheet();
    }

    private void buildFormSheet() {
        LinearLayout c = k.col();

        LinearLayout info = k.card();
        info.addView(pickRow("客户", custName.isEmpty() ? "必选（可为散客）" : custName,
            () -> h.pickEntity("选择客户", "/api/customers", "name", "phone", custId, true, "散客 / 不记名",
                (id, name) -> { custId = id; custName = name; if (id > 0) loadCustomerPriceMap(id); buildFormSheet(); })));
        info.addView(k.divider());
        info.addView(pickRow("仓库 / 网点", whName.isEmpty() ? "选填" : whName,
            () -> h.pickEntity("选择仓库", "/api/warehouses", "name", "location", whId, false, null,
                (id, name) -> { whId = id; whName = name; buildFormSheet(); })));
        info.addView(k.divider());
        info.addView(k.txt("有效期（点选日期）", Kit.T_CAP, th.DIM), k.full(6));
        final EditText dateEt = k.field("yyyy-MM-dd");
        dateEt.setText(validUntil);
        dateEt.setFocusable(false);
        dateEt.setOnClickListener(v -> openDatePicker(dateEt));
        info.addView(dateEt, k.full(8));
        info.addView(k.divider());
        info.addView(k.txt("备注（选填）", Kit.T_CAP, th.DIM), k.full(6));
        final EditText noteEt = k.field("如：含运费，工地自提");
        noteEt.setText(note);
        info.addView(noteEt, k.full(8));
        c.addView(info, k.full(10));

        c.addView(k.txt("明细（选客户后自动套客户价）", Kit.T_CAP, th.DIM), k.fullTop(10));
        final LinearLayout itemsBox = k.col();
        c.addView(itemsBox, k.full(0));
        renderFormItems(itemsBox);

        LinearLayout addRow = k.row();
        addRow.addView(k.ghostBtn("＋ 添加商品", () -> pickProduct(itemsBox)),
            new LinearLayout.LayoutParams(0, -2, 1f));
        c.addView(addRow, k.fullTop(8));

        final boolean converted = formId > 0; // 编辑态；converted 由列表入口约束（已转单只查看，不进此表单）
        c.addView(k.primaryBtn(formId > 0 ? "保存修改" : "保存报价单", () -> save(dateEt, noteEt)), k.fullTop(8));
        c.addView(k.ghostBtn("取消", h::hideSheet), k.fullTop(8));

        h.showSheet(formId > 0 ? "编辑报价单" : "新建报价单", null, c);
    }

    private void renderFormItems(final LinearLayout box) {
        box.removeAllViews();
        double total = 0;
        for (int i = 0; i < items.size(); i++) {
            final JSONObject it = items.get(i);
            final long pid = it.optLong("product_id");
            final String pname = it.optString("product_name", String.valueOf(pid));
            final double qty = it.optDouble("qty", 1);
            final double price = it.optDouble("price", 0);

            LinearLayout ic = k.card();
            ic.setPadding(k.dp(10), k.dp(8), k.dp(10), k.dp(8));
            LinearLayout ih = k.row();
            ih.addView(k.strong(pname, Kit.T_SM, th.TXT), new LinearLayout.LayoutParams(0, -2, 1f));
            ih.addView(k.txt(k.money(price * qty), Kit.T_SM, th.ACC));
            ic.addView(ih, k.full(4));

            LinearLayout ed = k.row();
            final EditText qe = k.field("数量");
            qe.setText(trimNum(qty));
            qe.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
            qe.addTextChangedListener(new android.text.TextWatcher() {
                public void beforeTextChanged(CharSequence s, int a, int b, int c) { }
                public void onTextChanged(CharSequence s, int a, int b, int c) { }
                public void afterTextChanged(android.text.Editable e) {
                    try { it.put("qty", Double.parseDouble(e.toString().trim().isEmpty() ? "0" : e.toString().trim())); } catch (Exception ignore) { }
                }
            });
            ed.addView(qe, new LinearLayout.LayoutParams(0, -2, 1f));
            final EditText pe = k.field("单价");
            pe.setText(trimNum(price));
            pe.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
            pe.addTextChangedListener(new android.text.TextWatcher() {
                public void beforeTextChanged(CharSequence s, int a, int b, int c) { }
                public void onTextChanged(CharSequence s, int a, int b, int c) { }
                public void afterTextChanged(android.text.Editable e) {
                    try {
                        double v = Double.parseDouble(e.toString().trim().isEmpty() ? "0" : e.toString().trim());
                        it.put("price", v);
                        it.put("auto_price", false); // 手填价不再被客户价覆盖
                    } catch (Exception ignore) { }
                }
            });
            LinearLayout.LayoutParams pp = new LinearLayout.LayoutParams(0, -2, 1f);
            pp.leftMargin = k.dp(8);
            ed.addView(pe, pp);
            ic.addView(ed, k.fullTop(6));
            box.addView(ic, k.full(0));
            if (i < items.size() - 1) box.addView(k.divider(), k.fullTop(6));
            total += price * qty;
        }
        if (items.isEmpty()) {
            box.addView(k.txt("尚未添加商品", Kit.T_MICRO, th.DIM), k.fullTop(6));
        } else {
            box.addView(k.txt("合计 " + k.money(total), Kit.T_CAP, th.ACC), k.fullTop(8));
        }
    }

    private void pickProduct(final LinearLayout itemsBox) {
        h.pickEntity("选择商品", "/api/products?pageSize=200", "name", "sku", 0, false, null,
            (id, name) -> {
                if (id <= 0) return;
                JSONObject it = new JSONObject();
                try {
                    it.put("product_id", id);
                    it.put("product_name", name);
                    it.put("qty", 1.0);
                    Double cp = custPrice.get(id);
                    it.put("price", cp != null && cp > 0 ? cp : 0);
                    it.put("auto_price", true);
                } catch (Exception ignore) { }
                items.add(it);
                renderFormItems(itemsBox);
            });
    }

    private void openDatePicker(final EditText dateEt) {
        Calendar cur = Calendar.getInstance();
        try {
            Date d = new SimpleDateFormat("yyyy-MM-dd", Locale.US).parse(validUntil);
            if (d != null) cur.setTime(d);
        } catch (Exception ignore) { }
        DatePickerDialog dlg = new DatePickerDialog(h, (DatePicker view, int y, int m, int d) -> {
            Calendar sel = Calendar.getInstance();
            sel.set(y, m, d);
            validUntil = fmt(sel.getTime());
            dateEt.setText(validUntil);
        }, cur.get(Calendar.YEAR), cur.get(Calendar.MONTH), cur.get(Calendar.DAY_OF_MONTH));
        dlg.show();
    }

    // ==================== 客户价目（与 ScreenOrder 同源） ====================

    private void loadCustomerPriceMap(final long cid) {
        final long seq = ++priceSeq;
        custPrice.clear();
        h.bg(() -> {
            final Map<Long, Double> m = new HashMap<>();
            try {
                JSONObject c = Api.get(h, "/api/customers/" + cid);
                JSONObject pm = c == null ? null : c.optJSONObject("prices");
                JSONObject mp = pm == null ? null : pm.optJSONObject("map");
                if (mp != null) {
                    java.util.Iterator<String> it = mp.keys();
                    while (it.hasNext()) {
                        String key = it.next();
                        try { m.put(Long.valueOf(key), mp.optDouble(key)); } catch (NumberFormatException ignore) { }
                    }
                }
            } catch (Exception ignore) { }
            try {
                JSONObject cp = Api.get(h, "/api/customer-prices/by-customer?customer_id=" + cid);
                JSONArray rows = cp == null ? null : cp.optJSONArray("rows");
                for (int i = 0; rows != null && i < rows.length(); i++) {
                    JSONObject o = rows.optJSONObject(i);
                    if (o != null) m.put(o.optLong("product_id"), o.optDouble("price"));
                }
            } catch (Exception ignore) { }
            final Map<Long, Double> fm = m;
            h.ui(() -> {
                if (seq != priceSeq || custId != cid) return;
                custPrice.clear();
                custPrice.putAll(fm);
                // 仅回填仍为自动价的明细行
                for (JSONObject it : items) {
                    if (!it.optBoolean("auto_price", true)) continue;
                    Double v = custPrice.get(it.optLong("product_id"));
                    if (v != null && v > 0) try { it.put("price", v); } catch (Exception ignore) { }
                }
            });
        });
    }

    // ==================== 保存 / 转单 / 删除 ====================

    private void save(final EditText dateEt, final EditText noteEt) {
        if (items.isEmpty()) { h.toast("请至少添加一项明细"); return; }
        validUntil = dateEt.getText().toString().trim();
        note = noteEt.getText().toString().trim();
        h.bg(() -> {
            Exception err = null;
            long newId = formId;
            try {
                JSONArray arr = new JSONArray();
                for (JSONObject it : items) {
                    JSONObject o = new JSONObject();
                    o.put("product_id", it.optLong("product_id"));
                    o.put("qty", it.optDouble("qty", 1));
                    o.put("price", it.optDouble("price", 0));
                    String in = it.optString("note", "");
                    if (!in.isEmpty()) o.put("note", in);
                    arr.put(o);
                }
                JSONObject body = new JSONObject();
                if (custId > 0) body.put("customer_id", custId);
                if (whId > 0) body.put("warehouse_id", whId);
                body.put("valid_until", validUntil);
                body.put("note", note);
                body.put("items", arr);
                if (formId > 0) {
                    Api.put(h, "/api/sales-quotes/" + formId, body);
                } else {
                    JSONObject r = Api.post(h, "/api/sales-quotes", body);
                    if (r != null) newId = r.optLong("id", formId);
                }
            } catch (Exception e) { err = e; }
            final Exception e2 = err;
            final long fid = newId;
            h.ui(() -> {
                if (e2 != null) { h.toastErr(e2); return; }
                h.toast(formId > 0 ? "已保存" : "已创建报价单");
                h.hideSheet();
                formId = fid;
                load();
            });
        });
    }

    private void confirmConvert(final long id, final String code) {
        LinearLayout c = k.col();
        c.addView(k.txt("将「" + code + "」转为销售单草稿，由销售模块确认出库。\n转单后报价单锁定，不可再修改或删除。",
            Kit.T_CAP, th.SUB), k.full(10));
        TextView go = k.primaryBtn("确认转销售单", () -> doConvert(id, code));
        go.setTextColor(k.onAccent());
        c.addView(go, k.fullTop(8));
        c.addView(k.ghostBtn("取消", h::hideSheet), k.fullTop(8));
        h.showSheet("转销售单", null, c);
    }

    private void doConvert(final long id, final String code) {
        h.bg(() -> {
            Exception err = null;
            long saleId = 0;
            try {
                JSONObject r = Api.post(h, "/api/sales-quotes/" + id + "/convert", new JSONObject());
                if (r != null) saleId = r.optLong("sale_id", 0);
            } catch (Exception e) { err = e; }
            final Exception e2 = err;
            final long sid = saleId;
            h.ui(() -> {
                if (e2 != null) { h.toastErr(e2); return; }
                h.toast(sid > 0 ? "已转销售单 #" + sid : "已转销售单");
                h.hideSheet();
                load();
            });
        });
    }

    private void confirmDelete(final long id, final String code) {
        LinearLayout c = k.col();
        c.addView(k.txt("删除「" + code + "」后不可恢复。", Kit.T_CAP, th.SUB), k.full(10));
        TextView go = k.primaryBtn("确认删除", () -> doDelete(id));
        go.setTextColor(k.onAccent());
        c.addView(go, k.fullTop(8));
        c.addView(k.ghostBtn("取消", h::hideSheet), k.fullTop(8));
        h.showSheet("删除报价单", null, c);
    }

    private void doDelete(final long id) {
        h.bg(() -> {
            Exception err = null;
            try { Api.del(h, "/api/sales-quotes?id=" + id); }
            catch (Exception e) { err = e; }
            final Exception e2 = err;
            h.ui(() -> {
                if (e2 != null) { h.toastErr(e2); return; }
                h.toast("已删除");
                h.hideSheet();
                load();
            });
        });
    }

    // ==================== 工具 ====================

    private LinearLayout pickRow(String label, String value, Runnable onClick) {
        LinearLayout r = k.row();
        r.setPadding(0, k.dp(10), 0, k.dp(10));
        android.widget.TextView l = k.txt(label, Kit.T_MICRO, th.DIM);
        r.addView(l, new LinearLayout.LayoutParams(0, -2, 1f));
        r.addView(k.txt(value, Kit.T_SM, th.TXT), new LinearLayout.LayoutParams(0, -2, 1f));
        k.tap(r, Kit.R_CTRL, onClick);
        return r;
    }

    private static String trimNum(double v) {
        if (v == (long) v) return String.valueOf((long) v);
        return String.valueOf(v);
    }

    private static String fmt(Date d) {
        return new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(d);
    }
}
