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
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * 智能补货 · 一键生成采购草稿
 *
 * 为什么值得单独一屏：手机端的采购此前只有「单商品五步录入」（见 ScreenPurchase#openNewPurchase，
 * 其注释亦坦承「手机端单次录入一个商品」），而真实的补货决策是「哪几样该补、各补多少、找谁买」——
 * 必须先有建议、再批量下单。本屏把后端三段链路串成闭环：
 *
 *   GET  /api/ai/reorder/all           跨仓补货建议（确定性规则：日均销量 × 提前期 vs 安全库存）
 *   GET  /api/products/last-suppliers  按历史采购自动带出供应商
 *   POST /api/purchases/from-reorder   按 (仓库 × 供应商) 自动拆分成多张采购草稿
 *
 * 两条必须让用户看见的语义（否则会造成误解）：
 *   1. 生成的是 draft 草稿 —— 未确认入库前**不影响库存**，因此建议不会因「已下单」而消失；
 *   2. 单价取自商品成本价 —— 可在采购单中逐行修改。
 */
public class ScreenReorder {

    private final MainActivity h;
    private final Kit k;
    private final XTheme th;

    /** 勾选集合；key = 仓库ID + ":" + 商品ID（同一商品可分别补到不同仓） */
    private final Set<String> picked = new LinkedHashSet<>();
    /** 数量覆盖；key -> 自定义补货量（未覆盖则用后端建议量） */
    private final Map<String, Double> qtyMap = new HashMap<>();
    /** 展平后的建议行，附派生字段 _wid / _wname / _key */
    private final List<JSONObject> flat = new ArrayList<>();

    private FrameLayout hostBox;
    private LinearLayout bodyBox;
    private boolean loading = false;

    public static View build(MainActivity h, Object arg) {
        return new ScreenReorder(h).assemble();
    }

    private ScreenReorder(MainActivity h) {
        this.h = h;
        this.k = h.k;
        this.th = h.th;
    }

    private View assemble() {
        hostBox = new FrameLayout(h);
        hostBox.addView(k.scroll(k.skeletonList(3)), new ViewGroup.LayoutParams(-1, -1));
        h.setRefresh(this::load);
        load();
        return hostBox;
    }

    // ============================================================
    //  数据
    // ============================================================

    private void load() {
        if (loading) return;
        loading = true;
        h.bg(() -> {
            JSONObject data = null;
            Exception err = null;
            try { data = Api.get(h, "/api/ai/reorder/all"); } catch (Exception e) { err = e; }
            final JSONObject d2 = data;
            final Exception e2 = err;
            h.ui(() -> {
                loading = false;
                hostBox.removeAllViews();
                try {
                    hostBox.addView(d2 == null ? errorView(e2) : content(d2),
                        new ViewGroup.LayoutParams(-1, -1));
                } catch (Throwable t) {
                    // 字段口径变化 / 脏数据不得把整页留白
                    android.util.Log.e("XMERP", "补货建议渲染失败，降级为错误态", t);
                    hostBox.removeAllViews();
                    hostBox.addView(errorView(t instanceof Exception ? (Exception) t : null),
                        new ViewGroup.LayoutParams(-1, -1));
                }
                h.doneRefresh();
            });
        });
    }

    private View errorView(Exception e) {
        LinearLayout col = k.page();
        col.addView(k.emptyState(Ico.ALERT, "补货建议加载失败",
            e instanceof Api.ApiException ? e.getMessage() : "请检查网络后下拉重试",
            "重新计算", this::load));
        return k.scroll(col);
    }

    private View content(JSONObject data) {
        rebuildFlat(data);
        LinearLayout root = k.page();
        bodyBox = k.col();
        root.addView(bodyBox);
        renderBody();
        return k.scroll(root);
    }

    /** 把「按仓库分组」的返回展平，并顺手清掉已失效的勾选 */
    private void rebuildFlat(JSONObject data) {
        flat.clear();
        JSONArray groups = data.optJSONArray("rows");
        for (int i = 0; groups != null && i < groups.length(); i++) {
            JSONObject g = groups.optJSONObject(i);
            if (g == null) continue;
            int wid = g.optInt("warehouse_id");
            String wname = g.optString("warehouse_name", "仓库");
            JSONArray rows = g.optJSONArray("rows");
            for (int j = 0; rows != null && j < rows.length(); j++) {
                JSONObject it = rows.optJSONObject(j);
                if (it == null) continue;
                try {
                    it.put("_wid", wid);
                    it.put("_wname", wname);
                    it.put("_key", wid + ":" + it.optLong("product_id"));
                } catch (Exception ignore) { }
                flat.add(it);
            }
        }
        Set<String> alive = new LinkedHashSet<>();
        for (JSONObject it : flat) alive.add(it.optString("_key"));
        picked.retainAll(alive);
    }

    // ============================================================
    //  渲染
    // ============================================================

    private void renderBody() {
        if (bodyBox == null) return;
        bodyBox.removeAllViews();

        if (flat.isEmpty()) {
            bodyBox.addView(k.emptyState(Ico.CHECK_C, "库存健康，暂无补货建议",
                "所有商品的库存都在安全线以上，且足以覆盖 14 天提前期的预估销量。", "重新计算", this::load), k.full(10));
            return;
        }

        int lowCount = 0;
        double totalAmt = 0;
        Set<Integer> whs = new LinkedHashSet<>();
        for (JSONObject it : flat) {
            whs.add(it.optInt("_wid"));
            if (it.optDouble("stock", 0) < it.optDouble("safety_stock", 0)) lowCount++;
            totalAmt += it.optDouble("suggest_qty", 0) * it.optDouble("price", 0);
        }
        int whCount = whs.size();
        double pickAmt = amount(true);

        // —— 摘要 KPI ——
        LinearLayout r1 = k.row();
        r1.addView(k.statTile("建议补货", flat.size() + " 项", th.ACC, Ico.SPARKLES,
            "覆盖 " + whCount + " 个仓库"), side(true));
        r1.addView(k.statTile("缺货告警", lowCount + " 项", lowCount > 0 ? th.DANGER : th.OK,
            Ico.ALERT, lowCount > 0 ? "已跌破安全库存" : "无缺货"), side(false));
        bodyBox.addView(r1, k.full(10));

        LinearLayout r2 = k.row();
        r2.addView(k.statTile("建议采购额", k.shortMoney(totalAmt), th.BLUE, Ico.WALLET,
            "按成本价估算"), side(true));
        r2.addView(k.statTile("已勾选", picked.size() + " 项",
            picked.isEmpty() ? th.DIM : th.ACC, Ico.CHECK_C,
            picked.isEmpty() ? "尚未选择" : k.shortMoney(pickAmt)), side(false));
        bodyBox.addView(r2, k.full(14));

        // —— 操作区（全选 / 清空 / 生成） ——
        LinearLayout ops = k.card();
        LinearLayout opsRow = k.row();
        opsRow.setGravity(Gravity.CENTER_VERTICAL);
        opsRow.addView(k.chip("全选 " + flat.size(), picked.size() == flat.size(), this::selectAll));
        LinearLayout.LayoutParams gapLp = new LinearLayout.LayoutParams(-2, -2);
        gapLp.leftMargin = k.dp(8);
        opsRow.addView(k.chip("清空", false, () -> { picked.clear(); renderBody(); }), gapLp);
        ops.addView(opsRow);
        String btnLabel = picked.isEmpty()
            ? "请先勾选要补货的商品"
            : "生成采购草稿（" + picked.size() + " 项 · " + k.shortMoney(pickAmt) + "）";
        ops.addView(k.primaryBtn(btnLabel, this::submit), k.fullTop(12));
        ops.addView(k.txt("草稿未确认入库前不影响库存；单价取自成本价，可在采购单中修改。",
            Kit.T_MICRO, th.DIM), k.fullTop(9));
        bodyBox.addView(ops, k.full(14));

        // —— 分仓建议 ——
        for (int i = 0; i < flat.size(); ) {
            int wid = flat.get(i).optInt("_wid");
            String wname = flat.get(i).optString("_wname", "仓库");
            int end = i;
            while (end < flat.size() && flat.get(end).optInt("_wid") == wid) end++;

            LinearLayout card = k.card();
            card.addView(k.sectionHeader(wname, (end - i) + " 项建议"));
            for (int j = i; j < end; j++) {
                card.addView(itemRow(flat.get(j)));
                if (j < end - 1) card.addView(k.divider());
            }
            bodyBox.addView(card, k.full(12));
            i = end;
        }

        TextView tip = k.txt("建议算法：日均销量 × 14 天提前期，并与安全库存取大者为目标库存。",
            Kit.T_MICRO, th.DIM);
        tip.setGravity(Gravity.CENTER);
        tip.setPadding(0, k.dp(10), 0, 0);
        bodyBox.addView(tip);
    }

    private LinearLayout itemRow(final JSONObject it) {
        final String key = it.optString("_key");
        final String unit = it.optString("unit", "个");

        final boolean on = picked.contains(key);
        final double stock = it.optDouble("stock", 0);
        final double safety = it.optDouble("safety_stock", 0);
        final boolean overridden = qtyMap.containsKey(key);
        final double qty = qtyOf(it);
        final double price = it.optDouble("price", 0);

        LinearLayout r = k.row();
        r.setGravity(Gravity.CENTER_VERTICAL);
        r.setPadding(0, k.dp(11), 0, k.dp(11));

        // 勾选圈
        FrameLayout box = new FrameLayout(h);
        box.setBackground(on
            ? k.round(999f, th.ACC)
            : k.roundStroke(999f, 0x00000000, XTheme.alpha(th.DIM, 0.55f), 1.5f));
        if (on) {
            IconView ck = new IconView(h, Ico.CHECK, 0xFFFFFFFF, k.dp(13), 1.35f);
            FrameLayout.LayoutParams cp = new FrameLayout.LayoutParams(k.dp(13), k.dp(13));
            cp.gravity = Gravity.CENTER;
            box.addView(ck, cp);
        }
        r.addView(box, new LinearLayout.LayoutParams(k.dp(22), k.dp(22)));

        // 中列：名称 / 编码 / 库存数字 / 库存条
        LinearLayout mid = k.col();
        LinearLayout.LayoutParams mp = new LinearLayout.LayoutParams(0, -2, 1f);
        mp.leftMargin = k.dp(11);

        LinearLayout nmRow = k.row();
        nmRow.setGravity(Gravity.CENTER_VERTICAL);
        nmRow.addView(k.strong(it.optString("name", "—"), Kit.T_SM, th.TXT),
            new LinearLayout.LayoutParams(0, -2, 1f));
        if (stock < safety) nmRow.addView(k.tag(stock <= 0 ? "缺货" : "低于安全", th.DANGER));
        mid.addView(nmRow);

        String sku = it.optString("sku", "");
        mid.addView(k.txt((sku.isEmpty() ? "" : sku + " · ") + "单位 " + unit, Kit.T_MICRO, th.DIM));
        mid.addView(k.txt("库存 " + q(stock) + " / 安全 " + q(safety)
            + " · 日均 " + q(it.optDouble("daily_avg", 0))
            + " · 30 天销 " + q(it.optDouble("sold_days", 0)), Kit.T_MICRO, th.SUB));

        View bar = k.stockBar((int) Math.round(stock), (int) Math.round(safety));
        LinearLayout.LayoutParams bp = new LinearLayout.LayoutParams(-1, -2);
        bp.topMargin = k.dp(6);
        mid.addView(bar, bp);
        r.addView(mid, mp);

        // 右列：补货量（可点改）+ 预估金额
        LinearLayout rt = k.col();
        rt.setGravity(Gravity.END);
        TextView qv = k.strong("补 " + q(qty) + " " + unit, Kit.T_SM, overridden ? th.ACC : th.TXT);
        qv.setBackground(k.softPill(overridden ? th.ACC : th.DIM));
        qv.setPadding(k.dp(9), k.dp(5), k.dp(9), k.dp(5));
        k.tap(qv, Kit.R_PILL, () -> editQty(it, key));
        rt.addView(qv);
        TextView amt = k.txt(price > 0 ? k.money(qty * price) : "无成本价", Kit.T_MICRO, th.SUB);
        amt.setPadding(0, k.dp(5), 0, 0);
        rt.addView(amt);
        LinearLayout.LayoutParams rtp = new LinearLayout.LayoutParams(-2, -2);
        rtp.leftMargin = k.dp(8);
        r.addView(rt, rtp);

        k.tap(r, 14f, () -> toggle(key));
        return r;
    }

    // ============================================================
    //  交互
    // ============================================================

    private void toggle(String key) {
        if (picked.contains(key)) picked.remove(key);
        else picked.add(key);
        renderBody();
    }

    private void selectAll() {
        for (JSONObject it : flat) picked.add(it.optString("_key"));
        renderBody();
    }

    /** 调整单行补货量：默认值为建议量，改完顺手勾上（改数量通常意味着「这项要补」） */
    private void editQty(final JSONObject it, final String key) {
        final String unit = it.optString("unit", "个");
        LinearLayout c = k.col();
        c.addView(k.txt("建议量 " + q(it.optDouble("suggest_qty", 0)) + " " + unit
            + "＝目标库存 " + q(it.optDouble("target_stock", 0))
            + " − 现有库存 " + q(it.optDouble("stock", 0)), Kit.T_CAP, th.DIM), k.full(10));
        final EditText et = k.field("补货数量");
        et.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        et.setText(q(qtyOf(it)));
        c.addView(et, k.full(10));
        c.addView(k.primaryBtn("确定", () -> {
            double v;
            try { v = Double.parseDouble(et.getText().toString().trim()); }
            catch (Exception e) { h.toast("数量不正确"); return; }
            if (v <= 0) { h.toast("数量必须大于 0"); return; }
            qtyMap.put(key, round2(v));
            picked.add(key);
            h.hideSheet();
            renderBody();
        }), k.fullTop(4));
        c.addView(k.textBtn("恢复建议量", th.DIM, () -> {
            qtyMap.remove(key);
            h.hideSheet();
            renderBody();
        }), k.fullTop(8));
        h.showSheet("调整补货数量", it.optString("name", "—"), c);
    }

    /** 提交：先按历史采购带出供应商，再按 (仓库 × 供应商) 生成多张草稿 */
    private void submit() {
        if (picked.isEmpty()) { h.toast("请先勾选需要补货的商品"); return; }

        final JSONArray items = new JSONArray();
        final Set<Long> pids = new LinkedHashSet<>();
        try {
            for (JSONObject it : flat) {
                if (!picked.contains(it.optString("_key"))) continue;
                JSONObject o = new JSONObject();
                o.put("product_id", it.optLong("product_id"));
                o.put("qty", round2(qtyOf(it)));
                o.put("price", it.optDouble("price", 0));
                o.put("warehouse_id", it.optInt("_wid"));
                items.put(o);
                pids.add(it.optLong("product_id"));
            }
        } catch (Exception e) { h.toast("明细组装失败，请重试"); return; }
        if (items.length() == 0) { h.toast("请先勾选需要补货的商品"); return; }

        h.bg(() -> {
            // 1) 自动带出最近供应商（纯增强，失败不阻断下单）
            try {
                StringBuilder sb = new StringBuilder();
                for (Long pid : pids) { if (sb.length() > 0) sb.append(','); sb.append(pid); }
                JSONObject r = Api.get(h, "/api/products/last-suppliers?ids=" + sb);
                JSONObject map = r.optJSONObject("map");
                if (map != null) {
                    for (int i = 0; i < items.length(); i++) {
                        JSONObject o = items.optJSONObject(i);
                        if (o == null) continue;
                        long sid = map.optLong(String.valueOf(o.optLong("product_id")), 0);
                        if (sid > 0) o.put("supplier_id", sid);
                    }
                }
            } catch (Exception ignore) { /* 供应商未带出也能下单，仅需在采购单补填 */ }

            // 2) 生成草稿
            JSONObject resp = null;
            Exception err = null;
            try {
                JSONObject body = new JSONObject();
                body.put("items", items);
                resp = Api.post(h, "/api/purchases/from-reorder", body);
            } catch (Exception e) { err = e; }
            final JSONObject rr = resp;
            final Exception ee = err;
            h.ui(() -> {
                if (ee != null) { h.toastErr(ee); return; }
                showCreated(rr);
            });
        });
    }

    private void showCreated(JSONObject resp) {
        JSONArray created = resp == null ? null : resp.optJSONArray("created");
        if (created == null || created.length() == 0) { h.toast("未生成任何草稿，请稍后重试"); return; }

        LinearLayout c = k.col();
        c.addView(k.txt("已按「仓库 × 供应商」自动拆分。草稿需在采购单中确认入库，届时才影响库存 —— "
            + "所以建议列表暂时不会消失。", Kit.T_CAP, th.WARN), k.full(11));
        for (int i = 0; i < created.length(); i++) {
            JSONObject o = created.optJSONObject(i);
            if (o == null) continue;
            long sid = o.optLong("supplier_id");
            String sub = wnameOf(o.optInt("warehouse_id")) + (sid > 0 ? " · 供应商 #" + sid : " · 未指定供应商");
            c.addView(k.listRow(Ico.RECEIPT, th.OK, o.optString("code", "采购草稿"), sub, null, null));
        }
        c.addView(k.primaryBtn("去看采购单", () -> { h.hideSheet(); h.nav("purchase"); }), k.fullTop(13));
        h.showSheet("已生成 " + created.length() + " 张采购草稿", "确认入库前不影响库存", c);
        picked.clear();
        renderBody();
    }

    // ============================================================
    //  工具
    // ============================================================

    private double qtyOf(JSONObject it) {
        Double v = qtyMap.get(it.optString("_key"));
        return v != null ? v : it.optDouble("suggest_qty", 0);
    }

    private double amount(boolean onlyPicked) {
        double s = 0;
        for (JSONObject it : flat) {
            if (onlyPicked && !picked.contains(it.optString("_key"))) continue;
            s += qtyOf(it) * it.optDouble("price", 0);
        }
        return s;
    }

    private String wnameOf(int wid) {
        for (JSONObject it : flat) {
            if (it.optInt("_wid") == wid) return it.optString("_wname", "仓库 #" + wid);
        }
        return "仓库 #" + wid;
    }

    private LinearLayout.LayoutParams side(boolean left) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, -2, 1f);
        if (left) p.rightMargin = k.dp(5);
        else p.leftMargin = k.dp(5);
        return p;
    }

    private static double round2(double v) { return Math.round(v * 100) / 100.0; }

    /** 数量友好显示：整数不带小数点，小数保留两位 */
    private static String q(double v) {
        if (Math.abs(v - Math.rint(v)) < 0.005) return String.valueOf((long) Math.rint(v));
        return String.format(Locale.CHINA, "%.2f", v);
    }
}
