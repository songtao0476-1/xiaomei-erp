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
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * 会员营销 · 会员档案 / 积分 / 储值 / 消费记录
 *
 * 后端 v3.71 已完整提供会员体系（档案 + 积分 + 储值 + 优惠券 + 消费记录），但手机端此前完全没有入口 ——
 * 门店柜台查会员、当场积分调整 / 储值充值都只能回网页端做。本屏把核心链路搬到安卓：
 *
 *   GET  /api/members?keyword=     会员列表（关键字查姓名 / 手机号，自动带累计消费 / 积分）
 *   GET  /api/members/:id          会员档案
 *   GET  /api/members/consumes     消费记录（已确认销售单）
 *   GET  /api/members/points-log   积分变动日志
 *   GET  /api/members/recharges    储值充值记录
 *   POST /api/members              新增会员
 *   POST /api/members/recharge     储值充值（余额 += amount，记流水）
 *   POST /api/members/adjust-points 积分调整（可加可减，负向不透支）
 *
 * 两条必须让用户看见的语义（与 Web 一致）：
 *   1. 积分可为负向调整，但不可透支 —— 后端在 points+change<0 时返回 points_insufficient，界面提示「积分不足」；
 *   2. 储值充值金额必须 > 0，否则后端 amount_required 拒绝。
 */
public class ScreenMembers {

    private final MainActivity h;
    private final Kit k;
    private final XTheme th;

    private FrameLayout hostBox;
    private LinearLayout rootCol;
    private LinearLayout listBox;
    private boolean loading = false;
    private String keyword = "";
    private final List<JSONObject> members = new ArrayList<>();
    private final Handler searchHandler = new Handler(Looper.getMainLooper());
    private Runnable searchTask;

    public static View build(MainActivity h, Object arg) {
        return new ScreenMembers(h).assemble();
    }

    private ScreenMembers(MainActivity h) {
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

    // ============ 顶部：搜索 + 新增（构建一次，刷新列表时不重建，避免输入框丢字 / 失焦） ============

    private View buildTopBar() {
        LinearLayout top = k.row();
        top.setGravity(Gravity.CENTER_VERTICAL);
        top.setPadding(0, k.dp(2), 0, k.dp(10));
        LinearLayout.LayoutParams sbLp = new LinearLayout.LayoutParams(0, -2, 1f);
        sbLp.rightMargin = k.dp(8);
        LinearLayout searchBox = k.searchBox("搜索姓名 / 手机号", new Kit.SimpleWatcher() {
            @Override
            public void afterTextChanged(android.text.Editable s) {
                keyword = s.toString().trim();
                if (searchTask != null) searchHandler.removeCallbacks(searchTask);
                searchTask = () -> load();
                searchHandler.postDelayed(searchTask, 300);   // 防抖：只发最新一次
            }
        });
        top.addView(searchBox, sbLp);
        top.addView(k.iconBtn("新增", Ico.PLUS, this::openNewMember));
        return top;
    }

    // ============ 列表数据 ============

    private void load() {
        if (loading) return;
        loading = true;
        h.bg(() -> {
            JSONObject data = null;
            Exception err = null;
            try {
                String path = "/api/members";
                if (!keyword.isEmpty())
                    path += "?keyword=" + java.net.URLEncoder.encode(keyword, "UTF-8");
                data = Api.get(h, path);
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
        members.clear();
        if (data != null) {
            JSONArray rows = data.optJSONArray("rows");
            for (int i = 0; rows != null && i < rows.length(); i++) {
                JSONObject m = rows.optJSONObject(i);
                if (m != null) members.add(m);
            }
        }
        listBox.removeAllViews();
        if (data == null) {
            listBox.addView(k.emptyState(Ico.ALERT, "会员列表加载失败",
                err instanceof Api.ApiException ? err.getMessage() : "请检查网络后下拉重试",
                "重新加载", this::load), k.full(10));
            return;
        }
        if (members.isEmpty()) {
            boolean searching = !keyword.isEmpty();
            listBox.addView(k.emptyState(Ico.USERS, searching ? "没有匹配的会员" : "还没有会员",
                searching ? "换个关键字试试。" : "点击下方「新增」登记第一位会员，记录积分与储值。",
                searching ? null : "新增会员", searching ? null : this::openNewMember), k.full(10));
            return;
        }
        listBox.addView(k.txt("共 " + members.size() + " 位会员", Kit.T_CAP, th.DIM), k.fullTop(2));
        for (int i = 0; i < members.size(); i++) {
            listBox.addView(memberRow(members.get(i)), k.full(10));
        }
    }

    private View memberRow(final JSONObject m) {
        final long id = m.optLong("id");
        String name = m.optString("name", "—");
        String phone = m.optString("phone", "");
        String level = m.optString("level", "普通会员");
        double points = m.optDouble("points", 0);
        double balance = m.optDouble("balance", 0);
        int orderCount = m.optInt("order_count", 0);
        double totalSpent = m.optDouble("total_spent", 0);

        LinearLayout r = k.row();
        r.setPadding(0, k.dp(12), 0, k.dp(12));
        r.setBackground(k.round(Kit.R_CTRL, Color.TRANSPARENT));
        r.addView(k.avatar(name, "member" + id, 40), new LinearLayout.LayoutParams(k.dp(40), k.dp(40)));

        LinearLayout mid = k.col();
        LinearLayout.LayoutParams mp = new LinearLayout.LayoutParams(0, -2, 1f);
        mp.leftMargin = k.dp(11);
        LinearLayout nmRow = k.row();
        nmRow.setGravity(Gravity.CENTER_VERTICAL);
        nmRow.addView(k.strong(name, Kit.T_BODY, th.TXT), new LinearLayout.LayoutParams(0, -2, 1f));
        nmRow.addView(k.tag(level, th.ACC));
        mid.addView(nmRow);
        mid.addView(k.txt((phone.isEmpty() ? "" : phone + " · ") + "消费 " + orderCount + " 笔 · 累计 " + k.money(totalSpent),
            Kit.T_CAP, th.DIM));
        LinearLayout kv = k.row();
        kv.setPadding(0, k.dp(4), 0, 0);
        TextView pt = k.txt("积分 " + q(points), Kit.T_MICRO, th.SUB);
        pt.setBackground(k.softPill(th.BLUE));
        pt.setPadding(k.dp(8), k.dp(2), k.dp(8), k.dp(2));
        kv.addView(pt);
        TextView bl = k.txt("储值 " + k.money(balance), Kit.T_MICRO, th.SUB);
        LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(-2, -2);
        blp.leftMargin = k.dp(6);
        bl.setBackground(k.softPill(th.GREEN));
        bl.setPadding(k.dp(8), k.dp(2), k.dp(8), k.dp(2));
        kv.addView(bl, blp);
        mid.addView(kv);
        r.addView(mid, mp);

        IconView chev = new IconView(h, Ico.CHEV_R, XTheme.alpha(th.DIM, 0.8f), k.dp(14), 1.1f);
        LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(k.dp(14), k.dp(14));
        cp.leftMargin = k.dp(6);
        r.addView(chev, cp);

        final long midId = id;
        k.tap(r, Kit.R_CTRL, () -> openDetail(midId));
        return r;
    }

    // ============ 详情 ============

    private void openDetail(final long id) {
        h.bg(() -> {
            JSONObject m = null, cons = null, logs = null, rech = null;
            Exception err = null;
            try {
                m = Api.get(h, "/api/members/" + id);
                cons = Api.get(h, "/api/members/consumes?member_id=" + id);
                logs = Api.get(h, "/api/members/points-log?member_id=" + id);
                rech = Api.get(h, "/api/members/recharges?member_id=" + id);
            } catch (Exception e) { err = e; }
            final JSONObject m2 = m, c2 = cons, l2 = logs, r2 = rech;
            final Exception e2 = err;
            h.ui(() -> {
                if (e2 != null) { h.toastErr(e2); return; }
                showDetailSheet(m2, c2, l2, r2);
            });
        });
    }

    private void showDetailSheet(JSONObject m, JSONObject cons, JSONObject logs, JSONObject rech) {
        if (m == null) return;
        final long id = m.optLong("id");
        LinearLayout c = k.col();

        // 档案头
        LinearLayout head = k.row();
        head.setGravity(Gravity.CENTER_VERTICAL);
        head.addView(k.avatar(m.optString("name", "—"), "member" + id, 44), new LinearLayout.LayoutParams(k.dp(44), k.dp(44)));
        LinearLayout.LayoutParams hmp = new LinearLayout.LayoutParams(0, -2, 1f);
        hmp.leftMargin = k.dp(11);
        LinearLayout hmid = k.col();
        LinearLayout hnm = k.row();
        hnm.setGravity(Gravity.CENTER_VERTICAL);
        hnm.addView(k.strong(m.optString("name", "—"), Kit.T_H2, th.TXT), new LinearLayout.LayoutParams(0, -2, 1f));
        hnm.addView(k.tag(m.optString("level", "普通会员"), th.ACC));
        hmid.addView(hnm);
        String phone = m.optString("phone", "");
        if (!phone.isEmpty()) hmid.addView(k.txt(phone, Kit.T_SM, th.SUB));
        head.addView(hmid, hmp);
        c.addView(head, k.full(12));

        // KPI
        LinearLayout k1 = k.row();
        k1.addView(k.statTile("积分余额", q(m.optDouble("points", 0)), th.BLUE, Ico.SPARKLES, "可抵现 / 兑换"), tile(true));
        k1.addView(k.statTile("储值余额", k.money(m.optDouble("balance", 0)), th.GREEN, Ico.WALLET, "消费时可抵扣"), tile(false));
        c.addView(k1, k.full(10));
        LinearLayout k2 = k.row();
        k2.addView(k.statTile("累计消费", k.money(m.optDouble("total_spent", 0)), th.ACC, Ico.RECEIPT, m.optInt("order_count", 0) + " 笔已确认"), tile(true));
        k2.addView(k.statTile("累计获得积分", q(m.optDouble("total_points", 0)), th.WARN, Ico.TREND_UP, "历史累计"), tile(false));
        c.addView(k2, k.full(12));

        // 操作
        LinearLayout ops = k.card();
        LinearLayout opsRow = k.row();
        opsRow.addView(k.iconBtn("积分调整", Ico.SPARKLES, () -> adjustPoints(id)), wt(true));
        opsRow.addView(k.iconBtn("储值充值", Ico.WALLET, () -> recharge(id)), wt(false));
        ops.addView(opsRow);
        c.addView(ops, k.full(12));

        // 消费记录
        c.addView(sectionTitle("消费记录"));
        c.addView(recordList(cons, "consumes"));
        // 积分记录
        c.addView(sectionTitle("积分记录"));
        c.addView(recordList(logs, "points"));
        // 储值记录
        c.addView(sectionTitle("储值记录"));
        c.addView(recordList(rech, "recharge"));

        h.showSheet(m.optString("name", "会员详情"), m.optString("phone", ""), c);
    }

    private View recordList(JSONObject resp, String kind) {
        LinearLayout col = k.col();
        JSONArray rows = resp == null ? null : resp.optJSONArray("rows");
        if (rows == null || rows.length() == 0) {
            col.addView(k.txt("暂无记录", Kit.T_CAP, th.DIM), k.fullTop(4));
            return col;
        }
        for (int i = 0; i < rows.length(); i++) {
            JSONObject it = rows.optJSONObject(i);
            if (it == null) continue;
            col.addView(recordRow(it, kind));
            if (i < rows.length() - 1) col.addView(k.divider());
        }
        return col;
    }

    private View recordRow(JSONObject it, String kind) {
        String title, sub, right;
        long ts = it.optLong("created_at", 0);
        if ("consumes".equals(kind)) {
            title = it.optString("code", "销售单");
            sub = k.ago(ts) + (it.optString("salesperson_name", "").isEmpty() ? "" : " · " + it.optString("salesperson_name"))
                + " · 得积分 " + q(it.optDouble("points_earned", 0));
            right = k.money(it.optDouble("total", 0));
        } else if ("points".equals(kind)) {
            double ch = it.optDouble("change", 0);
            title = (ch >= 0 ? "+" : "") + q(ch) + " 分";
            sub = (it.optString("reason", "").isEmpty() ? it.optString("ref_type", "") : it.optString("reason", ""))
                + " · " + k.ago(ts);
            right = "";
        } else { // recharge
            title = "充值 " + k.money(it.optDouble("amount", 0));
            String note = it.optString("note", "");
            sub = it.optString("method", "现金") + (note.isEmpty() ? "" : " · " + note) + " · " + k.ago(ts);
            right = "";
        }
        return k.listRow(null, 0, title, sub, right, null);
    }

    // ============ 新增会员 ============

    private void openNewMember() {
        LinearLayout c = k.col();
        final EditText name = k.field("会员姓名 / 名称");
        c.addView(name, k.full(10));
        final EditText phone = k.field("手机号（选填）");
        phone.setInputType(InputType.TYPE_CLASS_PHONE);
        c.addView(phone, k.full(10));
        c.addView(k.primaryBtn("创建会员", () -> {
            String nm = name.getText().toString().trim();
            if (nm.isEmpty()) { h.toast("请填写会员名称"); return; }
            doCreate(nm, phone.getText().toString().trim());
        }), k.fullTop(4));
        c.addView(k.txt("新建会员默认等级「普通会员」，初始积分 / 储值均为 0，可在详情中调整。", Kit.T_MICRO, th.DIM), k.fullTop(8));
        h.showSheet("新增会员", null, c);
    }

    private void doCreate(final String nm, final String ph) {
        h.bg(() -> {
            JSONObject resp = null;
            Exception err = null;
            try {
                JSONObject body = new JSONObject();
                body.put("name", nm);
                body.put("phone", ph);
                resp = Api.post(h, "/api/members", body);
            } catch (Exception e) { err = e; }
            final Exception ee = err;
            h.ui(() -> {
                if (ee != null) { h.toastErr(ee); return; }
                h.toast("会员已创建");
                h.hideSheet();
                load();
            });
        });
    }

    // ============ 积分调整 ============

    private void adjustPoints(final long id) {
        LinearLayout c = k.col();
        c.addView(k.txt("积分为可负向调整：扣减不会透支，余额不足时会被后端拒绝。", Kit.T_CAP, th.DIM), k.full(10));
        final EditText et = k.field("调整积分（正数增加，负数扣减）");
        et.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_SIGNED | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        et.setHint("例如 100 或 -50");
        c.addView(et, k.full(10));
        final EditText re = k.field("调整原因（选填）");
        c.addView(re, k.full(10));
        c.addView(k.primaryBtn("确定调整", () -> {
            double v;
            try { v = Double.parseDouble(et.getText().toString().trim()); }
            catch (Exception e) { h.toast("请输入调整数量"); return; }
            if (v == 0) { h.toast("调整数量不能为 0"); return; }
            doAdjust(id, v, re.getText().toString().trim());
        }), k.fullTop(4));
        h.showSheet("积分调整", null, c);
    }

    private void doAdjust(final long id, final double change, final String reason) {
        h.bg(() -> {
            Exception err = null;
            try {
                JSONObject body = new JSONObject();
                body.put("member_id", id);
                body.put("change", change);
                body.put("reason", reason);
                Api.post(h, "/api/members/adjust-points", body);
            } catch (Exception e) { err = e; }
            final Exception ee = err;
            h.ui(() -> {
                if (ee != null) { h.toastErr(ee); return; }
                h.toast("积分已调整");
                openDetail(id);   // 重新拉取并刷新详情浮层
            });
        });
    }

    // ============ 储值充值 ============

    private void recharge(final long id) {
        LinearLayout c = k.col();
        final EditText amt = k.field("充值金额");
        amt.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        c.addView(amt, k.full(10));

        final String[] methods = {"现金", "微信", "支付宝", "银行卡"};
        final String[] picked = {"现金"};
        LinearLayout chipRow = k.row();
        for (final String m : methods) {
            final TextView chip = k.chip(m, m.equals(picked[0]), () -> {
                picked[0] = m;
                // 重绘选择态：简单重建整行
                for (int i = 0; i < chipRow.getChildCount(); i++) {
                    View v = chipRow.getChildAt(i);
                    if (v instanceof TextView) {
                        boolean on = ((TextView) v).getText().toString().equals(picked[0]);
                        ((TextView) v).setBackground(on ? k.solid(th.ACC, Kit.R_PILL)
                            : k.roundStroke(Kit.R_PILL, th.PANEL2, th.hairline(), 1f));
                        ((TextView) v).setTextColor(on ? k.onAccent() : th.SUB);
                    }
                }
            });
            LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(-2, -2);
            clp.rightMargin = k.dp(8);
            chipRow.addView(chip, clp);
        }
        c.addView(k.txt("支付方式", Kit.T_CAP, th.DIM), k.fullTop(8));
        c.addView(chipRow, k.full(10));

        final EditText note = k.field("备注（选填）");
        c.addView(note, k.full(10));
        c.addView(k.primaryBtn("确认充值", () -> {
            double v;
            try { v = Double.parseDouble(amt.getText().toString().trim()); }
            catch (Exception e) { h.toast("请输入充值金额"); return; }
            if (v <= 0) { h.toast("充值金额必须大于 0"); return; }
            doRecharge(id, v, picked[0], note.getText().toString().trim());
        }), k.fullTop(4));
        h.showSheet("储值充值", null, c);
    }

    private void doRecharge(final long id, final double amount, final String method, final String note) {
        h.bg(() -> {
            Exception err = null;
            try {
                JSONObject body = new JSONObject();
                body.put("member_id", id);
                body.put("amount", amount);
                body.put("method", method);
                body.put("note", note);
                Api.post(h, "/api/members/recharge", body);
            } catch (Exception e) { err = e; }
            final Exception ee = err;
            h.ui(() -> {
                if (ee != null) { h.toastErr(ee); return; }
                h.toast("储值已充值");
                openDetail(id);
            });
        });
    }

    // ============ 工具 ============

    private LinearLayout.LayoutParams tile(boolean first) {
        LinearLayout.LayoutParams p = k.weight();
        if (first) p.rightMargin = k.dp(5); else p.leftMargin = k.dp(5);
        return p;
    }

    private LinearLayout.LayoutParams wt(boolean first) {
        LinearLayout.LayoutParams p = k.weight();
        if (!first) p.leftMargin = k.dp(8);
        return p;
    }

    private View sectionTitle(String t) {
        LinearLayout sh = k.sectionHeader(t);
        sh.setPadding(0, k.dp(12), 0, k.dp(2));
        return sh;
    }

    /** 数量友好显示：整数不带小数点，小数保留两位 */
    private static String q(double v) {
        if (Math.abs(v - Math.rint(v)) < 0.005) return String.valueOf((long) Math.rint(v));
        return String.format(Locale.CHINA, "%.2f", v);
    }
}
