package com.xiaomei.erp;

import android.view.View;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * 发票核销屏（v1.16.0 · 移动端发票核销闭环）
 *
 * 与网页端「财务管理 → 发票核销」同源，覆盖发票全生命周期：
 *   核销看板（未核销净额 / 逾期金额·张数 / 已核销 · 逾期催收 TOP）
 *   筛选（方向 销项/进项 · 核销状态 待核销/部分/已核销/已作废 · 仅看逾期）
 *   发票台账列表（金额 / 已核销 / 剩余 / 状态标签 / 逾期天数）
 *   详情抽屉：票面信息 + 核销流水 + 收款核销（直接核销 / 勾稽候选收款单）+ 反核销 + 作废
 *
 * 后端契约（已逐字段核对 index.js handler 与 store.js 实现）：
 *   GET  /api/invoices/summary                 → 看板
 *   GET  /api/invoices?direction=&settle=&overdue=&today=&limit=&offset= → 台账
 *   GET  /api/invoices/:id?today=              → 详情（invoice + settlements）
 *   POST /api/invoices/:id/settle              → 收款核销（amount/method/payment_id）
 *   GET  /api/invoices/:id/candidates          → 可勾稽收款单池
 *   POST /api/invoices/settlements/:id/void    → 反核销（留痕）
 *   POST /api/invoices/:id/void                → 作废（有有效核销时后端拦截）
 *
 * 派生字段（remain / settle_status / overdue_days）全部在客户端按 amount−settled_amt 与
 * due_date 本地计算，不依赖后端 decorateInvoice 的命名字段，规避「字段名写错静默失效」。
 */
public class ScreenInvoice {
    private final MainActivity h;
    private final Kit k;
    private final XTheme th;

    private LinearLayout boardWrap;
    private LinearLayout listWrap;

    private String fDir = "";          // ""=全部, out=销项, in=进项
    private String fSettle = "";       // ""=全部, unsettled, partial, settled, void
    private boolean fOverdue = false;
    private int offset = 0;
    private static final int PAGE = 60;
    private boolean loading = false;

    private long pickPayId = -1;       // 核销时勾稽的收款单 id（-1 表示直接核销）

    public static View build(MainActivity h, Object arg) {
        return new ScreenInvoice(h).assemble();
    }

    private ScreenInvoice(MainActivity h) { this.h = h; this.k = h.k; this.th = h.th; }

    private View assemble() {
        LinearLayout page = k.page();
        page.setPadding(k.dp(16), k.dp(10), k.dp(16), k.dp(96));
        LinearLayout body = k.col();
        page.addView(body);

        body.addView(filterBar());

        boardWrap = k.col();
        body.addView(boardWrap);
        body.addView(k.section("发票台账"), k.fullTop(14));
        listWrap = k.col();
        body.addView(listWrap);

        offset = 0;
        loadBoard();
        loadList();

        h.setRefresh(() -> { offset = 0; loadBoard(); loadList(); });
        return k.scroll(page);
    }

    // ==================== 筛选 ====================

    private LinearLayout filterBar() {
        LinearLayout wrap = k.card();
        wrap.addView(k.section("筛选"));
        wrap.addView(k.txt("方向", Kit.T_MICRO, th.DIM), k.fullTop(8));
        final LinearLayout dr = k.row();
        buildDirRow(dr);
        wrap.addView(dr, k.fullTop(4));
        wrap.addView(k.txt("核销状态", Kit.T_MICRO, th.DIM), k.fullTop(8));
        final LinearLayout sr = k.row();
        buildSettleRow(sr);
        wrap.addView(sr, k.fullTop(4));
        final LinearLayout odRow = k.row();
        final TextView ov = k.chip("仅看逾期", fOverdue, () -> redrawOverdue(odRow));
        odRow.addView(ov);
        wrap.addView(odRow, k.fullTop(8));
        return wrap;
    }

    private void buildDirRow(LinearLayout row) {
        final String[][] opts = {{"全部", ""}, {"销项", "out"}, {"进项", "in"}};
        row.removeAllViews();
        for (String[] op : opts) {
            final boolean sel = op[1].equals(fDir);
            TextView chip = k.chip(op[0], sel, () -> { fDir = op[1]; buildDirRow(row); offset = 0; loadList(); });
            row.addView(chip, k.weightGap(8));
        }
    }

    private void buildSettleRow(LinearLayout row) {
        final String[][] opts = {{"全部", ""}, {"待核销", "unsettled"}, {"部分", "partial"}, {"已核销", "settled"}, {"已作废", "void"}};
        row.removeAllViews();
        for (String[] op : opts) {
            final boolean sel = op[1].equals(fSettle);
            TextView chip = k.chip(op[0], sel, () -> { fSettle = op[1]; buildSettleRow(row); offset = 0; loadList(); });
            row.addView(chip, k.weightGap(6));
        }
    }

    private void redrawOverdue(LinearLayout odRow) {
        odRow.removeAllViews();
        final TextView nov = k.chip("仅看逾期", fOverdue, () -> {
            fOverdue = !fOverdue;
            redrawOverdue(odRow);
            offset = 0;
            loadList();
        });
        odRow.addView(nov);
    }

    // ==================== 看板 ====================

    private void loadBoard() {
        final String today = todayStr();
        h.bg(() -> {
            JSONObject sum = null;
            try { sum = Api.get(h, "/api/invoices/summary?today=" + today); } catch (Exception ignore) {}
            final JSONObject s = sum;
            h.ui(() -> {
                boardWrap.removeAllViews();
                if (s == null) { boardWrap.addView(k.txt("看板加载失败，请下拉重试", Kit.T_SM, th.DIM)); return; }
                renderBoard(s);
            });
        });
    }

    private void renderBoard(JSONObject s) {
        boardWrap.addView(k.sectionHeader("核销看板"));
        JSONObject od = s.optJSONObject("overdue");
        double net = s.optDouble("net_remain", 0);
        double odAmt = od == null ? 0 : od.optDouble("amount", 0);
        int odCnt = od == null ? 0 : od.optInt("count", 0);
        LinearLayout g = k.row();
        g.addView(k.statTile("未核销净额", k.money(Math.abs(net)), net >= 0 ? th.UP : th.DOWN, "", "销项 − 进项"), k.weight());
        g.addView(k.statTile("逾期金额", k.money(odAmt), th.DANGER, "", "需催收"), k.weightGap(0));
        boardWrap.addView(g, k.fullTop(10));
        LinearLayout g2 = k.row();
        g2.addView(k.statTile("逾期张数", String.valueOf(odCnt), th.WARN, "", "到期未结清"), k.weight());
        g2.addView(k.statTile("已核销", String.valueOf(s.optInt("settled_cnt", 0)), th.OK, "", "全部结清"), k.weightGap(0));
        boardWrap.addView(g2, k.fullTop(8));

        JSONArray top = od == null ? null : od.optJSONArray("top");
        if (top != null && top.length() > 0) {
            boardWrap.addView(k.sectionHeader("逾期催收 TOP"), k.fullTop(10));
            int n = Math.min(top.length(), 5);
            for (int i = 0; i < n; i++) {
                final JSONObject t = top.optJSONObject(i);
                if (t == null) continue;
                final long id = t.optLong("id", 0);
                LinearLayout row = k.row();
                row.addView(k.strong(t.optString("party", "") + " · " + t.optString("code", ""), Kit.T_BODY, th.TXT), k.weight());
                row.addView(k.txt("剩 " + k.money(t.optDouble("remain", 0)) + " · " + t.optInt("overdue_days", 0) + "天", Kit.T_SM, th.DANGER));
                k.tap(row, 12f, () -> openDetail(id));
                boardWrap.addView(row, k.fullTop(6));
            }
        }
    }

    // ==================== 列表 ====================

    private void loadList() {
        if (loading) return;
        loading = true;
        final boolean first = (offset == 0);
        final String today = todayStr();
        StringBuilder q = new StringBuilder("/api/invoices?today=" + today + "&limit=" + PAGE + "&offset=" + offset);
        if (!fDir.isEmpty()) q.append("&direction=").append(fDir);
        if (!fSettle.isEmpty()) q.append("&settle=").append(fSettle);
        if (fOverdue) q.append("&overdue=1");
        h.bg(() -> {
            JSONObject r = null;
            int total = 0;
            try { r = Api.get(h, q.toString()); total = r == null ? 0 : r.optInt("hit_total", 0); } catch (Exception ignore) {}
            final JSONObject resp = r;
            final int tt = total;
            h.ui(() -> {
                loading = false;
                if (first) listWrap.removeAllViews();
                if (resp == null) {
                    if (first) listWrap.addView(k.txt("加载失败，请下拉重试", Kit.T_SM, th.DIM), k.fullTop(10));
                    if (first) h.doneRefresh();
                    return;
                }
                JSONArray rows = resp.optJSONArray("rows");
                if (rows == null || rows.length() == 0) {
                    if (first) listWrap.addView(k.txt("当前筛选下暂无发票", Kit.T_SM, th.DIM), k.fullTop(10));
                    if (first) h.doneRefresh();
                    return;
                }
                for (int i = 0; i < rows.length(); i++) {
                    listWrap.addView(invRow(rows.optJSONObject(i)), k.fullTop(10));
                }
                offset += rows.length();
                if (offset < tt) {
                    listWrap.addView(k.ghostBtn("加载更多", () -> loadList()), k.fullTop(10));
                }
                if (first) h.doneRefresh();
            });
        });
    }

    private LinearLayout invRow(JSONObject inv) {
        double amt = inv.optDouble("amount", 0);
        double rem = remainOf(inv);
        String st = statusOf(inv);
        LinearLayout card = k.card();
        LinearLayout top = k.row();
        top.addView(k.strong(inv.optString("code", ""), Kit.T_BODY, th.TXT), k.weight());
        top.addView(k.tag(dirLabel(inv.optString("direction", "")), inv.optString("direction", "").equals("in") ? th.BLUE : th.GREEN));
        top.addView(k.tag(stLabel(st), statusColor(st)), k.weightGap(6));
        card.addView(top);
        card.addView(k.txt(inv.optString("customer_name", ""), Kit.T_SM, th.SUB), k.fullTop(4));
        LinearLayout bot = k.row();
        bot.addView(k.txt("金额 " + k.money(amt), Kit.T_SM, th.SUB));
        bot.addView(k.txt("已核 " + k.money(inv.optDouble("settled_amt", 0)), Kit.T_SM, th.SUB), k.weightGap(8));
        bot.addView(k.txt("剩 " + k.money(rem), Kit.T_SM, rem > 0.005 ? th.DANGER : th.OK));
        card.addView(bot, k.fullTop(6));
        int od = overdueDays(inv.optString("due_date", ""), todayStr());
        if (od > 0 && !"void".equals(st)) {
            card.addView(k.txt("已逾期 " + od + " 天", Kit.T_CAP, th.DANGER), k.fullTop(4));
        }
        final long id = inv.optLong("id", 0);
        k.tap(card, 12f, () -> openDetail(id));
        return card;
    }

    // ==================== 详情 ====================

    private void openDetail(long id) {
        final String today = todayStr();
        h.bg(() -> {
            JSONObject r = null;
            try { r = Api.get(h, "/api/invoices/" + id + "?today=" + today); } catch (Exception ignore) {}
            final JSONObject resp = r;
            h.ui(() -> {
                if (resp == null || !resp.has("invoice")) { h.toast("发票不存在或加载失败"); return; }
                renderDetail(resp.optJSONObject("invoice"), resp.optJSONArray("settlements"));
            });
        });
    }

    private void renderDetail(JSONObject inv, JSONArray settlements) {
        LinearLayout c = k.col();
        c.addView(k.strong(inv.optString("code", "") + " · " + dirLabel(inv.optString("direction", "")), Kit.T_H3, th.TXT));
        c.addView(k.txt(stLabel(statusOf(inv)), Kit.T_SM, statusColor(statusOf(inv))), k.fullTop(4));
        c.addView(k.kvRow("客户/单位", inv.optString("customer_name", "")), k.fullTop(8));
        c.addView(k.kvRow("票面金额", k.money(inv.optDouble("amount", 0))));
        c.addView(k.kvRow("已核销", k.money(inv.optDouble("settled_amt", 0))));
        c.addView(k.kvRow("剩余可核销", k.money(remainOf(inv))), k.fullTop(2));
        c.addView(k.kvRow("开票日期", inv.optString("invoice_date", "")));
        c.addView(k.kvRow("到期日", inv.optString("due_date", "")));
        c.addView(k.kvRow("发票号码", inv.optString("invoice_no", "")));

        c.addView(k.sectionHeader("核销流水"), k.fullTop(12));
        if (settlements == null || settlements.length() == 0) {
            c.addView(k.txt("暂无核销记录", Kit.T_CAP, th.DIM), k.fullTop(6));
        } else {
            for (int i = 0; i < settlements.length(); i++) {
                final JSONObject s = settlements.optJSONObject(i);
                if (s == null) continue;
                final long sid = s.optLong("id", 0);
                LinearLayout sr = k.row();
                String txt = k.money(s.optDouble("amount", 0)) + " · " + s.optString("method", "")
                        + (s.optLong("payment_id", 0) > 0 ? " · 勾稽收款" : "")
                        + (s.optInt("voided", 0) == 1 ? " · 已反核销" : "");
                sr.addView(k.txt(txt, Kit.T_SM, s.optInt("voided", 0) == 1 ? th.DIM : th.SUB), k.weight());
                if (s.optInt("voided", 0) != 1) {
                    sr.addView(k.textBtn("反核销", th.WARN, () -> doReverse(sid, inv)));
                }
                c.addView(sr, k.fullTop(6));
            }
        }

        double rem = remainOf(inv);
        String st = statusOf(inv);
        if (!"void".equals(st) && rem > 0.005) {
            c.addView(k.primaryBtn("收款核销", () -> openSettleForm(inv)), k.fullTop(14));
        }
        if (!"void".equals(st)) {
            c.addView(k.ghostBtn("作废发票", () -> doVoid(inv)), k.fullTop(10));
        }
        h.showSheet("发票核销", inv.optString("code", ""), c);
    }

    // ==================== 收款核销表单 ====================

    private void openSettleForm(final JSONObject inv) {
        pickPayId = -1;
        final double rem = remainOf(inv);
        LinearLayout c = k.col();
        c.addView(k.strong("收款核销", Kit.T_H3, th.TXT));
        c.addView(k.txt("发票 " + inv.optString("code", "") + " · 剩余可核销 " + k.money(rem), Kit.T_SM, th.SUB), k.fullTop(6));
        final EditText amtEt = k.field("核销金额（默认剩余）");
        amtEt.setText(k.yuan(rem));
        c.addView(amtEt, k.fullTop(10));
        c.addView(k.txt("收款方式", Kit.T_MICRO, th.DIM), k.fullTop(10));
        final LinearLayout mr = k.row();
        final String[][] methods = {{"银行转账", "银行转账"}, {"现金", "现金"}, {"微信", "微信"}, {"支付宝", "支付宝"}, {"支票", "支票"}};
        final String[] method = {"银行转账"};
        buildMethodRow(mr, methods, method);
        c.addView(mr, k.fullTop(4));
        c.addView(k.sectionHeader("可勾稽收款单"), k.fullTop(12));
        c.addView(k.txt("不选则直接核销已收款项（不挂收款单）", Kit.T_CAP, th.DIM), k.fullTop(4));
        final LinearLayout candWrap = k.col();
        c.addView(candWrap, k.fullTop(6));
        h.bg(() -> {
            JSONObject cr = null;
            try { cr = Api.get(h, "/api/invoices/" + inv.optLong("id", 0) + "/candidates"); } catch (Exception ignore) {}
            final JSONObject cres = cr;
            h.ui(() -> {
                if (cres == null) { candWrap.addView(k.txt("候选加载失败", Kit.T_CAP, th.DIM)); return; }
                JSONArray rows = cres.optJSONArray("rows");
                if (rows == null || rows.length() == 0) {
                    candWrap.addView(k.txt("暂无未认领的收款单", Kit.T_CAP, th.DIM));
                } else {
                    redrawCandidates(candWrap, rows, -1);
                }
            });
        });
        c.addView(k.primaryBtn("✓ 确认核销", () -> doSettle(inv, amtEt, method[0])), k.fullTop(14));
        c.addView(k.textBtn("返回", th.DIM, () -> openDetail(inv.optLong("id", 0))), k.fullTop(8));
        h.showSheet("收款核销", inv.optString("code", ""), c);
    }

    private void buildMethodRow(LinearLayout row, final String[][] opts, final String[] method) {
        row.removeAllViews();
        for (String[] op : opts) {
            final boolean sel = op[1].equals(method[0]);
            TextView chip = k.chip(op[0], sel, () -> { method[0] = op[1]; buildMethodRow(row, opts, method); });
            row.addView(chip, k.weightGap(6));
        }
    }

    private void redrawCandidates(LinearLayout wrap, final JSONArray rows, final long picked) {
        pickPayId = picked;
        wrap.removeAllViews();
        for (int i = 0; i < rows.length(); i++) {
            final JSONObject p = rows.optJSONObject(i);
            if (p == null) continue;
            final long pid = p.optLong("id", -1);
            TextView chip = k.chip(p.optString("party_name", "") + " · " + k.money(p.optDouble("available", 0)),
                    pid == picked, () -> redrawCandidates(wrap, rows, pid));
            wrap.addView(chip, k.fullTop(6));
        }
    }

    private void doSettle(final JSONObject inv, final EditText amtEt, final String method) {
        double amt;
        try { amt = Double.parseDouble(amtEt.getText().toString().trim()); } catch (Exception e) { amt = 0; }
        if (!(amt > 0)) { h.toast("请输入大于 0 的核销金额"); return; }
        k.hideKb(amtEt);
        final double fa = amt;
        h.toast("核销中…");
        h.bg(() -> {
            try {
                JSONObject b = new JSONObject();
                b.put("amount", fa);
                b.put("method", method);
                if (pickPayId > 0) b.put("payment_id", pickPayId);
                JSONObject r = Api.post(h, "/api/invoices/" + inv.optLong("id", 0) + "/settle", b);
                if (r != null && r.optBoolean("ok", false)) {
                    h.ui(() -> { h.toast("已核销 " + k.money(fa)); h.hideSheet(); openDetail(inv.optLong("id", 0)); });
                } else {
                    final String err = r == null ? "核销失败" : r.optString("error", "核销失败");
                    h.ui(() -> h.toast(err));
                }
            } catch (Api.ApiException e) { h.ui(() -> h.toast(e.getMessage())); }
              catch (Exception e) { h.ui(() -> h.toastErr(e)); }
        });
    }

    private void doReverse(final long sid, final JSONObject inv) {
        h.bg(() -> {
            try {
                JSONObject r = Api.post(h, "/api/invoices/settlements/" + sid + "/void", new JSONObject().put("reason", "移动端反核销"));
                if (r != null && r.optBoolean("ok", false)) {
                    h.ui(() -> { h.toast("已反核销"); openDetail(inv.optLong("id", 0)); });
                } else {
                    final String err = r == null ? "反核销失败" : r.optString("error", "反核销失败");
                    h.ui(() -> h.toast(err));
                }
            } catch (Api.ApiException e) { h.ui(() -> h.toast(e.getMessage())); }
              catch (Exception e) { h.ui(() -> h.toastErr(e)); }
        });
    }

    private void doVoid(final JSONObject inv) {
        h.bg(() -> {
            try {
                JSONObject r = Api.post(h, "/api/invoices/" + inv.optLong("id", 0) + "/void", new JSONObject().put("reason", "移动端作废"));
                if (r != null && r.optBoolean("ok", false)) {
                    h.ui(() -> { h.toast("已作废"); h.hideSheet(); openDetail(inv.optLong("id", 0)); });
                } else {
                    final String err = r == null ? "作废失败" : r.optString("error", "作废失败");
                    h.ui(() -> h.toast(err));
                }
            } catch (Api.ApiException e) { h.ui(() -> h.toast(e.getMessage())); }
              catch (Exception e) { h.ui(() -> h.toastErr(e)); }
        });
    }

    // ==================== 派生字段（本地计算） ====================

    private String todayStr() { return new SimpleDateFormat("yyyy-MM-dd", Locale.CHINA).format(new Date()); }

    private double remainOf(JSONObject inv) { return Math.max(0, inv.optDouble("amount", 0) - inv.optDouble("settled_amt", 0)); }

    private String statusOf(JSONObject inv) {
        if ("void".equals(inv.optString("status", ""))) return "void";
        double amt = inv.optDouble("amount", 0);
        double settled = inv.optDouble("settled_amt", 0);
        if (settled <= 0.005) return "unsettled";
        if (settled + 0.005 < amt) return "partial";
        return "settled";
    }

    private int overdueDays(String due, String today) {
        if (due == null || due.isEmpty()) return 0;
        try {
            SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd", Locale.CHINA);
            Date d = f.parse(due); Date t = f.parse(today);
            if (d == null || t == null) return 0;
            long days = (t.getTime() - d.getTime()) / 86400000L;
            return days > 0 ? (int) days : 0;
        } catch (Exception e) { return 0; }
    }

    private String dirLabel(String d) { return "in".equals(d) ? "进项" : "out".equals(d) ? "销项" : "—"; }
    private String stLabel(String st) {
        switch (st) {
            case "unsettled": return "待核销";
            case "partial": return "部分核销";
            case "settled": return "已核销";
            case "void": return "已作废";
            default: return st;
        }
    }
    private int statusColor(String st) {
        switch (st) {
            case "unsettled": return th.WARN;
            case "partial": return th.ACC_HI;
            case "settled": return th.OK;
            case "void": return th.DIM;
            default: return th.SUB;
        }
    }
}
