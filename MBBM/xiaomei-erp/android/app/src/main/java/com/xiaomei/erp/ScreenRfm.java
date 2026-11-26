package com.xiaomei.erp;

import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;

/**
 * RFM 客户分层 · 四档汇总 / 分层名单 / 重新分析（v3.110）
 *
 * 后端 v3.73（迁移 034）已提供 refreshRfm / listRfmStats，Web 端挂在
 * 「客户关系 → RFM分层」tab（crmRenderRfm），手机端此前零入口。本屏补齐：
 *
 *   GET  /api/crm/customers?kw=    客户行（crmCustomerList 是 SELECT c.*，
 *                                  因此自带 rfm_label / rfm_r / rfm_f / rfm_m / rfm_updated_at）
 *   POST /api/customers/rfm/refresh 重新分析（后端 may('crm','create') 鉴权）
 *        → { ok:true, counted:N }   ⚠ Web 的 toast 读的是 r.updated（后端没这个字段，恒不显示数字），
 *          本屏按真实字段 counted 显示，不复制这个缺陷。
 *
 * 🔴 口径决策：不调用 GET /api/customers/rfm/stats。
 *    该端点 return json(rows) 返回的是「JSON 数组」，而 Api.call 在唯一解析入口
 *    强制 new JSONObject(body)（Api.java:136），数组会被判成「HTTP 200 异常响应」。
 *    Web 也没用它 —— crmRenderRfm 直接对 crmData.customers 本地分组。
 *    本屏同样本地分组：四档计数、已分层/总客户数、分层名单都来自同一份客户行，
 *    零解析风险，且与 Web 逐字同口径。
 *
 * 分层判据（后端 refreshRfm，端上只展示不重算，避免出现第二套真相）：
 *   只统计 status='confirmed' 且 customer_id 非空的销售单；
 *   R = 距今最近一次成交天数，F = 成交单数，M = SUM(total)
 *   高价值   R≤30 且 F≥3 且 M≥5000
 *   潜力     R≤90 且 (F≥2 或 M≥2000)
 *   流失风险 R>180
 *   其余     普通
 *
 * 权限：后端 may('crm','create') 按内置矩阵只挡 viewer（owner/admin/operator 全动作），
 * 自定义角色由后端 403 兜底 —— 与 Web 及「客户专属价」屏同一套判断。
 */
public class ScreenRfm {

    /** 与 Web grouped / rfmColor 完全相同的四档顺序 */
    private static final String[] LABELS = {"高价值", "潜力", "普通", "流失风险"};

    private final MainActivity h;
    private final Kit k;
    private final XTheme th;

    private FrameLayout hostBox;
    private LinearLayout rootCol;
    private LinearLayout summaryBox;
    private LinearLayout listBox;
    private boolean loading = false;
    private String keyword = "";
    private String filter = "";                 // "" = 全部，其余为 LABELS 之一
    private final List<JSONObject> rows = new ArrayList<>();
    private final Handler searchHandler = new Handler(Looper.getMainLooper());
    private Runnable searchTask;

    public static View build(MainActivity h, Object arg) {
        return new ScreenRfm(h).assemble();
    }

    private ScreenRfm(MainActivity h) {
        this.h = h;
        this.k = h.k;
        this.th = h.th;
    }

    private View assemble() {
        hostBox = new FrameLayout(h);
        rootCol = k.page();
        rootCol.addView(buildTopBar());
        summaryBox = k.col();
        rootCol.addView(summaryBox);
        listBox = k.col();
        rootCol.addView(listBox);
        hostBox.addView(k.scroll(rootCol), new ViewGroup.LayoutParams(-1, -1));
        h.setRefresh(this::load);
        load();
        return hostBox;
    }

    // ============ 顶部：搜索 + 重新分析 + 分层筛选（构建一次，不重建以防丢字） ============

    private View buildTopBar() {
        LinearLayout box = k.col();
        LinearLayout top = k.row();
        top.setGravity(Gravity.CENTER_VERTICAL);
        top.setPadding(0, k.dp(2), 0, k.dp(6));
        LinearLayout.LayoutParams sbLp = new LinearLayout.LayoutParams(0, -2, 1f);
        sbLp.rightMargin = k.dp(8);
        top.addView(k.searchBox("搜索客户名称 / 联系人 / 电话", new Kit.SimpleWatcher() {
            @Override
            public void afterTextChanged(android.text.Editable s) {
                keyword = s.toString().trim();
                if (searchTask != null) searchHandler.removeCallbacks(searchTask);
                searchTask = () -> load();
                searchHandler.postDelayed(searchTask, 300);
            }
        }), sbLp);
        if (canRefresh()) top.addView(k.textBtn("重新分析", th.ACC, this::confirmRefresh));
        box.addView(top);

        String[] labels = {"全部", "高价值", "潜力", "普通", "流失风险"};
        String[] vals = {"", "高价值", "潜力", "普通", "流失风险"};
        box.addView(chipGroup(labels, vals, filter, v -> { filter = v; load(); }), k.full(8));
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
                    TextView tv = chips.get(j);
                    tv.setBackground(on2 ? k.solid(th.ACC, Kit.R_PILL)
                        : k.roundStroke(Kit.R_PILL, th.PANEL2, th.hairline(), 1f));
                    tv.setTextColor(on2 ? k.onAccent() : th.SUB);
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

    // ============ 数据加载 ============

    private void load() {
        if (loading) return;
        loading = true;
        h.bg(() -> {
            JSONObject data = null;
            Exception err = null;
            try {
                StringBuilder path = new StringBuilder("/api/crm/customers?kw=");
                if (!keyword.isEmpty()) path.append(android.net.Uri.encode(keyword));
                data = Api.get(h, path.toString());
            } catch (Exception e) { err = e; }
            final JSONObject d2 = data;
            final Exception e2 = err;
            h.ui(() -> {
                loading = false;
                renderSummary(d2, e2);
                renderList(d2, e2);
                h.doneRefresh();
            });
        });
    }

    // ============ 汇总（与 Web crmRenderRfm 同算法：本地按 rfm_label 分组） ============

    private void renderSummary(JSONObject data, Exception err) {
        summaryBox.removeAllViews();
        if (err != null || data == null) return;   // 错误由列表区统一展示，避免双份红字

        int[] counts = new int[LABELS.length];
        int analyzed = 0;
        int total = 0;
        JSONArray arr = data.optJSONArray("rows");
        for (int i = 0; arr != null && i < arr.length(); i++) {
            JSONObject c = arr.optJSONObject(i);
            if (c == null) continue;
            total++;
            int idx = labelIndex(c.optString("rfm_label", ""));
            if (idx >= 0) { counts[idx]++; analyzed++; }
        }

        LinearLayout card = k.card();
        for (int band = 0; band < 2; band++) {
            LinearLayout line = k.row();
            for (int col = 0; col < 2; col++) {
                final int idx = band * 2 + col;
                LinearLayout cell = k.col();
                cell.addView(k.txt("● " + LABELS[idx], Kit.T_CAP, colorOf(idx)));
                TextView v = k.num(String.valueOf(counts[idx]), Kit.T_H3, colorOf(idx), true);
                v.setPadding(0, k.dp(4), 0, 0);
                cell.addView(v);
                String pct = analyzed > 0
                    ? (Math.round(counts[idx] * 100.0 / analyzed) + "% 已分层") : "尚未分层";
                cell.addView(k.txt(pct, Kit.T_MICRO, th.DIM), k.fullTop(2));
                line.addView(cell, new LinearLayout.LayoutParams(0, -2, 1f));
            }
            card.addView(line);
            if (band == 0) card.addView(k.txt("", Kit.T_MICRO, th.DIM), k.fullTop(6));
        }
        card.addView(k.txt(analyzed + " / " + total + " 位客户已分层", Kit.T_CAP, th.SUB), k.fullTop(10));
        summaryBox.addView(card, k.full(10));
        summaryBox.addView(k.txt("按已确认销售单计算：R 最近成交天数 · F 成交单数 · M 累计金额；"
            + "高价值 R≤30 且 F≥3 且 M≥5000，流失风险 R>180。分层由后端统一重算。",
            Kit.T_MICRO, th.DIM), k.full(10));
        if (!canRefresh()) {
            summaryBox.addView(k.txt("当前角色（" + MainActivity.roleLabel(h.activeRole)
                    + "）为只读，不能重新分析；如需重算请用老板 / 管理员账号。",
                Kit.T_MICRO, th.DIM), k.fullTop(2));
        }
    }

    // ============ 分层名单（筛选在端上做，与 Web crmFilterCustomers 一致） ============

    private void renderList(JSONObject data, Exception err) {
        rows.clear();
        listBox.removeAllViews();
        if (data == null) {
            listBox.addView(k.emptyState(Ico.ALERT, "客户数据加载失败",
                err instanceof Api.ApiException ? err.getMessage() : "请检查网络后下拉重试",
                "重新加载", this::load), k.full(10));
            return;
        }

        JSONArray arr = data.optJSONArray("rows");
        int analyzed = 0;
        for (int i = 0; arr != null && i < arr.length(); i++) {
            JSONObject c = arr.optJSONObject(i);
            if (c == null) continue;
            String label = c.optString("rfm_label", "");
            if (labelIndex(label) >= 0) analyzed++;
            if (filter.isEmpty() || filter.equals(label)) rows.add(c);
        }

        if (rows.isEmpty()) {
            if (analyzed == 0 && filter.isEmpty() && keyword.isEmpty()) {
                listBox.addView(k.emptyState(Ico.CHART, "尚未分析客户分层",
                    canRefresh()
                        ? "点右上角「重新分析」，按已确认销售单自动给客户打上高价值 / 潜力 / 普通 / 流失风险标签。"
                        : "请联系老板 / 管理员在「客户关系 → RFM分层」执行一次分析。",
                    canRefresh() ? "重新分析分层" : null,
                    canRefresh() ? this::confirmRefresh : null), k.full(10));
            } else {
                listBox.addView(k.emptyState(Ico.USERS, "没有匹配的客户",
                    "换个分层或搜索词试试；分层标签需重新分析后才会生成。",
                    "清除筛选", () -> { filter = ""; keyword = ""; load(); }), k.full(10));
            }
            return;
        }

        listBox.addView(k.sectionHeader("分层名单", rows.size() + " 位客户"), k.full(8));
        for (int i = 0; i < rows.size(); i++) {
            listBox.addView(customerCard(rows.get(i)), k.full(10));
        }
    }

    private View customerCard(final JSONObject c) {
        final String name = c.optString("name", "未命名客户");
        final String label = c.optString("rfm_label", "");
        final int idx = labelIndex(label);
        final int r = c.optInt("rfm_r", -1);
        final int f = c.optInt("rfm_f", -1);
        final double m = c.optDouble("rfm_m", 0);
        final long at = c.optLong("rfm_updated_at", 0);

        LinearLayout card = k.card();
        LinearLayout row = k.row();
        row.setGravity(Gravity.CENTER_VERTICAL);

        LinearLayout mid = k.col();
        TextView nm = k.strong(name, Kit.T_BODY, th.TXT);
        nm.setSingleLine(true);
        nm.setEllipsize(android.text.TextUtils.TruncateAt.END);
        mid.addView(nm);

        StringBuilder meta = new StringBuilder();
        String phone = c.optString("phone", "");
        if (!phone.isEmpty()) meta.append(phone);
        String level = c.optString("level", "");
        if (!level.isEmpty()) meta.append(meta.length() > 0 ? " · " : "").append("等级 ").append(level);
        if (meta.length() > 0) mid.addView(k.txt(meta.toString(), Kit.T_MICRO, th.DIM), k.fullTop(2));
        row.addView(mid, new LinearLayout.LayoutParams(0, -2, 1f));

        if (idx >= 0) row.addView(k.tag(LABELS[idx], colorOf(idx)));
        else row.addView(k.tag("未分析", th.DIM));
        card.addView(row);

        if (idx >= 0) {
            StringBuilder rfm = new StringBuilder();
            rfm.append("R ").append(r >= 0 ? r + " 天前" : "—")
               .append(" · F ").append(f >= 0 ? f + " 单" : "—")
               .append(" · M ").append(k.money(m));
            if (at > 0) rfm.append(" · ").append(k.ago(at)).append("分析");
            card.addView(k.txt(rfm.toString(), Kit.T_CAP, th.SUB), k.fullTop(8));
        } else {
            card.addView(k.txt("暂无成交分层数据，重新分析后生成标签", Kit.T_CAP, th.DIM), k.fullTop(8));
        }
        k.tap(card, Kit.R_CARD, () -> openDetail(c));
        return card;
    }

    // ============ 客户详情 ============

    private void openDetail(final JSONObject c) {
        final String name = c.optString("name", "未命名客户");
        final String label = c.optString("rfm_label", "");
        final int idx = labelIndex(label);
        LinearLayout box = k.col();
        LinearLayout info = k.card();
        info.addView(k.kvRow("客户", name));
        info.addView(k.kvRow("分层", idx >= 0 ? LABELS[idx] : "未分析"));
        info.addView(k.kvRow("R 最近成交", c.optInt("rfm_r", -1) >= 0
            ? c.optInt("rfm_r", -1) + " 天前" : "—"));
        info.addView(k.kvRow("F 成交单数", c.optInt("rfm_f", -1) >= 0
            ? c.optInt("rfm_f", -1) + " 单" : "—"));
        info.addView(k.kvRow("M 累计金额", k.money(c.optDouble("rfm_m", 0))));
        String tier = c.optString("tier_name", "");
        if (!tier.isEmpty()) info.addView(k.kvRow("客户等级", tier));
        box.addView(info, k.full(10));
        box.addView(k.txt("分层只统计已确认销售单；未确认 / 已作废单据不计入 R、F、M。"
            + "若数据有变，重新分析即可刷新全部客户标签。", Kit.T_CAP, th.DIM), k.full(10));
        h.showSheet("客户分层 · " + name, null, box);
    }

    // ============ 重新分析（viewer 无按钮；后端 403 兜底自定义角色） ============

    private void confirmRefresh() {
        if (!canRefresh()) return;
        LinearLayout c = k.col();
        c.addView(k.txt("将按已确认销售单重算全部客户的 R / F / M，并覆盖现有分层标签。"
            + "不会改动客户档案与单据，但分层结果会更新。", Kit.T_CAP, th.SUB), k.full(10));
        TextView go = k.primaryBtn("确认重新分析", this::doRefresh);
        go.setTextColor(k.onAccent());
        c.addView(go, k.fullTop(8));
        c.addView(k.ghostBtn("取消", h::hideSheet), k.fullTop(8));
        h.showSheet("重新分析客户分层", null, c);
    }

    private void doRefresh() {
        h.bg(() -> {
            JSONObject res = null;
            Exception err = null;
            try {
                res = Api.postNoBody(h, "/api/customers/rfm/refresh");
            } catch (Exception e) { err = e; }
            final JSONObject d = res;
            final Exception e2 = err;
            h.ui(() -> {
                if (e2 != null) { h.toastErr(e2); return; }
                h.hideSheet();
                int counted = d == null ? 0 : d.optInt("counted", 0);
                h.toast("已重新分析 " + counted + " 位客户");
                load();
            });
        });
    }

    // ============ 口径工具 ============

    /** 与后端 refreshRfm / Web crmRenderRfm 的四档标签逐字一致 */
    private static int labelIndex(String label) {
        for (int i = 0; i < LABELS.length; i++) if (LABELS[i].equals(label)) return i;
        return -1;
    }

    /** 配色按 Web rfmColor 的语义映射到主题令牌（红 / 橙 / 灰 / 蓝） */
    private int colorOf(int idx) {
        switch (idx) {
            case 0: return th.DANGER;   // 高价值 #e5002b
            case 1: return th.AMBER;    // 潜力   #fa8c16
            case 2: return th.DIM;      // 普通   #8c8c8c
            default: return th.BLUE;    // 流失风险 #1677ff
        }
    }

    /** 后端 hasPerm 内置矩阵：owner 恒放行、admin/operator 全动作、viewer 仅 view */
    private boolean canRefresh() {
        String r = h.activeRole == null ? "" : h.activeRole;
        return !"viewer".equals(r);
    }
}
