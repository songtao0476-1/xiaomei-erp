package com.xiaomei.erp;

import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.net.URLEncoder;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;

/**
 * 序列号追溯屏（v1.9.5 · 手机端补齐「一物一码」能力）
 *
 * 工程机械行业「一物一码」核心场景：用 EDA51 工业扫码枪扫设备序列号，
 * 即时拉出该件的全链路档案（商品 / 批次 / 仓库 / 往来单位 / 装机设备）、
 * 出入库与售后事件时间线、同批次兄弟件（召回排查）、质保到期状态。
 *
 * 数据全部取自 /api/serials 系列接口，与网页端、小程序端同口径：
 *   /api/serials/stats     状态分布 + 质保临期/过期 + 已追踪商品数
 *   /api/serials           列表（q 搜索 / status 筛选 / 分页）
 *   /api/serials/trace     单件档案 + 事件流水 + 兄弟件 + 质保
 */
public class ScreenSerial {

    private final MainActivity h;
    private final Kit k;
    private final XTheme th;

    /** 序列号状态机（与后端 SERIAL_STATUS 同口径，单一真相镜像，避免两端漂移） */
    private static final String[][] STATUS_DEFS = {
        {"instock",   "在库"},
        {"sold",      "已售"},
        {"installed", "已装机"},
        {"service",   "售后中"},
        {"returned",  "已退回"},
        {"scrap",     "已报废"},
    };

    private String q = "";
    private String statusFilter = "";          // 空串 = 全部
    private int page = 1;
    private boolean loading = false;
    private boolean noMore = false;
    private final List<JSONObject> rows = new ArrayList<>();
    private int total = 0;

    private LinearLayout statsBox, listBox, footBox, chipsBox;
    private EditText searchEt;

    public static View build(MainActivity h, Object arg) {
        return new ScreenSerial(h).assemble();
    }

    private ScreenSerial(MainActivity h) {
        this.h = h;
        this.k = h.k;
        this.th = h.th;
    }

    private View assemble() {
        LinearLayout root = k.page();      // 勿命名 page：会遮蔽 int 字段 page（页码）
        root.setPadding(k.dp(16), k.dp(10), k.dp(16), k.dp(96));
        final LinearLayout body = k.col();
        root.addView(body);

        // —— 状态分布 KPI ——
        body.addView(k.sectionHeader("序列号概览", "一物一码 · 状态分布", null));
        statsBox = k.col();
        body.addView(statsBox, k.full(14));

        // —— 搜索 + 扫码 ——
        body.addView(k.sectionHeader("序列号查询", "扫设备序列号查全链路", null));
        LinearLayout searchCard = k.card();
        searchCard.setPadding(k.dp(10), k.dp(10), k.dp(10), k.dp(10));
        searchEt = k.field("输入或扫描序列号 / SN / 条码");
        searchEt.setSingleLine(true);
        LinearLayout sr = k.row();
        sr.addView(searchEt, new LinearLayout.LayoutParams(0, -2, 1f));
        TextView scanBtn = k.ghostBtn("扫码", this::openScanSheet);
        LinearLayout.LayoutParams sbp = new LinearLayout.LayoutParams(-2, -2);
        sbp.leftMargin = k.dp(8);
        sr.addView(scanBtn, sbp);
        searchCard.addView(sr);
        searchCard.addView(k.primaryBtn("查询", this::doSearch), k.fullTop(8));
        body.addView(searchCard, k.full(14));

        // —— 状态筛选 ——
        chipsBox = k.row();
        body.addView(chipsBox, k.full(10));
        renderChips();

        // —— 列表 ——
        listBox = k.col();
        body.addView(listBox, k.full(12));
        footBox = k.col();
        body.addView(footBox, k.full(0));

        loadStats();
        load(true);

        // EDA51 硬件扫描键 → 直接查追溯
        h.setScanConsumer(new Consumer<String>() {
            @Override public void accept(String code) { onHardwareScan(code); }
        });

        h.setRefresh(() -> { page = 1; noMore = false; rows.clear(); loadStats(); load(true); });
        return k.scroll(root);
    }

    /** 硬件扫码结果（EDA51 扫描键）：填框并拉追溯 */
    private void onHardwareScan(String code) {
        String cd = code == null ? "" : code.trim();
        if (cd.isEmpty()) return;
        if (searchEt != null) searchEt.setText(cd);
        traceSheet(cd);
    }

    private void renderChips() {
        if (chipsBox == null) return;
        chipsBox.removeAllViews();
        String[] keys = {"", "instock", "sold", "installed", "service", "returned", "scrap"};
        for (int i = 0; i < keys.length; i++) {
            final String fk = keys[i];
            String label = fk.isEmpty() ? "全部" : statusLabel(fk);
            TextView ch = k.chip(label, fk.equals(statusFilter), new Runnable() {
                @Override public void run() {
                    statusFilter = fk; page = 1; noMore = false; rows.clear();
                    renderChips(); load(true);
                }
            });
            LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(-2, -2);
            if (i > 0) cp.leftMargin = k.dp(7);
            chipsBox.addView(ch, cp);
        }
    }

    private void doSearch() {
        q = searchEt.getText().toString().trim();
        page = 1; noMore = false; rows.clear();
        load(true);
    }

    private void openScanSheet() {
        final Kit k = h.k;
        LinearLayout c = k.col();
        c.addView(k.txt("用 EDA51 扫描键扫序列号，或手动输入后查询。", Kit.T_MICRO, th.DIM), k.full(12));
        final EditText et = k.field("序列号 / SN");
        et.setSingleLine(true);
        c.addView(et, k.full(12));
        c.addView(k.primaryBtn("查询追溯", new Runnable() {
            @Override public void run() {
                String cd = et.getText().toString().trim();
                if (cd.isEmpty()) { h.toast("请输入序列号"); return; }
                h.hideSheet();
                if (searchEt != null) searchEt.setText(cd);
                traceSheet(cd);
            }
        }), k.fullTop(8));
        h.showSheet("序列号追溯", "一物一码全链路", c);
    }

    // ============================================================
    //  状态分布
    // ============================================================
    private void loadStats() {
        h.bg(new Runnable() { @Override public void run() {
            JSONObject s = null;
            try { s = Api.get(h, "/api/serials/stats?due_days=30"); } catch (Exception ignore) { }
            final JSONObject st = s;
            h.ui(new Runnable() { @Override public void run() { renderStats(st); } });
        }});
    }

    private void renderStats(JSONObject st) {
        if (statsBox == null) return;
        statsBox.removeAllViews();
        LinearLayout card = k.card();
        card.setPadding(k.dp(10), k.dp(8), k.dp(10), k.dp(8));
        if (st == null) { card.addView(k.txt("概览加载失败", Kit.T_CAP, th.DIM)); statsBox.addView(card); return; }
        JSONObject dist = st.optJSONObject("dist");
        addKpi(card, new String[]{"序列号总数", "已追踪商品"},
            new String[]{String.valueOf(st.optInt("total")), String.valueOf(st.optInt("trackedProducts"))});
        addKpi(card, new String[]{"在库", "已售", "已装机"},
            new String[]{String.valueOf(distInt(dist, "instock")), String.valueOf(distInt(dist, "sold")),
                String.valueOf(distInt(dist, "installed"))});
        addKpi(card, new String[]{"售后中", "已退回", "已报废"},
            new String[]{String.valueOf(distInt(dist, "service")), String.valueOf(distInt(dist, "returned")),
                String.valueOf(distInt(dist, "scrap"))});
        LinearLayout r = k.row(); r.setPadding(0, k.dp(8), 0, 0);
        r.addView(kpiCell("质保临期", String.valueOf(st.optInt("warrantyDue")), th.WARN), weight());
        r.addView(kpiCell("质保过期", String.valueOf(st.optInt("warrantyExpired")), th.DANGER), weight());
        card.addView(r);
        statsBox.addView(card);
    }

    private void addKpi(LinearLayout card, String[] labels, String[] vals) {
        LinearLayout r = k.row(); r.setPadding(0, k.dp(8), 0, 0);
        for (int i = 0; i < labels.length; i++) {
            r.addView(kpiCell(labels[i], vals[i], th.TXT), weight());
        }
        card.addView(r);
    }

    private LinearLayout kpiCell(String label, String value, int color) {
        LinearLayout c = k.col(); c.setGravity(Gravity.CENTER);
        c.addView(k.txt(label, Kit.T_MICRO, th.DIM));
        TextView v = k.num(value, Kit.T_H3, color, true);
        v.setPadding(0, k.dp(3), 0, 0);
        c.addView(v);
        return c;
    }

    private static LinearLayout.LayoutParams weight() { return new LinearLayout.LayoutParams(0, -2, 1f); }

    private static int distInt(JSONObject dist, String key) {
        return dist == null ? 0 : dist.optInt(key, 0);
    }

    // ============================================================
    //  列表
    // ============================================================
    private void load(final boolean reset) {
        if (loading) return;
        loading = true;
        if (reset) {
            footBox.removeAllViews();
            listBox.removeAllViews();
            listBox.addView(k.skeletonCard());
        } else {
            footBox.addView(k.txt("加载中…", Kit.T_MICRO, th.DIM));
        }
        h.bg(new Runnable() { @Override public void run() {
            StringBuilder sb = new StringBuilder("/api/serials?page=" + page + "&page_size=50");
            if (!q.isEmpty()) sb.append("&q=").append(enc(q));
            if (!statusFilter.isEmpty()) sb.append("&status=").append(statusFilter);
            JSONObject o = null; String err = null;
            try { o = Api.get(h, sb.toString()); } catch (Exception e) { err = e.getMessage(); }
            final JSONObject oo = o; final String ee = err;
            h.ui(new Runnable() { @Override public void run() {
                loading = false; h.doneRefresh();
                if (reset) listBox.removeAllViews();
                if (ee != null) { listBox.addView(k.txt(ee, Kit.T_SM, th.DANGER)); renderFoot(); return; }
                JSONArray rs = oo.optJSONArray("rows");
                total = oo.optInt("total", 0);
                if (rs == null || rs.length() == 0) {
                    if (reset) listBox.addView(k.emptyState(Ico.TAG, "暂无序列号",
                        q.isEmpty() ? "该账套尚未登记序列号，可从网页端批量登记。" : "未匹配到「" + q + "」",
                        null, null));
                    noMore = true; renderFoot(); return;
                }
                for (int i = 0; i < rs.length(); i++) {
                    JSONObject it = rs.optJSONObject(i);
                    if (it == null) continue;
                    rows.add(it);
                    listBox.addView(rowView(it));
                }
                noMore = rows.size() >= total;
                renderFoot();
            }});
        }});
    }

    private View rowView(final JSONObject it) {
        final String sn = it.optString("sn");
        String prod = it.optString("product_name");
        String st = it.optString("status");
        String subtitle = (prod.isEmpty() ? "未关联商品" : prod) + "　·　" + statusLabel(st);
        String extra = dash(it.optString("warehouse_name"))
            + (it.optString("batch_no").isEmpty() ? "" : "　批 " + it.optString("batch_no"));
        return k.listRow(Ico.TAG, statusColor(st), sn, subtitle, extra, new Runnable() {
            @Override public void run() { traceSheet(sn); }
        });
    }

    private void renderFoot() {
        if (footBox == null) return;
        footBox.removeAllViews();
        if (!noMore) {
            footBox.addView(k.ghostBtn("加载更多（" + rows.size() + "/" + total + "）",
                new Runnable() { @Override public void run() { page++; load(false); } }), k.fullTop(10));
        } else if (rows.size() > 0) {
            footBox.addView(k.txt("已加载全部 " + total + " 条", Kit.T_MICRO, th.DIM), k.fullTop(8));
        }
    }

    // ============================================================
    //  单件追溯抽屉
    // ============================================================
    private void traceSheet(final String sn) {
        final Kit k = h.k;
        LinearLayout c = k.col();
        c.addView(k.txt("查询中…", Kit.T_SM, th.DIM));
        h.showSheet("序列号追溯", sn, c);
        h.bg(new Runnable() { @Override public void run() {
            JSONObject o = null; String err = null;
            try { o = Api.get(h, "/api/serials/trace?sn=" + enc(sn)); } catch (Exception e) { err = e.getMessage(); }
            final JSONObject oo = o; final String ee = err;
            h.ui(new Runnable() { @Override public void run() {
                LinearLayout c2 = k.col();
                if (ee != null) {
                    c2.addView(k.txt(ee, Kit.T_SM, th.DANGER));
                    c2.addView(k.ghostBtn("重试", new Runnable() { @Override public void run() { traceSheet(sn); } }), k.fullTop(12));
                    if (h.overlay().getVisibility() == View.VISIBLE) h.showSheet("序列号追溯", sn, c2);
                    return;
                }
                if (oo == null || oo.optJSONObject("serial") == null) {
                    c2.addView(k.emptyState(Ico.SEARCH, "未找到该序列号",
                        "账套内没有「" + sn + "」，请确认或先在网页端登记。", null, null));
                    if (h.overlay().getVisibility() == View.VISIBLE) h.showSheet("序列号追溯", sn, c2);
                    return;
                }
                renderTrace(c2, oo);
                if (h.overlay().getVisibility() == View.VISIBLE) h.showSheet("序列号追溯", sn, c2);
            }});
        }});
    }

    private void renderTrace(LinearLayout c, JSONObject o) {
        JSONObject s = o.optJSONObject("serial");
        // —— 档案卡 ——
        LinearLayout card = k.card();
        card.setPadding(k.dp(12), k.dp(12), k.dp(12), k.dp(12));
        card.addView(k.strong(s.optString("product_name", "未关联商品"), Kit.T_H3, th.TXT));
        card.addView(k.txt("SN " + dash(s.optString("sn")), Kit.T_MICRO, th.DIM), k.fullTop(4));
        LinearLayout stRow = k.row(); stRow.setPadding(0, k.dp(8), 0, 0);
        stRow.addView(k.tag(statusLabel(s.optString("status")), statusColor(s.optString("status"))));
        if (!s.optString("material_code").isEmpty()) {
            stRow.addView(k.txt("　物料 " + s.optString("material_code"), Kit.T_SM, th.SUB));
        }
        card.addView(stRow);
        addKV(card, "规格", dash(s.optString("spec")));
        addKV(card, "单位", dash(s.optString("unit")));
        addKV(card, "所在仓库", dash(s.optString("warehouse_name")));
        addKV(card, "批次", dash(s.optString("batch_no")));
        addKV(card, "往来单位", dash(s.optString("party_name")));
        if (!s.optString("machine_no").isEmpty()) {
            addKV(card, "装机设备", s.optString("machine_no")
                + (s.optString("chassis_no").isEmpty() ? "" : "　底盘 " + s.optString("chassis_no"))
                + (s.optString("engine_no").isEmpty() ? "" : "　发动机 " + s.optString("engine_no")));
        }
        addKV(card, "入库凭证", dash(s.optString("in_ref")));
        addKV(card, "出库凭证", dash(s.optString("out_ref")));
        c.addView(card, k.full(0));

        // —— 质保卡 ——
        JSONObject w = o.optJSONObject("warranty");
        if (w != null && !w.optString("until").isEmpty()) {
            LinearLayout wc = k.card(); wc.setPadding(k.dp(12), k.dp(10), k.dp(12), k.dp(10));
            boolean expired = w.optBoolean("expired", false);
            wc.addView(k.strong("质保到期 " + w.optString("until"), Kit.T_H3, expired ? th.DANGER : th.OK));
            wc.addView(k.txt(expired ? "已过期，可发起索赔 / 催收" : "在保期内", Kit.T_MICRO, expired ? th.DANGER : th.OK), k.fullTop(4));
            c.addView(wc, k.full(0));
        }

        // —— 事件时间线 ——
        JSONArray ev = o.optJSONArray("events");
        if (ev != null && ev.length() > 0) {
            c.addView(k.sectionHeader("全链路事件", ev.length() + " 条", null), k.fullTop(12));
            LinearLayout ec = k.card(); ec.setPadding(k.dp(10), k.dp(8), k.dp(10), k.dp(8));
            for (int i = 0; i < ev.length(); i++) {
                JSONObject e = ev.optJSONObject(i);
                if (e == null) continue;
                if (i > 0) ec.addView(k.divider());
                LinearLayout er = k.row(); er.setPadding(0, k.dp(6), 0, 0);
                LinearLayout em = k.col();
                em.addView(k.strong(eventLabel(e.optString("etype"))
                    + (e.optString("ref").isEmpty() ? "" : " · " + e.optString("ref")), Kit.T_CAP, th.TXT));
                String meta = (e.optString("from").isEmpty() ? "" : statusLabel(e.optString("from")) + " → ")
                    + statusLabel(e.optString("to"));
                if (!meta.isEmpty()) em.addView(k.txt(meta, Kit.T_MICRO, th.SUB), k.fullTop(2));
                if (!e.optString("note").isEmpty()) em.addView(k.txt(e.optString("note"), Kit.T_MICRO, th.DIM), k.fullTop(2));
                if (!e.optString("created_at").isEmpty()) em.addView(k.txt(e.optString("created_at"), Kit.T_MICRO, th.DIM), k.fullTop(2));
                er.addView(em, new LinearLayout.LayoutParams(0, -2, 1f));
                ec.addView(er);
            }
            c.addView(ec, k.full(0));
        }

        // —— 同批次兄弟件（召回排查）——
        JSONArray sb = o.optJSONArray("siblings");
        if (sb != null && sb.length() > 0) {
            c.addView(k.sectionHeader("同批次兄弟件", "召回排查 · " + sb.length() + " 件", null), k.fullTop(12));
            LinearLayout sc = k.card(); sc.setPadding(k.dp(8), k.dp(6), k.dp(8), k.dp(6));
            for (int i = 0; i < sb.length(); i++) {
                final JSONObject sib = sb.optJSONObject(i);
                if (sib == null) continue;
                if (i > 0) sc.addView(k.divider());
                final String ssn = sib.optString("sn");
                sc.addView(k.listRow(Ico.TAG, statusColor(sib.optString("status")), ssn,
                    statusLabel(sib.optString("status")), null, new Runnable() {
                        @Override public void run() { h.hideSheet(); traceSheet(ssn); }
                    }));
            }
            c.addView(sc, k.full(0));
        }
    }

    private void addKV(LinearLayout parent, String label, String val) {
        LinearLayout r = k.row(); r.setPadding(0, k.dp(6), 0, 0);
        TextView l = k.txt(label, Kit.T_MICRO, th.DIM);
        r.addView(l, new LinearLayout.LayoutParams(k.dp(84), -2));
        r.addView(k.txt(val, Kit.T_SM, th.TXT), new LinearLayout.LayoutParams(0, -2, 1f));
        parent.addView(r);
    }

    // ============================================================
    //  字典 / 工具
    // ============================================================
    private String statusLabel(String s) {
        for (String[] d : STATUS_DEFS) if (d[0].equals(s)) return d[1];
        return s.isEmpty() ? "未知" : s;
    }

    private int statusColor(String s) {
        switch (s) {
            case "instock":   return th.BLUE;
            case "sold":      return th.ACC;
            case "installed": return th.OK;
            case "service":   return th.WARN;
            case "returned":  return th.DIM;
            case "scrap":     return th.DANGER;
            default:          return th.SUB;
        }
    }

    private String eventLabel(String et) {
        if (et == null) return "事件";
        switch (et) {
            case "register":  return "登记";
            case "in":        return "入库";
            case "out":       return "出库";
            case "sold":      return "售出";
            case "installed": return "装机";
            case "service":   return "售后";
            case "returned":  return "退回";
            case "scrap":     return "报废";
            case "transfer":  return "调拨";
            default:          return et;
        }
    }

    private static String dash(String s) { return (s == null || s.isEmpty()) ? "—" : s; }

    private static String enc(String s) {
        try { return URLEncoder.encode(s, "UTF-8"); } catch (Exception e) { return s; }
    }
}
