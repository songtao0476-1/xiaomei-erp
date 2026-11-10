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
        {"lent",      "借出"},
        {"sold",      "已售"},
        {"installed", "已装机"},
        {"service",   "售后中"},
        {"returned",  "已退回"},
        {"lost",      "盘亏"},
        {"consumed",  "已耗用"},
        {"scrap",     "已报废"},
    };

    /**
     * 合法跃迁白名单 —— 与后端 store.js 的 SERIAL_FLOWS 同口径镜像。
     * 界面只允许点「后端一定会接受」的目标状态，从源头消灭 400 报错；
     * 后端仍会二次校验（前端校验是体验，后端校验才是防线）。
     */
    private static String[] allowedNext(String from) {
        switch (from == null ? "" : from) {
            case "":          return new String[]{"instock"};
            case "instock":   return new String[]{"sold", "installed", "service", "scrap", "returned", "lent", "lost", "consumed"};
            case "lent":      return new String[]{"instock", "returned", "scrap"};
            case "sold":      return new String[]{"instock", "returned", "installed", "service", "scrap"};
            case "installed": return new String[]{"service", "scrap"};
            case "service":   return new String[]{"instock", "installed", "scrap"};
            case "returned":  return new String[]{"instock", "scrap"};
            case "lost":      return new String[]{"instock", "scrap"};   // 盘点找回 → 在库；确认没了 → 报废
            case "consumed":  return new String[]{"instock", "scrap"};   // BOM 耗用录错可改回在库
            case "scrap":     return new String[0];   // 报废为终态
            default:          return new String[0];
        }
    }

    private String q = "";
    private String statusFilter = "";          // 空串 = 全部
    private int page = 1;
    private boolean loading = false;
    private boolean noMore = false;
    private final List<JSONObject> rows = new ArrayList<>();
    private int total = 0;

    private LinearLayout statsBox, listBox, footBox, chipsBox;
    private EditText searchEt;

    // —— 登记表单临时状态：选商品/选仓库会另开抽屉，回填时靠这些字段，避免已填内容被清空 ——
    private long regPid = 0;
    private String regPidName = "";
    /** 所选商品是否已启用「序列号管理」（products.serial_tracked）—— 决定是否提示开单不校验挂件 */
    private boolean regPidTracked = false;
    private long regWid = 0;
    private String regWidName = "";
    private String regSnText = "";
    private String regWmText = "";
    private String regRefText = "";
    // —— 区间生成（连号到货）：后端 registerSerials 支持 range{prefix,start,end,pad} ——
    private boolean regRange = false;
    private String regPrefix = "";
    private String regStart = "";
    private String regEnd = "";
    private String regPad = "";

    // —— 跃迁表单临时状态（同上）——
    private String trRefText = "";
    private String trNoteText = "";
    private long trWid = 0;
    private String trWidName = "";
    private long trPartyId = 0;
    private String trPartyName = "";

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
        addKpi(card, new String[]{"在库", "借出", "已售", "已装机"},
            new String[]{String.valueOf(distInt(dist, "instock")), String.valueOf(distInt(dist, "lent")),
                String.valueOf(distInt(dist, "sold")), String.valueOf(distInt(dist, "installed"))});
        addKpi(card, new String[]{"售后中", "已退回", "盘亏", "已耗用", "已报废"},
            new String[]{String.valueOf(distInt(dist, "service")), String.valueOf(distInt(dist, "returned")),
                String.valueOf(distInt(dist, "lost")), String.valueOf(distInt(dist, "consumed")),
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
                    // 扫到一个库里没有的码 —— 现场最常见的下一步就是「新到货入库」，
                    // 所以这里不停在死胡同，直接给出登记入口（SN 带入，少按一次键盘）。
                    c2.addView(k.emptyState(Ico.SEARCH, "未找到该序列号",
                        "账套内没有「" + sn + "」。若是新到货，可直接登记入库。",
                        "登记该序列号", new Runnable() {
                            @Override public void run() { h.hideSheet(); registerSheet(sn); }
                        }));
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
            c.addView(k.sectionHeader("同批次兄弟件", "召回排查 · " + sb.length() + " 件"), k.fullTop(12));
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
    //  写操作一：登记（扫入即登记）  POST /api/serials
    // ============================================================
    /**
     * 序列号登记表单（权限 inventory.create）。
     *
     * 表单内容存在实例字段而非闭包里：选商品 / 选仓库会另开一个底部抽屉，
     * 若内容只活在闭包中就随旧视图一起没了，用户选完回来发现「填了一半的表单被清空」。
     *
     * @param preSn 由扫码或追溯空态带入的序列号（可空）
     */
    private void registerSheet(String preSn) {
        if (preSn != null && !preSn.isEmpty()) regSnText = preSn;
        final Kit k = h.k;
        LinearLayout c = k.col();

        // 控件引用提前声明：录入方式的胶囊按钮要能回读到它们（点击发生在之后，数组此时已填好）
        final EditText[] ctl = new EditText[7];   // 0=sn 1=wm 2=ref 3=prefix 4=start 5=end 6=pad

        // —— 录入方式 ——
        // 「一批连号」到货是工业品的常态（20 台设备的 SN 是 ABC001..ABC020），
        // 手工敲 20 行不但慢，还必然敲错一两个 —— 让后端按区间规则生成更可靠。
        LinearLayout modeRow = k.row();
        modeRow.addView(k.chip("逐个录入", !regRange, new Runnable() { @Override public void run() {
            if (!regRange) return;
            syncRegRange(ctl[3], ctl[4], ctl[5], ctl[6]);
            regRange = false;
            registerSheet(null);
        }}));
        modeRow.addView(k.chip("区间生成", regRange, new Runnable() { @Override public void run() {
            if (regRange) return;
            syncRegForm(ctl[0], ctl[1], ctl[2]);
            regRange = true;
            registerSheet(null);
        }}));
        c.addView(modeRow, k.full(9));

        final TextView pBtn = k.ghostBtn(regPid > 0 ? "① 商品：" + regPidName : "① 选择商品（必填）", null);
        k.tap(pBtn, Kit.R_CTRL, new Runnable() { @Override public void run() { pickProduct(); } });
        c.addView(pBtn, k.full(9));

        // 如实提示一处在别处才会暴露的落差：登记序列号**不会**自动给商品打开「序列号管理」开关，
        // 而开单时的挂件校验（writeSaleItems）只认 products.serial_tracked=1。若不开，SN 能登记能追溯，
        // 但销售出库时不校验挂件 → 追溯链在销售环节断掉。此处提前说清，避免事后才发现。
        if (regPid > 0 && !regPidTracked) {
            TextView hint = k.txt("提示：该商品尚未启用「序列号管理」。序列号可正常登记与追溯，"
                + "但开单时不会校验挂件；如需在开单环节强制挂件，请在网页端「货品档案」勾选启用。",
                Kit.T_MICRO, th.WARN);
            hint.setPadding(k.dp(2), k.dp(2), k.dp(2), 0);
            c.addView(hint, k.full(9));
        }

        if (regRange) {
            // 前缀 + 起止 + 补零位 —— 与后端 range{prefix,start,end,pad} 一一对应
            final EditText preEt = k.field("② 前缀（可空，如 ABC）");
            preEt.setText(regPrefix);
            ctl[3] = preEt;
            c.addView(preEt, k.full(9));

            LinearLayout numRow = k.row();
            final EditText sEt = k.field("起始序号");
            sEt.setInputType(android.text.InputType.TYPE_CLASS_NUMBER);
            sEt.setText(regStart);
            ctl[4] = sEt;
            numRow.addView(sEt, new LinearLayout.LayoutParams(0, -2, 1f));
            final EditText eEt = k.field("结束序号");
            eEt.setInputType(android.text.InputType.TYPE_CLASS_NUMBER);
            eEt.setText(regEnd);
            ctl[5] = eEt;
            LinearLayout.LayoutParams ep = new LinearLayout.LayoutParams(0, -2, 1f);
            ep.leftMargin = k.dp(8);
            numRow.addView(eEt, ep);
            c.addView(numRow, k.full(9));

            final EditText padEt = k.field("补零位（可选，如 3 → ABC001）");
            padEt.setInputType(android.text.InputType.TYPE_CLASS_NUMBER);
            padEt.setText(regPad);
            ctl[6] = padEt;
            c.addView(padEt, k.full(9));

            // 实时预览：让用户在提交前就看到「会生成哪些号、共几件」，而不是提交后才知道
            final TextView pv = k.txt("", Kit.T_SM, th.SUB);
            pv.setPadding(k.dp(2), k.dp(2), k.dp(2), k.dp(2));
            final Runnable upd = new Runnable() { @Override public void run() { pv.setText(rangePreview(ctl)); } };
            upd.run();
            c.addView(pv, k.full(9));
            android.text.TextWatcher tw = new Kit.SimpleWatcher() {
                @Override public void afterTextChanged(android.text.Editable e) { upd.run(); }
            };
            preEt.addTextChangedListener(tw);
            sEt.addTextChangedListener(tw);
            eEt.addTextChangedListener(tw);
            padEt.addTextChangedListener(tw);
        } else {
            final EditText snEt = k.field("② 序列号（多件用换行或逗号分隔）");
            snEt.setSingleLine(false);
            snEt.setMinLines(2);
            snEt.setGravity(Gravity.TOP | Gravity.START);
            if (!regSnText.isEmpty()) snEt.setText(regSnText);
            ctl[0] = snEt;
            c.addView(snEt, k.full(9));
        }

        final EditText wmEt = k.field("③ 质保月数（可选，售出时起算）");
        wmEt.setInputType(android.text.InputType.TYPE_CLASS_NUMBER);
        if (!regWmText.isEmpty()) wmEt.setText(regWmText);
        ctl[1] = wmEt;
        c.addView(wmEt, k.full(9));

        final EditText refEt = k.field("④ 入库凭证（可选，如采购单号）");
        if (!regRefText.isEmpty()) refEt.setText(regRefText);
        ctl[2] = refEt;
        c.addView(refEt, k.full(9));

        // 仓库选择放在最后：其回调需回写上面几个控件，声明顺序必须在它们之后
        final TextView wBtn = k.ghostBtn(regWid > 0 ? "⑤ 入库仓库：" + regWidName : "⑤ 入库仓库（可选）", null);
        k.tap(wBtn, Kit.R_CTRL, new Runnable() { @Override public void run() {
            syncRegForm(ctl[0], ctl[1], ctl[2]);
            syncRegRange(ctl[3], ctl[4], ctl[5], ctl[6]);
            h.pickEntity("选择入库仓库", "/api/warehouses", "name", "location", regWid, false, null,
                new MainActivity.IdPick() {
                    @Override public void onPick(long id, String name) {
                        regWid = id; regWidName = name; registerSheet(null);
                    }
                });
        }});
        c.addView(wBtn, k.full(9));

        c.addView(k.primaryBtn(regRange ? "按区间登记" : "登记入库", new Runnable() { @Override public void run() {
            syncRegForm(ctl[0], ctl[1], ctl[2]);
            syncRegRange(ctl[3], ctl[4], ctl[5], ctl[6]);
            submitRegister();
        }}), k.fullTop(14));
        c.addView(k.txt("同一序列号已存在时自动跳过，不会重复登记。", Kit.T_MICRO, th.DIM), k.fullTop(10));

        // 抽屉独占扫码键：逐个模式下「扫一件、追加一行」，现场盘点不用退回列表页
        h.showSheet("序列号登记", regRange ? "区间生成 · 按规则批量建号" : "扫入即登记",
            c, new java.util.function.Consumer<String>() {
                @Override public void accept(String code) {
                    String sn = code == null ? "" : code.trim();
                    if (sn.isEmpty()) return;
                    if (regRange) {
                        // 不静默吞掉：区间模式按规则生成号，扫进来的码与规则无关，必须说清楚
                        h.toast("当前为区间模式，扫到的码不会登记；如需逐个登记请切到「逐个录入」");
                        return;
                    }
                    if (!ctl[0].getText().toString().contains(sn)) {
                        String cur = ctl[0].getText().toString().trim();
                        ctl[0].setText(cur.isEmpty() ? sn : cur + "\n" + sn);
                    }
                    h.toast("已加入待登记：" + sn);
                    h.vibrate(true);
                }
            });
    }

    /** 把登记表单控件的当前内容回写到实例字段（开子抽屉 / 提交前调用） */
    private void syncRegForm(EditText sn, EditText wm, EditText ref) {
        if (sn != null) regSnText = sn.getText().toString().trim();
        if (wm != null) regWmText = wm.getText().toString().trim();
        if (ref != null) regRefText = ref.getText().toString().trim();
    }

    /** 区间字段回写（逐个模式下四个控件均为 null，方法内逐个判空） */
    private void syncRegRange(EditText prefix, EditText start, EditText end, EditText pad) {
        if (prefix != null) regPrefix = prefix.getText().toString().trim();
        if (start != null) regStart = start.getText().toString().trim();
        if (end != null) regEnd = end.getText().toString().trim();
        if (pad != null) regPad = pad.getText().toString().trim();
    }

    /**
     * 区间预览：本地**先按后端同一套规则**算一遍，让用户在提交前就知道会生成哪些号。
     * 规则镜像 store.js registerSerials：pad 限 0–12、单次上限 2000 件、end ≥ start。
     */
    private String rangePreview(EditText[] ctl) {
        String prefix = ctl[3] == null ? "" : ctl[3].getText().toString().trim();
        String ss = ctl[4] == null ? "" : ctl[4].getText().toString().trim();
        String es = ctl[5] == null ? "" : ctl[5].getText().toString().trim();
        String ps = ctl[6] == null ? "" : ctl[6].getText().toString().trim();
        if (ss.isEmpty() || es.isEmpty()) return "填写起始/结束序号后，这里会显示将生成的号段。";
        int s, e;
        try { s = Integer.parseInt(ss); e = Integer.parseInt(es); }
        catch (Exception ex) { return "序号需为整数。"; }
        if (e < s) return "结束序号需不小于起始序号。";
        int n = e - s + 1;
        if (n > 2000) return "单次最多 2000 件，当前 " + n + " 件 —— 请缩小范围。";
        int pad = 0;
        if (!ps.isEmpty()) {
            try { pad = Integer.parseInt(ps); } catch (Exception ex) { return "补零位需为整数。"; }
            if (pad > 12) return "补零位最多 12 位。";
        }
        return "将登记 " + n + " 件：" + serialOf(prefix, s, pad) + " … " + serialOf(prefix, e, pad);
    }

    private static String serialOf(String prefix, int i, int pad) {
        String num = String.valueOf(i);
        if (pad > 0) {
            StringBuilder z = new StringBuilder();
            for (int j = num.length(); j < pad; j++) z.append('0');
            num = z + num;
        }
        return prefix + num;
    }

    private void resetRegForm() {
        regPid = 0; regPidName = "";
        regPidTracked = false;
        regWid = 0; regWidName = "";
        regSnText = ""; regWmText = ""; regRefText = "";
        regRange = false;
        regPrefix = ""; regStart = ""; regEnd = ""; regPad = "";
    }

    /** 提交登记：POST /api/serials */
    private void submitRegister() {
        if (regPid <= 0) { h.toast("请先选择商品"); return; }
        final JSONObject b = new JSONObject();
        // 先落到临时变量、再拷成 final：匿名内部类（后台线程）只能捕获 effectively-final 的局部变量
        int wantTmp = 0;
        try {
            b.put("product_id", regPid);
            if (regWid > 0) b.put("warehouse_id", regWid);
            if (!regWmText.isEmpty()) {
                try { b.put("warranty_months", Integer.parseInt(regWmText)); } catch (Exception ignore) { }
            }
            if (!regRefText.isEmpty()) b.put("in_ref", regRefText);
            if (regRange) {
                // 区间生成：只把规则交给后端，号段由后端按同一套规则展开（不在这里展开再传，省流量也免两端规则漂移）
                if (regStart.isEmpty() || regEnd.isEmpty()) { h.toast("请填写起始与结束序号"); return; }
                int s, e, pad = 0;
                try {
                    s = Integer.parseInt(regStart);
                    e = Integer.parseInt(regEnd);
                } catch (Exception ex) { h.toast("序号需为整数"); return; }
                if (e < s) { h.toast("结束序号需不小于起始序号"); return; }
                int n = e - s + 1;
                if (n > 2000) { h.toast("单次最多 2000 件，当前 " + n + " 件"); return; }
                if (!regPad.isEmpty()) {
                    try { pad = Integer.parseInt(regPad); } catch (Exception ex) { h.toast("补零位需为整数"); return; }
                    if (pad > 12) { h.toast("补零位最多 12 位"); return; }
                }
                JSONObject rg = new JSONObject();
                rg.put("prefix", regPrefix);
                rg.put("start", s);
                rg.put("end", e);
                rg.put("pad", pad);
                b.put("range", rg);
                wantTmp = n;
            } else {
                JSONArray sns = new JSONArray();
                for (String s : regSnText.split("[,，;；\\s]+")) {
                    String t = s.trim();
                    if (!t.isEmpty()) sns.put(t);
                }
                if (sns.length() == 0) { h.toast("请填写序列号"); return; }
                b.put("snList", sns);
                wantTmp = sns.length();
            }
        } catch (Exception ignore) { }
        final int want = wantTmp;
        h.hideSheet();
        h.bg(new Runnable() { @Override public void run() {
            try {
                final JSONObject r = Api.post(h, "/api/serials", b);
                h.ui(new Runnable() { @Override public void run() {
                    h.toast(regResultText(r, want));
                    resetRegForm();
                    page = 1; noMore = false; rows.clear();
                    loadStats(); load(true);
                }});
            } catch (final Exception e) {
                h.ui(new Runnable() { @Override public void run() { h.toastErr(e); } });
            }
        }});
    }

    /** 登记结果汇报：后端按 created / skipped / errors 三段返回，逐段如实转述，不吞失败 */
    private String regResultText(JSONObject r, int want) {
        int created = r.optInt("created");
        JSONArray sk = r.optJSONArray("skipped");
        JSONArray er = r.optJSONArray("errors");
        int nsk = sk == null ? 0 : sk.length();
        int ner = er == null ? 0 : er.length();
        StringBuilder sb = new StringBuilder("已登记 " + created + " 件");
        if (nsk > 0) sb.append("，跳过重复 ").append(nsk);
        if (ner > 0) sb.append("，失败 ").append(ner);
        if (created == 0 && nsk == 0 && ner == 0) sb.append("（提交 ").append(want).append(" 件）");
        return sb.toString();
    }

    // ============================================================
    //  商品选择器（带搜索，供登记表单使用）
    // ============================================================
    private void pickProduct() {
        final Kit k = h.k;
        LinearLayout c = k.col();
        final LinearLayout box = k.col();
        LinearLayout sb = k.searchBox("搜索商品名称 / 物料码", new Kit.SimpleWatcher() {
            @Override public void afterTextChanged(android.text.Editable e) {
                String s = e.toString().trim();
                if (s.length() >= 2 || s.isEmpty()) listProducts(box, s);
            }
        });
        c.addView(sb, k.full(12));
        c.addView(box, k.full(0));
        h.showSheet("选择商品", "搜索后点击即选定", c);
        listProducts(box, "");
    }

    private void listProducts(final LinearLayout box, final String kw) {
        box.removeAllViews();
        box.addView(k.txt("加载中…", Kit.T_SM, th.DIM));
        h.bg(new Runnable() { @Override public void run() {
            JSONArray rows = null; String err = null;
            try {
                rows = Api.get(h, "/api/products?pageSize=80" + (kw.isEmpty() ? "" : "&q=" + enc(kw)))
                    .optJSONArray("rows");
            } catch (Exception e) { err = e.getMessage(); }
            final JSONArray rs = rows; final String ee = err;
            h.ui(new Runnable() { @Override public void run() {
                box.removeAllViews();
                if (ee != null) { box.addView(k.txt(ee, Kit.T_SM, th.DANGER)); return; }
                if (rs == null || rs.length() == 0) {
                    box.addView(k.emptyState(Ico.SEARCH, "没有找到商品",
                        kw.isEmpty() ? "该账套还没有商品档案。" : "换个关键词再试。", null, null));
                    return;
                }
                for (int i = 0; i < rs.length(); i++) {
                    final JSONObject p = rs.optJSONObject(i);
                    if (p == null) continue;
                    final long id = p.optLong("id");
                    final String nm = p.optString("name", "—");
                    String code = p.optString("material_code", "");
                    StringBuilder sub = new StringBuilder();
                    if (!code.isEmpty()) sub.append("物料 ").append(code).append("　");
                    sub.append("库存 ").append(p.optInt("total_qty", 0));
                    if (p.optInt("serial_tracked", 0) == 1) sub.append("　·　序列号管理");
                    box.addView(k.listRow(Ico.BOX, th.ACC, nm, sub.toString(), null, new Runnable() {
                        @Override public void run() {
                            regPid = id; regPidName = nm;
                            regPidTracked = p.optInt("serial_tracked", 0) == 1;
                            h.hideSheet();
                            registerSheet(null);   // 回到表单，已填内容由实例字段回填
                        }
                    }));
                    box.addView(k.divider());
                }
            }});
        }});
    }

    // ============================================================
    //  写操作二：状态跃迁（扫出即出库）  POST /api/serials/transit
    // ============================================================
    /**
     * 状态变更表单（权限 inventory.update）。
     *
     * 目标状态严格取自 {@link #allowedNext}（= 后端 SERIAL_FLOWS 的镜像），
     * 界面只列出后端一定会接受的目标，从源头消灭「点了才报 400」。
     *
     * 刻意**不传 etype**：后端会按 isOut / isIn 统一推断事件类型与出入库凭证，
     * 与网页端同口径；自创 etype 会让同一件事在两端记成两种事件，时间线语义漂移。
     */
    private void transitSheet(final String sn, final String cur) {
        final Kit k = h.k;
        LinearLayout c = k.col();
        final String[] tos = allowedNext(cur);
        if (tos.length == 0) {
            c.addView(k.emptyState(Ico.TAG, "当前状态不可变更",
                "「" + statusLabel(cur) + "」为终态，没有可用的流转。", null, null));
            h.showSheet("状态变更", sn, c);
            return;
        }
        final String[] sel = {tos[0]};
        c.addView(k.txt("当前：" + statusLabel(cur) + "　→　变更为：", Kit.T_SM, th.SUB), k.full(10));
        final LinearLayout chipBox = k.row();
        c.addView(chipBox, k.full(12));

        final EditText refEt = k.field("凭证号（可选，如销售单号）");
        if (!trRefText.isEmpty()) refEt.setText(trRefText);
        c.addView(refEt, k.full(9));

        final EditText noteEt = k.field("备注（可选）");
        if (!trNoteText.isEmpty()) noteEt.setText(trNoteText);
        c.addView(noteEt, k.full(9));

        final TextView wBtn = k.ghostBtn(trWid > 0 ? "仓库：" + trWidName : "仓库（可选）", null);
        k.tap(wBtn, Kit.R_CTRL, new Runnable() { @Override public void run() {
            syncTrForm(refEt, noteEt);
            h.pickEntity("选择仓库", "/api/warehouses", "name", "location", trWid, false, null,
                new MainActivity.IdPick() {
                    @Override public void onPick(long id, String name) {
                        trWid = id; trWidName = name; transitSheet(sn, cur);
                    }
                });
        }});
        c.addView(wBtn, k.full(9));

        final TextView pBtn = k.ghostBtn(trPartyId > 0 ? "客户：" + trPartyName : "客户 / 往来单位（可选）", null);
        k.tap(pBtn, Kit.R_CTRL, new Runnable() { @Override public void run() {
            syncTrForm(refEt, noteEt);
            h.pickEntity("选择客户", "/api/customers", "name", "phone", trPartyId, true, "不记名（散客）",
                new MainActivity.IdPick() {
                    @Override public void onPick(long id, String name) {
                        trPartyId = id; trPartyName = name; transitSheet(sn, cur);
                    }
                });
        }});
        c.addView(pBtn, k.full(9));

        final TextView submit = k.primaryBtn("确认变更", new Runnable() { @Override public void run() {
            syncTrForm(refEt, noteEt);
            submitTransit(sn, sel[0]);
        }});
        c.addView(submit, k.fullTop(14));

        // 目标状态胶囊：选中即重绘（按钮文案随之更新，避免「按钮说 A、实际提交 B」）
        final Runnable[] repaint = new Runnable[1];
        repaint[0] = new Runnable() { @Override public void run() {
            chipBox.removeAllViews();
            for (int i = 0; i < tos.length; i++) {
                final String t = tos[i];
                TextView ch = k.chip(statusLabel(t), t.equals(sel[0]), new Runnable() {
                    @Override public void run() { sel[0] = t; repaint[0].run(); }
                });
                LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(-2, -2);
                if (i > 0) cp.leftMargin = k.dp(7);
                chipBox.addView(ch, cp);
            }
            submit.setText("确认变更为「" + statusLabel(sel[0]) + "」");
        }};
        repaint[0].run();

        c.addView(k.txt("变更为「已售 / 已装机」时，质保期从此刻起算。", Kit.T_MICRO, th.DIM), k.fullTop(10));
        h.showSheet("状态变更", sn + "　·　" + statusLabel(cur), c);
    }

    private void syncTrForm(EditText ref, EditText note) {
        if (ref != null) trRefText = ref.getText().toString().trim();
        if (note != null) trNoteText = note.getText().toString().trim();
    }

    private void resetTrForm() {
        trRefText = ""; trNoteText = "";
        trWid = 0; trWidName = "";
        trPartyId = 0; trPartyName = "";
    }

    /** 提交跃迁：POST /api/serials/transit（不传 etype，交后端统一推断） */
    private void submitTransit(final String sn, final String to) {
        final JSONObject b = new JSONObject();
        try {
            b.put("sn", sn);
            b.put("to", to);
            if (!trRefText.isEmpty()) b.put("ref", trRefText);
            if (trWid > 0) b.put("warehouse_id", trWid);
            if (trPartyId > 0) { b.put("party_id", trPartyId); b.put("party_kind", "customer"); }
            if (!trNoteText.isEmpty()) b.put("note", trNoteText);
        } catch (Exception ignore) { }
        h.hideSheet();
        h.bg(new Runnable() { @Override public void run() {
            try {
                final JSONObject r = Api.post(h, "/api/serials/transit", b);
                h.ui(new Runnable() { @Override public void run() {
                    String toLabel = statusLabel(r.optString("to", to));
                    String until = r.optString("warrantyUntil", "");
                    h.toast("已变更为「" + toLabel + "」" + (until.isEmpty() ? "" : "，质保至 " + until));
                    resetTrForm();
                    page = 1; noMore = false; rows.clear();
                    loadStats(); load(true);
                    traceSheet(sn);   // 重开抽屉：直接看到刚写入的事件流水
                }});
            } catch (final Exception e) {
                h.ui(new Runnable() { @Override public void run() { h.toastErr(e); } });
            }
        }});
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

    /**
     * 事件类型中文名。
     *
     * 取值域以后端 logSerialEvent 的**全部调用点**为准（逐一核对过）：
     * register（登记）/ outbound（销售出库）/ inbound（入库）/ return（退回）/ note（缺省，备注）。
     * 其余为兼容历史与其它来源的写法，保留映射；未知类型原样显示，便于发现后端新增事件。
     */
    private String eventLabel(String et) {
        if (et == null) return "事件";
        switch (et) {
            case "register":  return "登记";
            case "outbound":  return "出库";
            case "inbound":   return "入库";
            case "return":    return "退回";
            case "note":      return "备注";
            // —— 兼容历史 / 其它来源的事件名 ——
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
