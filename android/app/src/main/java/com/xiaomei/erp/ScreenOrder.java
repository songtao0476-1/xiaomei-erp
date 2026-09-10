package com.xiaomei.erp;

import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * 开单页 · 移动销售开单
 *
 * 三条设计改进：
 *   ① 单头用「步骤化」卡片（① 仓库 → ② 客户 → ③ 备注），必填项高亮提示，减少漏填；
 *   ② 明细行点击即可改价改量，而不是只能加减数量；
 *   ③ 底栏结算金额吸底常驻，任何时候都能看到合计与提交按钮。
 * 草稿挂在 Activity 上，切页不丢单。
 */
public class ScreenOrder {

    private final MainActivity h;
    private final Kit k;
    private final XTheme th;

    private LinearLayout linesBox, footBar;
    private TextView totalTv, submitBtn, countTv;

    public static View build(MainActivity h) {
        return new ScreenOrder(h).assemble();
    }

    private ScreenOrder(MainActivity host) { h = host; k = host.k; th = host.th; }

    private View assemble() {
        LinearLayout col = k.page();
        col.setPadding(k.dp(16), k.dp(12), k.dp(16), k.dp(14));

        // ==================== 单头 ====================
        LinearLayout head = k.card();
        LinearLayout hd = k.row();
        hd.addView(k.strong("单据信息", Kit.T_H3, th.TXT), new LinearLayout.LayoutParams(0, -2, 1f));
        hd.addView(k.tag("销售出库", th.ACC));
        head.addView(hd, k.full(10));

        head.addView(pickRow(Ico.WAREHOUSE, "仓库 / 网点", h.draft.whId == 0 ? "必选，出库仓库" : h.draft.whName,
            h.draft.whId == 0, h::showWarehousePicker));
        head.addView(k.divider());
        head.addView(pickRow(Ico.USER, "客户", h.draft.custId == 0 ? "散客 / 不记名（可不填）" : h.draft.custName,
            false, h::showCustomerPicker));
        head.addView(k.divider());
        head.addView(pickRow(Ico.EDIT, "备注", h.draft.note.isEmpty() ? "选填：收货信息、约定等" : h.draft.note,
            false, this::editNote));
        col.addView(head, k.full(12));

        // ==================== 明细 ====================
        linesBox = k.col();
        col.addView(linesBox, k.full(12));

        // ==================== 添加商品 ====================
        LinearLayout addRow = k.row();
        addRow.addView(k.ghostBtn("＋ 添加商品", () -> productPicker(false)),
            new LinearLayout.LayoutParams(0, -2, 1f));
        LinearLayout.LayoutParams scp = new LinearLayout.LayoutParams(0, -2, 1f);
        scp.leftMargin = k.dp(9);
        addRow.addView(k.ghostBtn("扫码添加", () -> productPicker(true)), scp);
        col.addView(addRow, k.full(0));

        renderLines();

        // ==================== 吸底结算栏 ====================
        FrameLayout wrap = new FrameLayout(h);
        ScrollViewHolder holder = new ScrollViewHolder();
        holder.body = k.scroll(col);
        wrap.addView(holder.body, new ViewGroup.LayoutParams(-1, -1));

        footBar = k.col();
        footBar.setBackground(k.roundTop(20f, th.TOP));
        footBar.setPadding(k.dp(16), k.dp(12), k.dp(16), k.dp(12));

        View topLine = new View(h);
        topLine.setBackgroundColor(th.hairline());
        footBar.addView(topLine, new LinearLayout.LayoutParams(-1, Math.max(1, k.dp(1f))));

        LinearLayout fr = k.row();
        fr.setPadding(0, k.dp(10), 0, 0);
        LinearLayout fl = k.col();
        countTv = k.txt("明细 0 项", Kit.T_MICRO, th.DIM);
        fl.addView(countTv);
        LinearLayout amtRow = k.row();
        amtRow.addView(k.txt("合计 ", Kit.T_SM, th.SUB));
        totalTv = k.num("¥0.00", 22f, th.ACC, true);
        amtRow.addView(totalTv);
        fl.addView(amtRow);
        fr.addView(fl, new LinearLayout.LayoutParams(0, -2, 1f));

        submitBtn = k.primaryBtn("提交开单", this::submit);
        LinearLayout.LayoutParams sbp = new LinearLayout.LayoutParams(-2, -2);
        submitBtn.setPadding(k.dp(26), k.dp(14), k.dp(26), k.dp(14));
        fr.addView(submitBtn, sbp);
        footBar.addView(fr);

        FrameLayout.LayoutParams fp = new FrameLayout.LayoutParams(-1, -2);
        fp.gravity = Gravity.BOTTOM;
        // 底栏上方留一条分隔阴影，滚动内容在其下穿过
        View shadow = new View(h);
        shadow.setBackgroundColor(XTheme.alpha(th.LINE2, th.light ? 0.6f : 0.5f));
        FrameLayout.LayoutParams shp = new FrameLayout.LayoutParams(-1, Math.max(1, k.dp(1f)));
        shp.gravity = Gravity.BOTTOM;
        shp.bottomMargin = 0;
        footBar.setElevation(k.dp(8));
        wrap.addView(footBar, fp);

        h.setRefresh(null);
        return wrap;
    }

    /** 便于后续如需替换为 NestedScrollView */
    private static class ScrollViewHolder { View body; }

    private View pickRow(final String icon, String label, String value, boolean required, final Runnable onClick) {
        LinearLayout r = k.row();
        r.setPadding(0, k.dp(10), 0, k.dp(10));
        r.addView(IconView.badge(h, icon, required ? th.WARN : th.ACC, th.accSoft(), 32, 0.54f),
            new LinearLayout.LayoutParams(k.dp(32), k.dp(32)));
        LinearLayout mid = k.col();
        LinearLayout.LayoutParams mp = new LinearLayout.LayoutParams(0, -2, 1f);
        mp.leftMargin = k.dp(11);
        mid.addView(k.txt(label, Kit.T_MICRO, th.DIM));
        TextView v = k.strong(value, Kit.T_SM, required ? th.WARN : th.TXT);
        v.setPadding(0, k.dp(3), 0, 0);
        v.setSingleLine(true);
        v.setEllipsize(android.text.TextUtils.TruncateAt.END);
        mid.addView(v);
        r.addView(mid, mp);
        IconView chev = new IconView(h, Ico.CHEV_R, th.DIM, k.dp(15), 1.1f);
        r.addView(chev, new LinearLayout.LayoutParams(k.dp(15), k.dp(15)));
        k.tap(r, Kit.R_CTRL, onClick);
        return r;
    }

    // ==================== 明细渲染 ====================

    private void renderLines() {
        if (linesBox == null) return;
        linesBox.removeAllViews();

        LinearLayout hd = k.sectionHeader("明细商品" + (h.draft.lines.isEmpty() ? "" : "（" + h.draft.lines.size() + "）"));
        linesBox.addView(hd);

        if (h.draft.lines.isEmpty()) {
            linesBox.addView(k.emptyState(Ico.CART, "还没有商品",
                "点下方「添加商品」或「扫码添加」，把客户要的货加进来。", null, null));
        } else {
            for (int i = 0; i < h.draft.lines.size(); i++) {
                final int idx = i;
                linesBox.addView(lineCard(h.draft.lines.get(i), idx), k.full(9));
            }
        }
        updateFoot();
    }

    private View lineCard(final JSONObject ln, final int idx) {
        final boolean machine = ln.optInt("mm", 0) == 1;
        final double price = ln.optDouble("price", 0);
        final int qty = ln.optInt("qty", 1);
        double sub = price * qty;

        LinearLayout card = k.card();
        card.setPadding(k.dp(14), k.dp(12), k.dp(14), k.dp(12));

        LinearLayout top = k.row();
        LinearLayout left = k.col();
        TextView nm = k.strong((machine ? "整机 · " : "") + ln.optString("name"), Kit.T_SM, th.TXT);
        nm.setSingleLine(true);
        nm.setEllipsize(android.text.TextUtils.TruncateAt.END);
        left.addView(nm);
        TextView meta = k.txt(k.money(price) + " × " + qty + "　= " + k.money(sub), Kit.T_MICRO, th.DIM);
        meta.setPadding(0, k.dp(4), 0, 0);
        left.addView(meta);
        top.addView(left, new LinearLayout.LayoutParams(0, -2, 1f));

        TextView del = k.txt("✕", Kit.T_BODY, th.DIM);
        del.setPadding(k.dp(8), k.dp(4), k.dp(2), k.dp(4));
        k.tap(del, 8f, () -> { h.draft.lines.remove(idx); renderLines(); });
        top.addView(del);
        card.addView(top);

        LinearLayout ops = k.row();
        ops.setPadding(0, k.dp(10), 0, 0);
        if (!machine) {
            ops.addView(sqBtn("−", () -> bump(idx, -1)));
            TextView qv = k.num(String.valueOf(qty), Kit.T_H3, th.TXT, true);
            qv.setGravity(Gravity.CENTER);
            ops.addView(qv, new LinearLayout.LayoutParams(k.dp(46), -2));
            ops.addView(sqBtn("＋", () -> bump(idx, 1)));
        } else {
            TextView mv = k.tag("1 台（整机按台开单）", th.ACC);
            ops.addView(mv);
        }
        ops.addView(new View(h), new LinearLayout.LayoutParams(0, 1, 1f));
        TextView edit = k.strong("改价 / 改量", Kit.T_MICRO, th.ACC_HI);
        edit.setBackground(k.softPill(th.ACC));
        edit.setPadding(k.dp(11), k.dp(6), k.dp(11), k.dp(6));
        k.tap(edit, Kit.R_PILL, () -> editLine(idx));
        ops.addView(edit);
        card.addView(ops);

        return card;
    }

    private TextView sqBtn(String s, Runnable r) {
        TextView b = k.strong(s, 17f, th.TXT);
        b.setGravity(Gravity.CENTER);
        b.setBackground(k.roundStroke(9, th.PANEL2, th.hairline(), 1f));
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(k.dp(36), k.dp(36));
        p.rightMargin = k.dp(6);
        b.setLayoutParams(p);
        k.tap(b, 9f, r);
        return b;
    }

    private void bump(int idx, int delta) {
        JSONObject ln = h.draft.lines.get(idx);
        int q = ln.optInt("qty", 1) + delta;
        if (q < 1) q = 1;
        try { ln.put("qty", q); } catch (Exception ignore) { }
        renderLines();
    }

    /** 改价改量：现场议价是刚需，不能只给加减数量 */
    private void editLine(final int idx) {
        final JSONObject ln = h.draft.lines.get(idx);
        LinearLayout c = k.col();
        c.addView(k.txt(ln.optString("name"), Kit.T_SM, th.SUB), k.full(12));
        final EditText qe = k.field("数量");
        qe.setInputType(InputType.TYPE_CLASS_NUMBER);
        qe.setText(String.valueOf(ln.optInt("qty", 1)));
        final EditText pe = k.field("单价（元）");
        pe.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        pe.setText(String.valueOf(ln.optDouble("price", 0)));
        c.addView(k.strong("数量", Kit.T_CAP, th.SUB), k.full(6));
        c.addView(qe, k.full(12));
        c.addView(k.strong("单价", Kit.T_CAP, th.SUB), k.full(6));
        c.addView(pe, k.full(16));
        c.addView(k.primaryBtn("保存修改", () -> {
            try {
                int q = (int) Double.parseDouble(orZero(qe.getText().toString()));
                double p = Double.parseDouble(orZero(pe.getText().toString()));
                if (q < 1) { h.toast("数量至少为 1"); return; }
                if (p < 0) { h.toast("单价不能为负"); return; }
                ln.put("qty", q);
                ln.put("price", p);
            } catch (Exception ignore) { }
            h.hideSheet();
            renderLines();
        }), k.full(0));
        c.addView(k.textBtn("从单据中移除该商品", th.DANGER, () -> {
            h.draft.lines.remove(idx);
            h.hideSheet();
            renderLines();
        }), k.fullTop(12));
        h.showSheet("修改明细", "提货量与成交单价", c);
    }

    private static String orZero(String s) {
        return s == null || s.trim().isEmpty() ? "0" : s.trim();
    }

    private void updateFoot() {
        double total = 0;
        for (JSONObject ln : h.draft.lines) total += ln.optDouble("price", 0) * ln.optInt("qty", 1);
        if (totalTv != null) totalTv.setText(k.money(total));
        if (countTv != null) countTv.setText("明细 " + h.draft.lines.size() + " 项");
        if (submitBtn != null) {
            boolean ok = !h.draft.lines.isEmpty() && h.draft.whId != 0;
            submitBtn.setAlpha(ok ? 1f : 0.55f);
        }
    }

    // ==================== 选品抽屉 ====================

    private void productPicker(boolean scanFirst) {
        if (scanFirst) { scanAdd(); return; }
        LinearLayout c = k.col();
        final LinearLayout box = k.col();
        final EditText[] qRef = new EditText[1];
        LinearLayout sb = k.searchBox("搜索商品名称 / 编码", new Kit.SimpleWatcher() {
            @Override public void afterTextChanged(android.text.Editable e) {
                String s = e.toString().trim();
                if (s.length() >= 2 || s.isEmpty()) listProducts(box, s);
            }
        });
        qRef[0] = (EditText) sb.getTag();
        c.addView(sb, k.full(12));
        c.addView(box, k.full(0));
        h.showSheet("添加商品", "搜索或扫码，点击即加入明细", c);
        listProducts(box, "");
        k.showKb(qRef[0]);
    }

    private void listProducts(final LinearLayout box, final String q) {
        box.removeAllViews();
        box.addView(k.txt("加载中…", Kit.T_SM, th.DIM));
        h.bg(() -> {
            JSONArray rows = null;
            String err = null;
            try {
                String url = "/api/products?pageSize=80" + (q.isEmpty() ? "" : "&q=" + android.net.Uri.encode(q));
                rows = Api.get(h, url).optJSONArray("rows");
            } catch (Exception e) { err = e.getMessage(); }
            final JSONArray rs = rows; final String ee = err;
            h.ui(() -> {
                box.removeAllViews();
                if (ee != null) { box.addView(k.txt(ee, Kit.T_SM, th.DANGER)); return; }
                if (rs == null || rs.length() == 0) {
                    box.addView(k.emptyState(Ico.SEARCH, "没有找到商品",
                        q.isEmpty() ? "该账套还没有商品档案。" : "换个关键词再试。", null, null));
                    return;
                }
                for (int i = 0; i < rs.length(); i++) {
                    JSONObject p = rs.optJSONObject(i);
                    if (p == null) continue;
                    box.addView(pickRowForProduct(p), k.full(4));
                    box.addView(k.divider());
                }
            });
        });
    }

    private View pickRowForProduct(final JSONObject p) {
        final long pid = p.optLong("id");
        final int mm = p.optInt("machine_model_id", 0) > 0 ? 1 : 0;
        final double price = p.optDouble("sale_price", p.optDouble("price", 0));
        int qty = p.optInt("total_qty", 0);
        int safety = p.optInt("safety_stock", 0);

        LinearLayout r = k.row();
        r.setPadding(k.dp(2), k.dp(10), k.dp(2), k.dp(10));
        r.addView(IconView.badge(h, mm == 1 ? Ico.TRUCK : Ico.BOX,
                mm == 1 ? th.BLUE : th.ACC, mm == 1 ? th.blueSoft() : th.accSoft(), 34, 0.52f),
            new LinearLayout.LayoutParams(k.dp(34), k.dp(34)));
        LinearLayout mid = k.col();
        LinearLayout.LayoutParams mp = new LinearLayout.LayoutParams(0, -2, 1f);
        mp.leftMargin = k.dp(11);
        TextView nm = k.strong(p.optString("name", "—"), Kit.T_SM, th.TXT);
        nm.setSingleLine(true);
        nm.setEllipsize(android.text.TextUtils.TruncateAt.END);
        mid.addView(nm);
        int col = qty <= 0 ? th.DANGER : (qty <= safety ? th.WARN : th.OK);
        mid.addView(k.txt("库存 " + qty + " · " + k.money(price), Kit.T_MICRO, col), k.fullTop(3));
        r.addView(mid, mp);

        TextView add = k.strong("加入", Kit.T_MICRO, k.onAccent());
        add.setBackground(k.solid(th.ACC, Kit.R_PILL));
        add.setPadding(k.dp(12), k.dp(6), k.dp(12), k.dp(6));
        k.tap(add, Kit.R_PILL, () -> { addLine(pid, p.optString("name"), price, mm); });
        r.addView(add);

        k.tap(r, Kit.R_CTRL, () -> { addLine(pid, p.optString("name"), price, mm); });
        return r;
    }

    private void addLine(long pid, String name, double price, int mm) {
        for (JSONObject ln : h.draft.lines) {
            if (ln.optLong("id") == pid && ln.optInt("mm", 0) == mm) {
                if (mm == 1) { h.toast("整机每单按 1 台开单"); return; }
                try { ln.put("qty", ln.optInt("qty", 1) + 1); } catch (Exception ignore) { }
                renderLines();
                h.toast("已增加数量：" + name);
                return;
            }
        }
        JSONObject ln = new JSONObject();
        try {
            ln.put("id", pid);
            ln.put("name", name);
            ln.put("price", price);
            ln.put("qty", 1);
            ln.put("mm", mm);
        } catch (Exception ignore) { }
        h.draft.lines.add(ln);
        renderLines();
        h.toast("已加入：" + name);
    }

    private void scanAdd() {
        LinearLayout c = k.col();
        c.addView(k.txt("输入条码 / SKU 后回车，命中即加入明细。", Kit.T_MICRO, th.DIM), k.full(12));
        final EditText code = k.field("条码 / SKU");
        c.addView(code, k.full(12));
        final LinearLayout res = k.col();
        c.addView(res, k.full(0));
        TextView go = k.primaryBtn("查询并加入", null);
        c.addView(go, k.fullTop(4));
        go.setOnClickListener(v -> {
            String cd = code.getText().toString().trim();
            if (cd.isEmpty()) { h.toast("请输入条码或 SKU"); return; }
            h.bg(() -> {
                JSONObject p = null; String err = null;
                try {
                    p = Api.get(h, "/api/products/by-code?code=" + android.net.Uri.encode(cd)).optJSONObject("product");
                } catch (Exception e) { err = e.getMessage(); }
                final JSONObject pp = p; final String ee = err;
                h.ui(() -> {
                    res.removeAllViews();
                    if (ee != null) { res.addView(k.txt(ee, Kit.T_SM, th.DANGER)); return; }
                    if (pp == null) {
                        res.addView(k.txt("未找到编码 " + cd, Kit.T_SM, th.DANGER));
                        res.addView(k.txt("可在「货品」页新建该商品后重试。", Kit.T_MICRO, th.DIM), k.fullTop(6));
                        return;
                    }
                    addLine(pp.optLong("id"), pp.optString("name"),
                        pp.optDouble("sale_price", 0), pp.optInt("machine_model_id", 0) > 0 ? 1 : 0);
                    code.setText("");
                    res.addView(k.txt("✓ 已加入 " + pp.optString("name"), Kit.T_SM, th.OK));
                });
            });
        });
        h.showSheet("扫码添加", "条码 / SKU 精确匹配", c);
        k.showKb(code);
    }

    private void editNote() {
        LinearLayout c = k.col();
        final EditText e = k.field("如：送货至渭南工地，王工收");
        e.setText(h.draft.note);
        c.addView(e, k.full(12));
        c.addView(k.primaryBtn("保存", () -> {
            h.draft.note = e.getText().toString().trim();
            h.hideSheet();
            h.render();
        }), k.full(0));
        h.showSheet("销售备注", "会随单据一起保存", c);
        k.showKb(e);
    }

    // ==================== 提交 ====================

    private void submit() {
        if (h.draft.whId == 0) { h.toast("请先选择出库仓库"); return; }
        if (h.draft.lines.isEmpty()) { h.toast("明细为空，请先添加商品"); return; }
        double total = 0;
        for (JSONObject ln : h.draft.lines) total += ln.optDouble("price", 0) * ln.optInt("qty", 1);

        LinearLayout c = k.col();
        LinearLayout card = k.card();
        card.addView(k.kvRow("出库仓库", h.draft.whName));
        card.addView(k.kvRow("客户", h.draft.custId == 0 ? "散客 / 不记名" : h.draft.custName));
        card.addView(k.kvRow("商品项数", h.draft.lines.size() + " 项"));
        if (!h.draft.note.isEmpty()) card.addView(k.kvRow("备注", h.draft.note));
        c.addView(card, k.full(12));
        LinearLayout tr = k.row();
        tr.addView(k.txt("合计金额", Kit.T_SM, th.SUB), new LinearLayout.LayoutParams(0, -2, 1f));
        tr.addView(k.num(k.money(total), 22f, th.ACC, true));
        c.addView(tr, k.full(14));
        c.addView(k.txt("提交后将立即确认出库并扣减库存，可在网页端撤单回滚。", Kit.T_MICRO, th.DIM), k.full(14));
        c.addView(k.primaryBtn("确认提交", () -> { h.hideSheet(); doSubmit(); }), k.full(0));
        h.showSheet("确认开单", "提交前请核对", c);
    }

    private void doSubmit() {
        final List<JSONObject> snapshot = new ArrayList<>(h.draft.lines);
        final long whId = h.draft.whId;
        final long custId = h.draft.custId;
        final String note = h.draft.note;
        h.bg(() -> {
            try {
                JSONObject body = new JSONObject();
                body.put("warehouse_id", whId);
                if (custId != 0) body.put("customer_id", custId);
                if (!note.isEmpty()) body.put("note", note);
                JSONArray items = new JSONArray();
                for (JSONObject ln : snapshot) {
                    JSONObject it = new JSONObject();
                    it.put("product_id", ln.optLong("id"));
                    it.put("qty", ln.optInt("qty", 1));
                    it.put("price", ln.optDouble("price", 0));
                    items.put(it);
                }
                body.put("items", items);
                JSONObject r = Api.post(h, "/api/sales", body);
                long sid = r.optLong("id");
                if (sid == 0) throw new Api.ApiException("开单失败，请重试");
                Api.postNoBody(h, "/api/sales/" + sid + "/confirm");
                h.ui(() -> {
                    h.draft.clear();
                    h.render();
                    h.toast("✓ 开单成功（单号 #" + sid + "）");
                });
            } catch (Exception e) {
                h.ui(() -> h.toastErr(e));
            }
        });
    }
}
