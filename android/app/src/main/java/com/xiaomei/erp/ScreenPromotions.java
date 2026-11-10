package com.xiaomei.erp;

import android.graphics.Color;
import android.os.Handler;
import android.os.Looper;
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
import java.util.Locale;
import java.util.function.Consumer;

/**
 * 促销活动 · 满减 / 折扣 / 赠品 的手机端管理
 *
 * 后端 v3.71 已完整提供促销活动（promotions 表 + list/save/delete/match），Web 端有独立「促销活动」
 * 管理屏，但手机端此前只有开单时隐式 match，无法独立查活动 / 启停 / 建活动。本屏补齐：
 *
 *   GET  /api/promotions?status=&q=&pageSize=  活动列表（状态过滤 + 名称搜索）
 *   POST /api/promotions                       新建活动
 *   POST /api/promotions/:id                    修改（含仅传 {id,status} 切状态）
 *   DELETE /api/promotions/:id                  删除
 *
 * 字段口径与 Web 完全一致（web/index.html renderPromotions）：
 *   满减 reduction：满 ¥threshold 减 ¥discount_val
 *   折扣 discount：discount_val 为系数（0.85=8.5 折，实收 85%）—— 注意不是「折数」本身
 *   赠品 gift：满 ¥threshold 赠 gift_qty 件
 *   status：active 生效 / paused 暂停 / ended 结束
 *
 * 范围切割（与「柜台快速建活动」场景匹配）：客户范围 customer_scope 默认 all（全店），
 * 起止时间 start_at/end_at 默认长期（null）；精细化「指定客户 / 指定等级 / 限时」建议回 Web 配置。
 */
public class ScreenPromotions {

    private final MainActivity h;
    private final Kit k;
    private final XTheme th;

    private FrameLayout hostBox;
    private LinearLayout rootCol;
    private LinearLayout listBox;
    private boolean loading = false;
    private String keyword = "";
    private String statusFilter = "";
    private final List<JSONObject> items = new ArrayList<>();
    private final Handler searchHandler = new Handler(Looper.getMainLooper());
    private Runnable searchTask;

    public static View build(MainActivity h, Object arg) {
        return new ScreenPromotions(h).assemble();
    }

    private ScreenPromotions(MainActivity h) {
        this.h = h;
        this.k = h.k;
        this.th = h.th;
    }

    private View assemble() {
        hostBox = new FrameLayout(h);
        rootCol = k.page();
        rootCol.addView(buildTopBar());
        listBox = k.col();
        rootCol.addView(listBox);
        hostBox.addView(k.scroll(rootCol), new ViewGroup.LayoutParams(-1, -1));
        h.setRefresh(this::load);
        load();
        return hostBox;
    }

    // ============ 顶部：搜索 + 状态筛选 + 新建（构建一次，不重建以防丢字） ============

    private View buildTopBar() {
        LinearLayout box = k.col();
        LinearLayout top = k.row();
        top.setGravity(Gravity.CENTER_VERTICAL);
        top.setPadding(0, k.dp(2), 0, k.dp(6));
        LinearLayout.LayoutParams sbLp = new LinearLayout.LayoutParams(0, -2, 1f);
        sbLp.rightMargin = k.dp(8);
        top.addView(k.searchBox("搜索活动名称", new Kit.SimpleWatcher() {
            @Override
            public void afterTextChanged(android.text.Editable s) {
                keyword = s.toString().trim();
                if (searchTask != null) searchHandler.removeCallbacks(searchTask);
                searchTask = () -> load();
                searchHandler.postDelayed(searchTask, 300);
            }
        }), sbLp);
        top.addView(k.iconBtn("新建", Ico.PLUS, () -> openEditor(null)));
        box.addView(top);

        String[] labels = {"全部", "生效", "暂停", "已结束"};
        String[] vals = {"", "active", "paused", "ended"};
        box.addView(chipGroup(labels, vals, statusFilter, v -> { statusFilter = v; load(); }), k.full(8));
        return box;
    }

    private LinearLayout chipGroup(String[] labels, String[] values, String current, Consumer<String> onPick) {
        final LinearLayout row = k.row();
        final List<TextView> chips = new ArrayList<>();
        for (int i = 0; i < labels.length; i++) {
            final int idx = i;
            final boolean on = values[i].equals(current);
            final TextView chip = k.chip(labels[i], on, () -> {
                for (int j = 0; j < chips.size(); j++) {
                    boolean on2 = (j == idx);
                    TextView t = chips.get(j);
                    t.setBackground(on2 ? k.solid(th.ACC, Kit.R_PILL) : k.roundStroke(Kit.R_PILL, th.PANEL2, th.hairline(), 1f));
                    t.setTextColor(on2 ? k.onAccent() : th.SUB);
                }
                onPick.accept(values[idx]);
            });
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-2, -2);
            lp.rightMargin = k.dp(8);
            row.addView(chip, lp);
            chips.add(chip);
        }
        return row;
    }

    // ============ 列表数据 ============

    private void load() {
        if (loading) return;
        loading = true;
        h.bg(() -> {
            JSONObject data = null;
            Exception err = null;
            try {
                StringBuilder path = new StringBuilder("/api/promotions?pageSize=100");
                if (!statusFilter.isEmpty()) path.append("&status=").append(statusFilter);
                if (!keyword.isEmpty()) path.append("&q=").append(java.net.URLEncoder.encode(keyword, "UTF-8"));
                data = Api.get(h, path.toString());
            } catch (Exception e) { err = e; }
            final JSONObject d2 = data;
            final Exception e2 = err;
            h.ui(() -> {
                loading = false;
                renderList(d2, e2);
                h.doneRefresh();
            });
        });
    }

    private void renderList(JSONObject data, Exception err) {
        items.clear();
        if (data != null) {
            JSONArray rows = data.optJSONArray("rows");
            for (int i = 0; rows != null && i < rows.length(); i++) {
                JSONObject m = rows.optJSONObject(i);
                if (m != null) items.add(m);
            }
        }
        listBox.removeAllViews();
        if (data == null) {
            listBox.addView(k.emptyState(Ico.ALERT, "活动列表加载失败",
                err instanceof Api.ApiException ? err.getMessage() : "请检查网络后下拉重试",
                "重新加载", this::load), k.full(10));
            return;
        }
        if (items.isEmpty()) {
            boolean searching = !keyword.isEmpty() || !statusFilter.isEmpty();
            listBox.addView(k.emptyState(Ico.TAG, searching ? "没有匹配的活动" : "还没有促销活动",
                searching ? "换个条件试试。" : "点击下方「新建」快速创建满减 / 折扣 / 赠品活动。",
                searching ? null : "新建活动", searching ? null : () -> openEditor(null)), k.full(10));
            return;
        }
        listBox.addView(k.txt("共 " + items.size() + " 个活动", Kit.T_CAP, th.DIM), k.fullTop(2));
        for (int i = 0; i < items.size(); i++) {
            listBox.addView(promoRow(items.get(i)), k.full(10));
        }
    }

    private View promoRow(final JSONObject p) {
        final long id = p.optLong("id");
        String name = p.optString("name", "—");
        String type = p.optString("promo_type", "reduction");
        String status = p.optString("status", "active");
        String scope = p.optString("customer_scope", "all");

        LinearLayout r = k.row();
        r.setPadding(0, k.dp(12), 0, k.dp(12));
        r.setBackground(k.round(Kit.R_CTRL, Color.TRANSPARENT));

        LinearLayout mid = k.col();
        LinearLayout.LayoutParams mp = new LinearLayout.LayoutParams(0, -2, 1f);
        mp.rightMargin = k.dp(8);

        LinearLayout nm = k.row();
        nm.setGravity(Gravity.CENTER_VERTICAL);
        nm.addView(k.strong(name, Kit.T_BODY, th.TXT), new LinearLayout.LayoutParams(0, -2, 1f));
        nm.addView(k.tag(typeLabel(type), th.ACC));
        mid.addView(nm);
        mid.addView(k.txt(promoDesc(p), Kit.T_CAP, th.SUB));

        LinearLayout st = k.row();
        st.setPadding(0, k.dp(4), 0, 0);
        TextView stTag = k.txt(statusLabel(status), Kit.T_MICRO, statusColor(status));
        stTag.setBackground(k.softPill(statusColor(status)));
        stTag.setPadding(k.dp(8), k.dp(2), k.dp(8), k.dp(2));
        st.addView(stTag);
        String scopeTxt = "all".equals(scope) ? "全店适用" : ("customer".equals(scope) ? "指定客户" : "指定等级");
        TextView sc = k.txt(scopeTxt, Kit.T_MICRO, th.DIM);
        LinearLayout.LayoutParams sclp = new LinearLayout.LayoutParams(-2, -2);
        sclp.leftMargin = k.dp(6);
        st.addView(sc, sclp);
        mid.addView(st);

        r.addView(mid, mp);

        IconView chev = new IconView(h, Ico.CHEV_R, XTheme.alpha(th.DIM, 0.8f), k.dp(14), 1.1f);
        LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(k.dp(14), k.dp(14));
        r.addView(chev, cp);

        k.tap(r, Kit.R_CTRL, () -> openEditor(p));
        return r;
    }

    // ============ 新建 / 编辑 ============

    private void openEditor(final JSONObject p) {
        final boolean editing = p != null;
        final long id = editing ? p.optLong("id") : 0;
        LinearLayout c = k.col();

        final EditText name = k.field("活动名称");
        if (editing) name.setText(p.optString("name", ""));
        c.addView(name, k.full(10));

        c.addView(k.txt("活动类型", Kit.T_CAP, th.DIM), k.fullTop(8));
        final String[] type = { editing ? p.optString("promo_type", "reduction") : "reduction" };
        c.addView(chipGroup(new String[]{"满减", "折扣", "赠品"},
            new String[]{"reduction", "discount", "gift"}, type[0], t -> type[0] = t), k.full(10));

        final EditText threshold = k.field("门槛金额（满减 / 赠品必填，如 100）");
        threshold.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        if (editing) threshold.setText(d(p.optDouble("threshold", 0)));
        c.addView(threshold, k.full(10));

        final EditText dv = k.field("优惠值（满减=减额；折扣=系数如 0.85；赠品留空）");
        dv.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        if (editing) dv.setText(d(p.optDouble("discount_val", 0)));
        c.addView(dv, k.full(10));

        final EditText gq = k.field("赠品数量（仅赠品型，如 1）");
        gq.setInputType(InputType.TYPE_CLASS_NUMBER);
        if (editing) gq.setText(d(p.optInt("gift_qty", 1)));
        c.addView(gq, k.full(10));

        c.addView(k.txt("状态", Kit.T_CAP, th.DIM), k.fullTop(8));
        final String[] status = { editing ? p.optString("status", "active") : "active" };
        c.addView(chipGroup(new String[]{"生效", "暂停", "已结束"},
            new String[]{"active", "paused", "ended"}, status[0], s -> status[0] = s), k.full(10));

        final EditText note = k.field("备注（选填）");
        if (editing) note.setText(p.optString("note", ""));
        c.addView(note, k.full(10));

        c.addView(k.txt("客户范围默认全店适用；如需「指定客户 / 指定等级 / 限时」，请在网页端配置。", Kit.T_MICRO, th.DIM), k.fullTop(8));

        c.addView(k.primaryBtn(editing ? "保存修改" : "创建活动", () ->
            doSave(id, name, type[0], threshold, dv, gq, status[0], note)), k.fullTop(4));

        if (editing) {
            c.addView(k.primaryBtn("删除活动", () -> confirmDelete(id, p.optString("name", ""))), k.fullTop(8));
        }

        h.showSheet(editing ? "编辑活动" : "新建活动", null, c);
    }

    private void doSave(final long id, final EditText name, final String type, final EditText threshold,
                        final EditText dv, final EditText gq, final String status, final EditText note) {
        String nm = name.getText().toString().trim();
        if (nm.isEmpty()) { h.toast("请填写活动名称"); return; }
        double th = parseD(threshold), dval = parseD(dv), gqv = parseD(gq);
        if ("reduction".equals(type)) {
            if (th <= 0 || dval <= 0) { h.toast("满减需填写门槛与减额（均大于 0）"); return; }
        } else if ("discount".equals(type)) {
            if (dval <= 0 || dval >= 1) { h.toast("折扣系数需在 0~1 之间（如 0.85 表示 8.5 折）"); return; }
        } else { // gift
            if (th <= 0 || gqv <= 0) { h.toast("赠品需填写门槛与数量（均大于 0）"); return; }
        }
        h.bg(() -> {
            Exception err = null;
            try {
                JSONObject body = new JSONObject();
                body.put("name", nm);
                body.put("promo_type", type);
                body.put("threshold", th);
                body.put("discount_val", dval);
                body.put("gift_qty", (int) gqv);
                body.put("customer_scope", "all");
                body.put("status", status);
                body.put("note", note.getText().toString().trim());
                if (id > 0) { body.put("id", id); Api.post(h, "/api/promotions/" + id, body); }
                else { Api.post(h, "/api/promotions", body); }
            } catch (Exception e) { err = e; }
            final Exception ee = err;
            h.ui(() -> {
                if (ee != null) { h.toastErr(ee); return; }
                h.toast(id > 0 ? "已保存" : "活动已创建");
                h.hideSheet();
                load();
            });
        });
    }

    private void confirmDelete(final long id, final String nm) {
        LinearLayout c = k.col();
        c.addView(k.txt("确认删除活动「" + nm + "」？删除后不可恢复。", Kit.T_BODY, th.TXT), k.full(10));
        c.addView(k.primaryBtn("删除", () -> doDelete(id)), k.fullTop(4));
        c.addView(k.txt("轻触上方空白处或返回可取消。", Kit.T_MICRO, th.DIM), k.fullTop(8));
        h.showSheet("删除确认", null, c);
    }

    private void doDelete(final long id) {
        h.bg(() -> {
            Exception err = null;
            try { Api.del(h, "/api/promotions/" + id); } catch (Exception e) { err = e; }
            final Exception ee = err;
            h.ui(() -> {
                if (ee != null) { h.toastErr(ee); return; }
                h.toast("活动已删除");
                h.hideSheet();
                load();
            });
        });
    }

    // ============ 工具 ============

    private static String typeLabel(String t) {
        if ("discount".equals(t)) return "折扣";
        if ("gift".equals(t)) return "赠品";
        return "满减";
    }

    private static String promoDesc(JSONObject p) {
        String t = p.optString("promo_type", "reduction");
        double threshold = p.optDouble("threshold", 0);
        double dv = p.optDouble("discount_val", 0);
        int gq = p.optInt("gift_qty", 1);
        if ("reduction".equals(t)) return "满 ¥" + q(threshold) + " 减 ¥" + q(dv);
        if ("discount".equals(t)) return q(dv * 10) + " 折（实收 " + q(dv * 100) + "%）";
        return "满 ¥" + q(threshold) + " 赠 " + gq + " 件";
    }

    private static String statusLabel(String s) {
        if ("paused".equals(s)) return "暂停";
        if ("ended".equals(s)) return "已结束";
        return "生效";
    }

    private int statusColor(String s) {
        if ("paused".equals(s)) return th.WARN;
        if ("ended".equals(s)) return th.DIM;
        return th.GREEN;
    }

    private static String d(double v) { return q(v); }

    private static double parseD(EditText e) {
        String s = e.getText().toString().trim();
        if (s.isEmpty()) return 0;
        try { return Double.parseDouble(s); } catch (Exception ex) { return 0; }
    }

    /** 数量友好显示：整数不带小数点，小数保留两位 */
    private static String q(double v) {
        if (Math.abs(v - Math.rint(v)) < 0.005) return String.valueOf((long) Math.rint(v));
        return String.format(Locale.CHINA, "%.2f", v);
    }
}
