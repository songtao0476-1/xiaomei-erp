package com.xiaomei.erp;

import android.net.Uri;
import android.text.Editable;
import android.text.InputType;
import android.text.TextWatcher;
import android.view.Gravity;
import android.view.View;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 退货屏（v1.9.9）—— 销售退货 / 采购退货 双向闭环
 *
 * 补齐的是「开单 → 退货」的另一半：手机端已有销售开单与采购进货，但一直没有退货入口，
 * 而退货恰恰是工业现场的高频动作（客户现场发现问题当场开单、收货发现不合格当场退供应商）。
 *
 * 两种退货方式（与网页端同口径）：
 *   ① 按原单退（推荐）：选一张「已确认」的原单 → 拉可退清单，逐项显示「原始 / 已退 / 可退」，
 *      累计退货不会超过原始数量（后端 over_return 双重校验，前端只列不会必然失败的量）。
 *   ② 无原单直退：原单不在系统时用（如历史遗留），必须指定往来单位，否则应收 / 应付无法归集。
 *
 * 两条必须让用户看见的语义（不写清会被当成 bug）：
 *   ① 创建出来的是 **草稿**，只有「确认退货」才真正动库存（销售退货回补、采购退货扣减）；
 *   ② 确认退货**不会自动回退序列号状态** —— 后端确认仅按数量回补库存，
 *      已挂序列号的整机需另到「序列号追溯」把状态改回在库（诚实边界，避免误以为追溯链自动恢复）。
 */
public class ScreenReturns {

    private final MainActivity h;
    private final Kit k;
    private final XTheme th;

    // 单据类型：0 销售退货 / 1 采购退货 —— 两侧后端结构镜像，共用一屏
    private static final String[] KIND_NAME = {"销售退货", "采购退货"};
    private static final String[] KIND_LIST = {"/api/returns", "/api/purchase-returns"};
    private static final String[] SRC_API = {"/api/sales", "/api/purchases"};
    private static final String[] SRC_LABEL = {"原销售单", "原采购单"};
    private static final String[] PARTY_LABEL = {"客户", "供应商"};
    private static final String[] EFFECT_TEXT = {"回补库存", "扣减库存"};

    private static final String[] FILTER_NAME = {"全部", "待确认", "已确认", "已取消"};
    private static final String[] FILTER_KEY = {"", "draft", "confirmed", "cancelled"};

    private int kind = 0;
    private int filter = 0;

    private LinearLayout kindBox, kpiBox, chipsBox, listBox;
    private final List<JSONObject> rows = new ArrayList<>();
    private int page = 1;
    private boolean loading = false, noMore = false;

    // ---- 新建退货单的表单临时状态 ----
    // 选原单 / 选商品 / 选仓库都会另开一个底部抽屉（showSheet 会替换当前内容），
    // 内容若只存在闭包里就会随旧视图蒸发，用户选完回来「填了一半的表单被清空」。
    // 因此一律存实例字段，子抽屉返回时原样回填。
    // 退货方式：true = 按原单退（推荐，可退量由后端按累计退货算出）；false = 无原单直退（补录）
    // 必须与 srcId 分开：否则「还没挑原单」会被当成「选了直退模式」，
    // 界面默认落在非推荐路径上，且用户看不到"该先去选原单"的入口。
    private boolean srcMode = true;
    private long srcId = 0;
    private String srcCode = "";
    private long whId = 0;
    private String whName = "";
    private long partyId = 0;
    private String partyName = "";
    private String reasonText = "", noteText = "";
    private JSONArray avails = new JSONArray();                      // 有源：可退清单
    private final Map<Long, Double> retQty = new LinkedHashMap<>();  // src_item_id -> 本次退货量
    private final List<JSONObject> manual = new ArrayList<>();        // 无源：手工明细
    private EditText reasonEt, noteEt;

    public static View build(MainActivity h, Object arg) {
        ScreenReturns s = new ScreenReturns(h);
        if (arg instanceof Integer) s.kind = (Integer) arg == 1 ? 1 : 0;
        else if ("purchase".equals(arg)) s.kind = 1;
        View v = s.assemble();
        // 深链接：从一张已确认销售单直接发起退货（开单成功页「退货此单」跳转至此），
        // 复用现有「按原单退」UI，跳过人工选单。
        if (arg instanceof Long && (Long) arg > 0) s.openReturnForSale((Long) arg);
        else if (arg instanceof String && ((String) arg).matches("\\d+")) {
            try { long id = Long.parseLong((String) arg); if (id > 0) s.openReturnForSale(id); } catch (Exception ignore) {}
        }
        return v;
    }

    /**
     * 深链接入口：从某张已确认销售单直接发起退货。
     * 仅做状态预置（销售退货 + 按原单退 + 锁定源单），其余完全复用既有逻辑，
     * 不引入任何新的后端契约：loadAvail 走 GET /api/sales/:id/returnable，submit 走 POST /api/returns。
     */
    public void openReturnForSale(long saleId) {
        if (saleId <= 0) return;
        resetForm();              // 清空表单（srcMode=true / srcId=0 / 往来单位清空…）
        kind = 0;                 // 销售退货
        srcId = saleId;           // 预置源单，跳过 pickSource 人工选择
        rebuildNewSheet();        // 先弹出新建退货表单（此时可退清单尚空）
        loadAvail();              // 拉取该单可退清单并刷新表单
    }

    private ScreenReturns(MainActivity h) {
        this.h = h;
        this.k = h.k;
        this.th = h.th;
    }

    private boolean purchase() { return kind == 1; }

    // ============================================================
    //  页面骨架
    // ============================================================

    private View assemble() {
        LinearLayout page = k.page();
        page.setPadding(k.dp(16), k.dp(10), k.dp(16), k.dp(96));

        kindBox = k.row();
        page.addView(kindBox, k.full(10));

        kpiBox = k.col();
        page.addView(kpiBox, k.full(10));

        page.addView(k.primaryBtn("＋ 新建退货单", this::newSheet), k.full(10));

        // 退货规则说明：把「什么时候用哪种」写在入口上，比藏在帮助里有用
        LinearLayout tips = k.card();
        tips.addView(k.strong("两种退货方式", Kit.T_CAP, th.SUB), k.full(6));
        tips.addView(k.listRow(Ico.RECEIPT, th.OK, "按原单退（推荐）",
            "选一张已确认的原单 → 自动列出「已退 / 可退」，累计不会超过原始数量", null, null));
        tips.addView(k.divider());
        tips.addView(k.listRow(Ico.EDIT, th.WARN, "无原单直退",
            "原单不在系统时用（补录历史），必须指定" + PARTY_LABEL[0] + "/" + PARTY_LABEL[1], null, null));
        page.addView(tips, k.full(12));

        chipsBox = k.row();
        page.addView(chipsBox, k.full(10));

        listBox = k.col();
        page.addView(listBox);

        renderKind();
        renderChips();
        renderKpi();
        reload();

        h.setRefresh(() -> { renderKpi(); reload(); });
        return k.scroll(page);
    }

    private void renderKind() {
        kindBox.removeAllViews();
        for (int i = 0; i < KIND_NAME.length; i++) {
            final int ki = i;
            TextView c = k.chip(KIND_NAME[i], kind == i, () -> {
                if (kind == ki) return;
                kind = ki;
                filter = 0;
                renderKind();
                renderChips();
                renderKpi();
                reload();
            });
            LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, -2, 1f);
            if (i > 0) p.leftMargin = k.dp(7);
            kindBox.addView(c, p);
        }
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
            if (i > 0) p.leftMargin = k.dp(6);
            chipsBox.addView(c, p);
        }
    }

    /**
     * KPI 用受限查询自算（后端未在 finance/pnl 暴露退货额）。
     * 口径写进脚注，避免把「最近 50 单内」误读成全量。
     */
    private void renderKpi() {
        final int kd = kind;
        h.bg(() -> {
            JSONArray draft = null, conf = null;
            try { draft = Api.get(h, KIND_LIST[kd] + "?status=draft&pageSize=50").optJSONArray("rows"); } catch (Exception ignore) { }
            try { conf = Api.get(h, KIND_LIST[kd] + "?status=confirmed&pageSize=50").optJSONArray("rows"); } catch (Exception ignore) { }
            final JSONArray d = draft, c = conf;
            h.ui(() -> {
                kpiBox.removeAllViews();
                double amt = 0;
                for (int i = 0; c != null && i < c.length(); i++) {
                    JSONObject o = c.optJSONObject(i);
                    if (o != null) amt += Mob.num(o, "total");
                }
                LinearLayout card = k.card();
                card.addView(Mob.triple(k, th, new String[][]{
                    {"待确认", String.valueOf(d == null ? 0 : d.length()), "最近 50 单内"},
                    {"已确认", String.valueOf(c == null ? 0 : c.length()), "最近 50 单内"},
                    {"已确认退货额", k.shortMoney(amt), KIND_NAME[kd]}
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
        final String url = KIND_LIST[kind] + "?page=" + page + "&pageSize=20"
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
            listBox.addView(k.emptyState(Ico.RETURN, "暂无" + KIND_NAME[kind] + "单",
                "点击上方「新建退货单」现场开单；" + KIND_NAME[kind] + "需「确认」后才影响库存。", null, null));
        }
        for (JSONObject r : rows) listBox.addView(row(r), k.full(9));
        listBox.addView(Mob.footer(k, th, loading, noMore, rows.size(), () -> { page++; load(true); }));
    }

    private LinearLayout row(final JSONObject r) {
        final String st = Mob.str(r, "status");
        final String party = purchase() ? Mob.str(r, "supplier_name") : Mob.str(r, "customer_name");
        LinearLayout card = k.cardFlush();
        card.setPadding(k.dp(14), k.dp(12), k.dp(14), k.dp(12));

        LinearLayout top = k.row();
        top.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout mid = k.col();
        mid.addView(k.strong(Mob.dash(party), Kit.T_BODY, th.TXT));
        mid.addView(k.txt(Mob.dash(Mob.str(r, "code")) + " · " + Mob.dash(Mob.str(r, "warehouse_name"))
            + " · " + k.ago(r.optLong("created_at")), Kit.T_MICRO, th.DIM), k.fullTop(4));
        String src = Mob.str(r, "source_code");
        if (!src.isEmpty()) {
            mid.addView(k.txt(SRC_LABEL[kind] + " " + src, Kit.T_MICRO, th.BLUE), k.fullTop(3));
        }
        top.addView(mid, new LinearLayout.LayoutParams(0, -2, 1f));
        LinearLayout right = k.col();
        right.setGravity(Gravity.RIGHT);
        right.addView(k.num(k.money(Mob.num(r, "total")), Kit.T_BODY, th.TXT, true));
        LinearLayout.LayoutParams tp = new LinearLayout.LayoutParams(-2, -2);
        tp.topMargin = k.dp(5);
        right.addView(Mob.pill(k, th, Mob.docText(st), Mob.docColor(th, st)), tp);
        top.addView(right);
        card.addView(top);

        String reason = Mob.str(r, "reason");
        if (!reason.isEmpty()) {
            card.addView(k.txt("原因：" + reason, Kit.T_MICRO, th.DIM), k.fullTop(6));
        }

        k.tap(card, Kit.R_CARD, () -> detail(r.optLong("id")));
        return card;
    }

    // ============================================================
    //  单据详情 / 确认 / 撤销
    // ============================================================

    private void detail(final long id) {
        LinearLayout c = k.col();
        c.addView(k.txt("加载中…", Kit.T_SM, th.DIM));
        h.showSheet(KIND_NAME[kind], "#" + id, c);
        final String url = KIND_LIST[kind] + "/" + id;
        h.bg(() -> {
            JSONObject o = null; String err = null;
            try { o = Api.get(h, url); } catch (Exception e) { err = e.getMessage(); }
            final JSONObject oo = o; final String ee = err;
            h.ui(() -> {
                LinearLayout c2 = k.col();
                if (ee != null) {
                    c2.addView(k.txt(ee, Kit.T_SM, th.DANGER));
                } else if (oo != null) {
                    String st = Mob.str(oo, "status");
                    LinearLayout head = k.card();
                    head.addView(Mob.line(k, th, "单号", Mob.str(oo, "code"), th.TXT));
                    head.addView(Mob.line(k, th, PARTY_LABEL[kind],
                        Mob.dash(purchase() ? Mob.str(oo, "supplier_name") : Mob.str(oo, "customer_name")), th.SUB));
                    head.addView(Mob.line(k, th, "退货仓", Mob.dash(Mob.str(oo, "warehouse_name")), th.SUB));
                    String src = Mob.str(oo, "source_code");
                    head.addView(Mob.line(k, th, SRC_LABEL[kind], src.isEmpty() ? "无原单直退" : src, th.SUB));
                    head.addView(Mob.line(k, th, "状态", Mob.docText(st), Mob.docColor(th, st)));
                    head.addView(Mob.line(k, th, "退货合计", k.money(Mob.num(oo, "total")), th.TXT));
                    String reason = Mob.str(oo, "reason");
                    if (!reason.isEmpty()) head.addView(Mob.line(k, th, "原因", reason, th.SUB));
                    String note = Mob.str(oo, "note");
                    if (!note.isEmpty()) head.addView(Mob.line(k, th, "备注", note, th.SUB));
                    c2.addView(head, k.full(12));

                    // 确认前后库存是否已动 —— 单据上最容易误解的一条
                    if ("draft".equals(st)) {
                        c2.addView(k.txt("此单为草稿：「确认退货」才" + EFFECT_TEXT[kind] + "，当前库存尚未变化。",
                            Kit.T_MICRO, th.WARN), k.full(10));
                    } else if ("confirmed".equals(st)) {
                        c2.addView(k.txt("已确认：库存已" + EFFECT_TEXT[kind] + "。",
                            Kit.T_MICRO, th.OK), k.full(10));
                    }

                    c2.addView(k.strong("退货明细", Kit.T_CAP, th.SUB), k.full(8));
                    JSONArray items = Mob.arr(oo, "items");
                    LinearLayout list = k.card();
                    for (int i = 0; i < items.length(); i++) {
                        JSONObject it = items.optJSONObject(i);
                        if (it == null) continue;
                        if (i > 0) list.addView(k.divider());
                        double qv = Mob.num(it, "qty"), pv = Mob.num(it, "price");
                        list.addView(k.listRow(Ico.BOX, th.BLUE, Mob.dash(Mob.str(it, "product_name")),
                            k.money(pv) + " × " + trim(qv) + " " + Mob.dash(Mob.str(it, "unit")),
                            k.money(qv * pv), null));
                    }
                    if (items.length() == 0) list.addView(k.txt("无明细", Kit.T_CAP, th.DIM));
                    c2.addView(list, k.full(12));

                    if ("draft".equals(st)) {
                        c2.addView(k.primaryBtn("确认退货（" + EFFECT_TEXT[kind] + "）",
                            () -> act(id, "confirm", "已确认退货，" + EFFECT_TEXT[kind])), k.fullTop(6));
                    }
                    if (!"cancelled".equals(st) && !"confirmed".equals(st)) {
                        TextView v = k.ghostBtn("撤销该退货单（无库存影响）", () -> act(id, "cancel", "退货单已撤销"));
                        v.setTextColor(th.DANGER);
                        c2.addView(v, k.fullTop(10));
                    }
                    if ("confirmed".equals(st) && serialHint()) {
                        c2.addView(k.txt("提示：确认退货只按数量回补库存，不会自动回退序列号状态。"
                            + "已挂序列号的整机请到「序列号追溯」把状态改回在库。", Kit.T_MICRO, th.DIM), k.fullTop(10));
                    }
                }
                if (h.overlay().getVisibility() == View.VISIBLE) h.showSheet(KIND_NAME[kind], Mob.dash(Mob.str(oo, "code")), c2);
            });
        });
    }

    /** 仅销售退货存在「序列号回退」的已知边界，采购退货不涉及 */
    private boolean serialHint() { return !purchase(); }

    private void act(final long id, final String a, final String ok) {
        h.hideSheet();
        final String url = KIND_LIST[kind] + "/" + id + "/" + a;
        h.bg(() -> {
            try {
                // v3.99：退货确认回执的 serials.warnings 是「件状态未能核对 / 未回写」的唯一出口，
                // 以前 postNoBody 丢掉 ⇒ 退货件仍挂「已售」或「在库」，还能被再卖一次
                final String warn = Api.receiptWarn(Api.postNoBody(h, url));
                h.ui(() -> { if (warn != null) h.toast(warn); else h.toast(ok); reload(); renderKpi(); });
            } catch (Exception e) { h.ui(() -> h.toastErr(e)); }
        });
    }

    // ============================================================
    //  新建退货单
    // ============================================================

    private void newSheet() {
        resetForm();
        rebuildNewSheet();
    }

    private void resetForm() {
        srcMode = true;                  // 复位到推荐路径（按原单退）
        srcId = 0; srcCode = "";
        whId = 0; whName = "";
        partyId = 0; partyName = "";
        reasonText = ""; noteText = "";
        avails = new JSONArray();
        retQty.clear();
        manual.clear();
    }

    /** 表单内容回写（开子抽屉 / 提交前调用） */
    private void syncNewForm() {
        if (reasonEt != null) reasonText = reasonEt.getText().toString().trim();
        if (noteEt != null) noteText = noteEt.getText().toString().trim();
    }

    private void rebuildNewSheet() {
        final boolean hasSrc = srcId > 0;
        LinearLayout c = k.col();

        // —— 退货方式切换（"哪种方式"与"是否已挑原单"是两件事，不能混成一个状态）——
        LinearLayout modeRow = k.row();
        modeRow.addView(k.chip("按原单退（推荐）", srcMode, () -> {
            syncNewForm();
            srcMode = true;
            if (srcId == 0) pickSource();   // 还没挑原单 → 直接进选择器，少一步
            else rebuildNewSheet();
        }), new LinearLayout.LayoutParams(0, -2, 1f));
        TextView direct = k.chip("无原单直退", !srcMode, () -> {
            if (!srcMode) return;
            syncNewForm();
            srcMode = false;
            srcId = 0; srcCode = "";
            avails = new JSONArray();
            retQty.clear();
            rebuildNewSheet();
        });
        LinearLayout.LayoutParams dp = new LinearLayout.LayoutParams(0, -2, 1f);
        dp.leftMargin = k.dp(7);
        modeRow.addView(direct, dp);
        c.addView(modeRow, k.full(10));

        if (srcMode) {
            // —— 有源：原单（未选时给出明确入口）——
            TextView sBtn = k.ghostBtn(hasSrc
                ? SRC_LABEL[kind] + "：" + srcCode + "（点击更换）"
                : "选择" + SRC_LABEL[kind] + "（必填 · 点此选择）", null);
            k.tap(sBtn, Kit.R_CTRL, () -> { syncNewForm(); pickSource(); });
            c.addView(sBtn, k.full(9));
            if (!hasSrc) {
                c.addView(k.txt("只有「已确认」的" + SRC_LABEL[kind] + "才能按原单退。选好后这里会自动列出"
                    + "每件的「已退 / 可退」，本次退货量不会超过原始数量。", Kit.T_MICRO, th.DIM), k.fullTop(6));
            }
        }

        if (srcMode && hasSrc) {
            double capSum = 0, pickSum = 0;
            int pickCnt = 0;
            c.addView(k.sectionHeader("可退清单", "已退 / 可退由后端按累计退货算出"), k.fullTop(10));
            LinearLayout list = k.cardFlush();
            list.setPadding(k.dp(14), k.dp(10), k.dp(14), k.dp(10));
            if (avails.length() == 0) {
                list.addView(k.txt("可退清单为空 —— 该原单已全部退完。", Kit.T_SM, th.DIM));
            }
            for (int i = 0; i < avails.length(); i++) {
                final JSONObject it = avails.optJSONObject(i);
                if (it == null) continue;
                final long sid = it.optLong("src_item_id");
                final double max = Mob.num(it, "returnable");
                final double price = Mob.num(it, "price");
                capSum += max * price;
                Double sel = retQty.get(sid);
                double q = sel == null ? 0 : sel;
                if (q > 0) { pickSum += q * price; pickCnt++; }

                if (i > 0) list.addView(k.divider());
                LinearLayout r = k.row();
                r.setPadding(0, k.dp(9), 0, k.dp(9));
                r.setGravity(Gravity.CENTER_VERTICAL);

                // 勾选态用图标区分，且整行可点（触达面积大，戴手套也好点）
                r.addView(new IconView(h, sel != null ? Ico.CHECK_C : Ico.DOT,
                    sel != null ? th.OK : th.DIM, k.dp(20), 1.1f),
                    new LinearLayout.LayoutParams(k.dp(20), k.dp(20)));

                LinearLayout mid = k.col();
                LinearLayout.LayoutParams mp = new LinearLayout.LayoutParams(0, -2, 1f);
                mp.leftMargin = k.dp(10);
                mid.addView(k.strong(Mob.dash(Mob.str(it, "product_name")), Kit.T_SM, th.TXT));
                double sold = Mob.num(it, "sold_qty"), ret = Mob.num(it, "returned_qty");
                mid.addView(k.txt("原 " + trim(sold) + " · 已退 " + trim(ret) + " · 可退 " + trim(max),
                    Kit.T_MICRO, max > 0 ? th.SUB : th.DANGER), k.fullTop(3));
                r.addView(mid, mp);

                LinearLayout right = k.col();
                right.setGravity(Gravity.RIGHT);
                TextView qv = k.num(q > 0 ? trim(q) : "—", Kit.T_BODY, q > 0 ? th.ACC : th.DIM, true);
                right.addView(qv);
                if (max > 0) right.addView(k.txt(k.money(q * price), Kit.T_MICRO, th.DIM), k.fullTop(3));
                r.addView(right);

                k.tap(r, Kit.R_CTRL, () -> { syncNewForm(); editQty(sid, max, Mob.str(it, "product_name")); });
                list.addView(r);
            }
            c.addView(list, k.full(10));
            if (avails.length() > 0) {
                c.addView(k.txt("已选 " + pickCnt + " 项 · 本次退货 " + k.money(pickSum)
                    + "（可退上限 " + k.money(capSum) + "）", Kit.T_MICRO, pickSum > 0 ? th.TXT : th.WARN), k.full(8));
            }
        }

        if (!srcMode) {
            // —— 无源直退：往来单位必填（后端 customer_required_for_direct / supplier_required_for_direct）——
            TextView pBtn = k.ghostBtn(partyId > 0
                ? PARTY_LABEL[kind] + "：" + partyName : PARTY_LABEL[kind] + "（直退必填）", null);
            k.tap(pBtn, Kit.R_CTRL, () -> { syncNewForm(); pickParty(); });
            c.addView(pBtn, k.full(9));

            TextView addP = k.ghostBtn("＋ 添加退货商品", null);
            k.tap(addP, Kit.R_CTRL, () -> { syncNewForm(); pickProduct(); });
            c.addView(addP, k.full(9));

            c.addView(k.sectionHeader("退货明细", manual.size() + " 项"), k.fullTop(10));
            LinearLayout list = k.cardFlush();
            list.setPadding(k.dp(14), k.dp(10), k.dp(14), k.dp(10));
            if (manual.isEmpty()) {
                list.addView(k.txt("还没有商品 —— 点上方「添加退货商品」。", Kit.T_SM, th.DIM));
            }
            double sum = 0;
            for (int i = 0; i < manual.size(); i++) {
                final JSONObject m = manual.get(i);
                if (m == null) continue;
                if (i > 0) list.addView(k.divider());
                double qv2 = m.optDouble("qty", 0), pv = m.optDouble("price", 0);
                sum += qv2 * pv;
                LinearLayout r = k.row();
                r.setGravity(Gravity.CENTER_VERTICAL);
                r.setPadding(0, k.dp(9), 0, k.dp(9));
                LinearLayout mid = k.col();
                mid.addView(k.strong(Mob.dash(m.optString("name")), Kit.T_SM, th.TXT));
                mid.addView(k.txt(k.money(pv) + " × " + trim(qv2) + " " + m.optString("unit"),
                    Kit.T_MICRO, th.SUB), k.fullTop(3));
                r.addView(mid, new LinearLayout.LayoutParams(0, -2, 1f));
                r.addView(k.num(k.money(qv2 * pv), Kit.T_BODY, th.TXT, true));
                // 循环变量 i 非 effectively final，lambda 里必须先拷成 final 局部量
                final int mi = i;
                k.tap(r, Kit.R_CTRL, () -> { syncNewForm(); editManual(mi); });
                list.addView(r);
            }
            c.addView(list, k.full(10));
            if (!manual.isEmpty()) c.addView(k.txt("合计 " + k.money(sum), Kit.T_MICRO, th.TXT), k.full(8));
        }

        // —— 公共字段 ——
        TextView wBtn = k.ghostBtn(whId > 0 ? "退货仓：" + whName : "退货仓（必填）", null);
        k.tap(wBtn, Kit.R_CTRL, () -> {
            syncNewForm();
            h.pickEntity(purchase() ? "退货出库仓" : "退货入库仓", "/api/warehouses", "name", "location",
                whId, false, null, (id, name) -> { whId = id; whName = name; rebuildNewSheet(); });
        });
        c.addView(wBtn, k.full(9));

        reasonEt = k.field("退货原因（可选，如「型号不符」）");
        if (!reasonText.isEmpty()) reasonEt.setText(reasonText);
        c.addView(reasonEt, k.full(9));

        noteEt = k.field("备注（可选）");
        if (!noteText.isEmpty()) noteEt.setText(noteText);
        c.addView(noteEt, k.full(9));

        c.addView(k.primaryBtn("创建退货单（草稿）", this::submit), k.fullTop(14));
        c.addView(k.txt("创建后为草稿，点「确认退货」才" + EFFECT_TEXT[kind] + "。"
            + (purchase() ? "" : "序列号状态不会自动回退，需到「序列号追溯」单独处理。"),
            Kit.T_MICRO, th.DIM), k.fullTop(10));
        h.showSheet("新建" + KIND_NAME[kind], purchase() ? "退回供应商 · 出库" : "客户退货 · 入库", c);
    }

    /** 逐项改退货量（上限＝后端算出的可退量，前端不让你填必然被拒的值） */
    private void editQty(final long sid, final double max, String name) {
        LinearLayout c = k.col();
        c.addView(k.txt(name, Kit.T_SM, th.SUB), k.full(10));
        c.addView(k.txt("本次可退上限 " + trim(max) + "（＝原始数量 − 已确认退货）", Kit.T_MICRO, th.DIM), k.full(8));
        final EditText qe = k.field("本次退货数量");
        qe.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        Double cur = retQty.get(sid);
        if (cur != null && cur > 0) qe.setText(trim(cur));
        c.addView(qe, k.full(12));
        c.addView(k.primaryBtn("保存", () -> {
            double v = parseNum(qe.getText().toString());
            if (v < 0) v = 0;
            if (v > max) { h.toast("不能超过可退数量 " + trim(max)); return; }
            if (v <= 0) retQty.remove(sid); else retQty.put(sid, v);
            h.hideSheet();
            rebuildNewSheet();
        }), k.full(0));
        c.addView(k.textBtn("全退（" + trim(max) + "）", th.ACC, () -> {
            if (max <= 0) { h.toast("该项已无可退数量"); return; }
            retQty.put(sid, max);
            h.hideSheet();
            rebuildNewSheet();
        }), k.fullTop(12));
        c.addView(k.textBtn("清空该项", th.DANGER, () -> {
            retQty.remove(sid);
            h.hideSheet();
            rebuildNewSheet();
        }), k.fullTop(8));
        h.showSheet("退货数量", name, c);
    }

    private void editManual(final int idx) {
        final JSONObject m = manual.get(idx);
        if (m == null) return;
        LinearLayout c = k.col();
        c.addView(k.txt(m.optString("name"), Kit.T_SM, th.SUB), k.full(12));
        final EditText qe = k.field("退货数量");
        qe.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        qe.setText(trim(m.optDouble("qty", 0)));
        final EditText pe = k.field("退货单价（元）");
        pe.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        pe.setText(trim(m.optDouble("price", 0)));
        c.addView(k.strong("数量", Kit.T_CAP, th.SUB), k.full(6));
        c.addView(qe, k.full(12));
        c.addView(k.strong("单价", Kit.T_CAP, th.SUB), k.full(6));
        c.addView(pe, k.full(16));
        c.addView(k.primaryBtn("保存", () -> {
            double q = parseNum(qe.getText().toString());
            double p = parseNum(pe.getText().toString());
            if (q <= 0) { h.toast("数量需大于 0"); return; }
            if (p < 0) { h.toast("单价不能为负"); return; }
            try { m.put("qty", q); m.put("price", p); } catch (Exception ignore) { }
            h.hideSheet();
            rebuildNewSheet();
        }), k.full(0));
        c.addView(k.textBtn("移除该商品", th.DANGER, () -> {
            manual.remove(idx);
            h.hideSheet();
            rebuildNewSheet();
        }), k.fullTop(12));
        h.showSheet("修改退货明细", m.optString("name"), c);
    }

    // ============================================================
    //  选择器：原单 / 往来单位 / 商品
    // ============================================================

    private void pickSource() {
        LinearLayout c = k.col();
        c.addView(k.txt("加载中…", Kit.T_SM, th.DIM));
        h.showSheet("选择" + SRC_LABEL[kind], "仅「已确认」单据可退", c);
        final String url = SRC_API[kind] + "?status=confirmed&pageSize=50";
        final int kd = kind;
        h.bg(() -> {
            JSONArray rs = null; String err = null;
            try { rs = Api.get(h, url).optJSONArray("rows"); } catch (Exception e) { err = e.getMessage(); }
            final JSONArray rr = rs; final String ee = err;
            h.ui(() -> {
                LinearLayout c2 = k.col();
                if (ee != null) {
                    c2.addView(k.txt(ee, Kit.T_SM, th.DANGER));
                } else if (rr == null || rr.length() == 0) {
                    c2.addView(k.emptyState(Ico.RECEIPT, "没有可退的" + SRC_LABEL[kd],
                        "只有「已确认」的" + SRC_LABEL[kd] + "才能按原单退货。可用「无原单直退」补录。", null, null));
                } else {
                    for (int i = 0; i < rr.length(); i++) {
                        final JSONObject o = rr.optJSONObject(i);
                        if (o == null) continue;
                        final String party = kd == 0 ? Mob.str(o, "customer_name") : Mob.str(o, "supplier_name");
                        c2.addView(k.listRow(Ico.RECEIPT, th.BLUE, Mob.dash(Mob.str(o, "code")),
                            Mob.dash(party) + " · " + k.ago(o.optLong("created_at")),
                            k.money(Mob.num(o, "total")),
                            () -> {
                                syncNewForm();
                                srcId = o.optLong("id");
                                srcCode = Mob.str(o, "code");
                                // 原单的仓与往来单位是最贴近的默认值，但仍可改
                                if (whId == 0) {
                                    whId = o.optLong("warehouse_id");
                                    whName = Mob.str(o, "warehouse_name");
                                }
                                if (partyId == 0) {
                                    partyId = kd == 0 ? o.optLong("customer_id") : o.optLong("supplier_id");
                                    partyName = party;
                                }
                                retQty.clear();
                                avails = new JSONArray();
                                rebuildNewSheet();
                                loadAvail();
                            }));
                    }
                }
                if (h.overlay().getVisibility() == View.VISIBLE) h.showSheet("选择" + SRC_LABEL[kd], "仅「已确认」单据可退", c2);
            });
        });
    }

    private void loadAvail() {
        final String url = purchase()
            ? "/api/purchases/" + srcId + "/returnable"
            : "/api/sales/" + srcId + "/returnable";
        h.bg(() -> {
            JSONObject o = null; String err = null;
            try { o = Api.get(h, url); } catch (Exception e) { err = e.getMessage(); }
            final JSONObject oo = o; final String ee = err;
            h.ui(() -> {
                if (ee != null) {
                    h.toast("读取可退清单失败：" + ee);
                    avails = new JSONArray();
                } else {
                    avails = Mob.arr(oo, "items");
                    // 深链接场景 srcCode 尚未从选单步骤拿到，这里用可退接口回带的源单号补上
                    JSONObject sale = oo.optJSONObject("sale");
                    if (sale != null) srcCode = Mob.str(sale, "code");
                }
                if (h.overlay().getVisibility() == View.VISIBLE) rebuildNewSheet();
            });
        });
    }

    private void pickParty() {
        syncNewForm();
        final String url = purchase() ? "/api/suppliers" : "/api/customers";
        h.pickEntity("选择" + PARTY_LABEL[kind], url, "name", "phone", partyId, false, null,
            (id, name) -> { partyId = id; partyName = name; rebuildNewSheet(); });
    }

    private void pickProduct() {
        LinearLayout c = k.col();
        final LinearLayout box = k.col();
        c.addView(k.searchBox("搜索商品名 / SKU / 物料码", new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int st, int cnt, int after) { }
            @Override public void onTextChanged(CharSequence s, int st, int before, int cnt) { }
            @Override public void afterTextChanged(Editable e) { listProducts(box, e.toString().trim()); }
        }), k.full(10));
        c.addView(box);
        h.showSheet("添加退货商品", "直退明细", c);
        listProducts(box, "");
    }

    private void listProducts(final LinearLayout box, final String q) {
        box.removeAllViews();
        box.addView(k.txt("加载中…", Kit.T_SM, th.DIM));
        final boolean pch = purchase();
        final String url = "/api/products?pageSize=80" + (q.isEmpty() ? "" : "&q=" + Uri.encode(q));
        h.bg(() -> {
            JSONArray rs = null; String err = null;
            try { rs = Api.get(h, url).optJSONArray("rows"); } catch (Exception e) { err = e.getMessage(); }
            final JSONArray rr = rs; final String ee = err;
            h.ui(() -> {
                box.removeAllViews();
                if (ee != null) { box.addView(k.txt(ee, Kit.T_SM, th.DANGER)); return; }
                if (rr == null || rr.length() == 0) {
                    box.addView(k.emptyState(Ico.BOX, "未找到商品", "换个关键词试试。", null, null));
                    return;
                }
                for (int i = 0; i < rr.length(); i++) {
                    final JSONObject p = rr.optJSONObject(i);
                    if (p == null) continue;
                    // 无源直退没有原单价可继承：默认取进价/售价，仍可在明细里改
                    final double price = pch ? p.optDouble("cost_price", 0) : p.optDouble("sale_price", 0);
                    box.addView(k.listRow(Ico.BOX, th.BLUE, Mob.dash(p.optString("name")),
                        "库存 " + trim(p.optDouble("total_qty", 0)) + " " + p.optString("unit", "")
                            + " · " + (pch ? "进价 " : "售价 ") + k.money(price),
                        null, () -> addManual(p, price)));
                }
            });
        });
    }

    private void addManual(JSONObject p, double price) {
        syncNewForm();
        JSONObject m = new JSONObject();
        try {
            m.put("product_id", p.optLong("id"));
            m.put("name", p.optString("name"));
            m.put("unit", p.optString("unit", ""));
            m.put("qty", 1);
            m.put("price", price);
        } catch (Exception ignore) { }
        manual.add(m);
        rebuildNewSheet();
    }

    // ============================================================
    //  提交
    // ============================================================

    private void submit() {
        syncNewForm();
        if (whId == 0) { h.toast("请选择退货仓"); return; }
        if (srcMode && srcId == 0) {
            h.toast("请先选择" + SRC_LABEL[kind] + "，或改为「无原单直退」");
            return;
        }
        final boolean hasSrc = srcMode && srcId > 0;
        if (!hasSrc && partyId == 0) {
            h.toast("无原单直退必须选择" + PARTY_LABEL[kind]);
            return;
        }
        JSONArray items = new JSONArray();
        try {
            if (hasSrc) {
                for (int i = 0; i < avails.length(); i++) {
                    JSONObject it = avails.optJSONObject(i);
                    if (it == null) continue;
                    long sid = it.optLong("src_item_id");
                    Double q = retQty.get(sid);
                    if (q == null || q <= 0) continue;
                    JSONObject o = new JSONObject();
                    o.put("product_id", it.optLong("product_id"));
                    o.put("qty", q);
                    o.put("src_item_id", sid);
                    items.put(o);
                }
            } else {
                for (JSONObject m : manual) {
                    if (m == null) continue;
                    JSONObject o = new JSONObject();
                    o.put("product_id", m.optLong("product_id"));
                    o.put("qty", m.optDouble("qty", 0));
                    o.put("price", m.optDouble("price", 0));
                    items.put(o);
                }
            }
        } catch (Exception ignore) { }

        if (items.length() == 0) {
            h.toast(hasSrc ? "请勾选要退的商品并填写数量" : "请至少添加一项退货商品");
            return;
        }

        final JSONObject b = new JSONObject();
        try {
            if (hasSrc) b.put(purchase() ? "source_purchase_id" : "source_sale_id", srcId);
            b.put("warehouse_id", whId);
            if (partyId > 0) b.put(purchase() ? "supplier_id" : "customer_id", partyId);
            if (!reasonText.isEmpty()) b.put("reason", reasonText);
            if (!noteText.isEmpty()) b.put("note", noteText);
            b.put("items", items);
        } catch (Exception ignore) { }

        final String url = KIND_LIST[kind];
        h.hideSheet();
        h.bg(() -> {
            try {
                Api.post(h, url, b);
                h.ui(() -> {
                    h.toast("退货单已创建为草稿，需「确认退货」才" + EFFECT_TEXT[kind]);
                    resetForm();
                    reload();
                    renderKpi();
                });
            } catch (Exception e) { h.ui(() -> h.toastErr(e)); }
        });
    }

    // ============================================================
    //  工具
    // ============================================================

    private static String trim(double d) {
        if (d == Math.floor(d) && !Double.isInfinite(d)) return String.valueOf((long) d);
        return String.valueOf(d);
    }

    private static double parseNum(String s) {
        if (s == null) return 0;
        try { return Double.parseDouble(s.trim()); } catch (Exception e) { return 0; }
    }
}
