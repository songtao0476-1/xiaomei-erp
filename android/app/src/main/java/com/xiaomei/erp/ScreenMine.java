package com.xiaomei.erp;

import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 我的 · 账号 / 账套 / 外观 / 功能模块 / 关于
 *
 * 「功能模块」直接读写账套级开关（/api/settings/modules），与网页端、注册时的行业匹配完全同源 ——
 * 换端不丢配置，也不会出现两端能力不一致。
 */
public class ScreenMine {

    private static final String[][] GROUPS = {
        {"oper", "运营"}, {"acct", "会计"}, {"biz", "业务"}, {"cust", "客户与售后"}, {"hr", "组织"}, {"sys", "系统"}
    };

    public static View build(final MainActivity h) {
        final Kit k = h.k;
        final XTheme th = h.th;

        LinearLayout col = k.page();
        col.setPadding(k.dp(16), k.dp(14), k.dp(16), k.dp(96));

        // ==================== 资料头 ====================
        LinearLayout prof = k.row();
        prof.setBackground(k.cardBg());
        prof.setPadding(k.dp(16), k.dp(16), k.dp(16), k.dp(16));
        prof.addView(k.avatar(h.activeWsName, h.userEmail, 54),
            new LinearLayout.LayoutParams(k.dp(54), k.dp(54)));
        LinearLayout info = k.col();
        LinearLayout.LayoutParams ip = new LinearLayout.LayoutParams(0, -2, 1f);
        ip.leftMargin = k.dp(13);
        String nm = h.userEmail.isEmpty() ? "已登录" : h.userEmail;
        TextView name = k.strong(nm, Kit.T_H3, th.TXT);
        name.setSingleLine(true);
        name.setEllipsize(android.text.TextUtils.TruncateAt.END);
        info.addView(name);
        info.addView(k.txt(roleLine(h), Kit.T_CAP, th.DIM), k.fullTop(4));
        prof.addView(info, ip);
        col.addView(prof, k.full(12));

        // ==================== 当前账套 ====================
        LinearLayout wsCard = k.card();
        LinearLayout wr = k.row();
        LinearLayout wl = k.col();
        wl.addView(k.txt("当前账套", Kit.T_MICRO, th.DIM));
        TextView wn = k.strong(h.activeWsName.isEmpty() ? "我的账套" : h.activeWsName, Kit.T_H3, th.TXT);
        wn.setPadding(0, k.dp(4), 0, 0);
        wl.addView(wn);
        wr.addView(wl, new LinearLayout.LayoutParams(0, -2, 1f));
        wr.addView(k.tag(h.needSetup ? "未开账" : "经营中", h.needSetup ? th.WARN : th.OK));
        wsCard.addView(wr, k.full(12));
        LinearLayout wops = k.row();
        wops.addView(k.ghostBtn("切换 / 新建账套", () -> {
            h.showWorkspaceSheet();
        }), new LinearLayout.LayoutParams(0, -2, 1f));
        wsCard.addView(wops);
        col.addView(wsCard, k.full(14));

        // ==================== 数据概览 ====================
        LinearLayout stats = k.col();
        stats.addView(k.sectionHeader("经营概览", null, null));
        LinearLayout statsCard = k.card();
        final LinearLayout statsGrid = k.col();
        statsCard.addView(statsGrid);
        statsGrid.addView(k.txt("加载中…", Kit.T_CAP, th.DIM));
        stats.addView(statsCard);
        col.addView(stats, k.full(14));

        h.bg(() -> {
            JSONObject ov = null;
            try { ov = Api.get(h, "/api/reports/overview"); } catch (Exception ignore) { }
            final JSONObject o = ov;
            h.ui(() -> {
                statsGrid.removeAllViews();
                if (o == null) { statsGrid.addView(k.txt("概览加载失败，下拉重试", Kit.T_CAP, th.DIM)); return; }
                addTriple(k, th, statsGrid,
                    new String[]{"商品", "客户", "仓库"},
                    new String[]{String.valueOf(o.optInt("products")), String.valueOf(o.optInt("customers")),
                        String.valueOf(o.optInt("warehouses"))});
                addTriple(k, th, statsGrid,
                    new String[]{"供应商", "低库存", "库存成本"},
                    new String[]{String.valueOf(o.optInt("suppliers")), String.valueOf(o.optInt("low_stock")),
                        k.shortMoney(o.optDouble("inventory_value", 0))});
                addTriple(k, th, statsGrid,
                    new String[]{"今日销售", "本月销售", "应收余额"},
                    new String[]{k.shortMoney(o.optDouble("today_sales", 0)),
                        k.shortMoney(o.optDouble("month_sales", 0)),
                        k.shortMoney(o.optDouble("receivable", 0))});
            });
        });

        // ==================== 业务中心（v3.27：六大业务屏入口，受模块开关控制） ====================
        List<LinearLayout> bizRows = new ArrayList<>();
        if (h.moduleOn("inventory")) bizRows.add(k.listRow(Ico.WAREHOUSE, th.ACC, "库存管理",
            "实时库存 · 调拨 · 盘点 · 批次效期", null, () -> h.push("inventory", null)));
        if (h.moduleOn("purchase")) bizRows.add(k.listRow(Ico.TRUCK, th.BLUE, "采购进货",
            "采购单 · 确认入库 · 应付未付", null, () -> h.push("purchase", null)));
        if (h.moduleOn("crm")) bizRows.add(k.listRow(Ico.USERS, th.GREEN, "客户关系",
            "客户 360 · 跟进 · 线索池 · 商机", null, () -> h.push("crm", null)));
        if (h.moduleOn("machines")) bizRows.add(k.listRow(Ico.TAG, th.WARN, "整机档案",
            "机号状态 · 去向追踪 · 服务历史", null, () -> h.push("machines", null)));
        if (h.moduleOn("reports")) bizRows.add(k.listRow(Ico.CHART, th.ACC_HI, "报表分析",
            "趋势 · 排行 · 毛利 · 网点 · 库存健康", null, () -> h.push("reports", null)));
        if (h.moduleOn("finance")) bizRows.add(k.listRow(Ico.WALLET, th.OK, "财务管理",
            "资金流水 · 损益 · 费用 · 账龄", null, () -> h.push("finance", null)));
        if (h.moduleOn("finance")) bizRows.add(k.listRow(Ico.RECEIPT, th.BLUE, "在线收款",
            "富掌柜扫码支付 · 主扫 / 被扫 · 支付自动核销", null, () -> h.push("fpq", null)));
        if (!bizRows.isEmpty()) {
            col.addView(k.sectionHeader("业务中心", "与网页端同源", null));
            LinearLayout bizCard = k.card();
            bizCard.setPadding(k.dp(8), k.dp(6), k.dp(8), k.dp(6));
            for (int i = 0; i < bizRows.size(); i++) {
                if (i > 0) bizCard.addView(k.divider());
                bizCard.addView(bizRows.get(i));
            }
            col.addView(bizCard, k.full(14));
        }

        // ==================== 设置 ====================
        col.addView(k.sectionHeader("设置", null, null));
        LinearLayout setCard = k.card();
        setCard.setPadding(k.dp(8), k.dp(6), k.dp(8), k.dp(6));
        setCard.addView(k.listRow(Ico.PALETTE, th.ACC, "外观主题", th.subtitle(), null, h::showThemeSheet));
        setCard.addView(k.divider());
        setCard.addView(k.listRow(Ico.SLIDERS, th.BLUE, "功能模块",
            h.featuresAll ? "已启用全部模块" : ("已按行业启用 " + h.features.size() + " 个模块"), null,
            () -> moduleSheet(h)));
        setCard.addView(k.divider());
        setCard.addView(k.listRow(Ico.BELL, th.WARN, "今日待办", "库存 · 单据 · 批次 · 客户跟进", null,
            h::showAlertSheet));
        setCard.addView(k.divider());
        setCard.addView(k.listRow(Ico.SCAN, th.GREEN, "扫码查货", "条码 / SKU 精确匹配", null,
            () -> ScreenProducts.scanSheet(h)));
        setCard.addView(k.divider());
        setCard.addView(k.listRow(Ico.REFRESH, th.ACC_HI, "刷新全部数据", "重新拉取账号与账套信息", null,
            () -> { h.toast("正在刷新…"); h.loadMe(); }));
        col.addView(setCard, k.full(14));

        // ==================== 关于 ====================
        col.addView(k.sectionHeader("关于", null, null));
        LinearLayout about = k.card();
        LinearLayout ar = k.row();
        View mark = h.mark(40);
        ar.addView(mark, new LinearLayout.LayoutParams(k.dp(40), k.dp(40)));
        LinearLayout al = k.col();
        LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(0, -2, 1f);
        alp.leftMargin = k.dp(12);
        al.addView(k.strong("小莓ERP系统", Kit.T_H3, th.TXT));
        al.addView(k.txt("版本 v" + BuildConfig.VERSION_NAME + "（" + BuildConfig.VERSION_CODE + "）", Kit.T_MICRO, th.DIM),
            k.fullTop(4));
        ar.addView(al, alp);
        about.addView(ar, k.full(12));
        about.addView(k.txt("数据自托管于 Cloudflare 云端，手机与网页实时一致；"
            + "账套之间数据完全隔离，可随时导出备份。", Kit.T_CAP, th.SUB), k.full(12));
        TextView logout = k.ghostBtn("退出登录", h::logout);
        logout.setTextColor(th.DANGER);
        about.addView(logout, k.full(0));
        col.addView(about, k.full(14));

        TextView foot = k.txt("小莓ERP系统 · 进销存 / 售后 / 会计一体　© MBBM", Kit.T_MICRO, th.DIM);
        foot.setGravity(Gravity.CENTER);
        foot.setPadding(0, k.dp(8), 0, 0);
        col.addView(foot);

        h.setRefresh(() -> h.render());
        return k.scroll(col);
    }

    private static String roleLine(MainActivity h) {
        List<String> bits = new ArrayList<>();
        if (!h.industry.isEmpty()) bits.add(h.industry);
        if (!h.activeRole.isEmpty()) bits.add(MainActivity.roleLabel(h.activeRole));
        bits.add("Cloudflare 自托管");
        StringBuilder sb = new StringBuilder();
        for (String b : bits) {
            if (b == null || b.isEmpty()) continue;
            if (sb.length() > 0) sb.append(" · ");
            sb.append(b);
        }
        return sb.toString();
    }

    private static void addTriple(Kit k, XTheme th, LinearLayout parent, String[] labels, String[] values) {
        LinearLayout r = k.row();
        LinearLayout.LayoutParams rp = new LinearLayout.LayoutParams(-1, -2);
        rp.topMargin = k.dp(10);
        parent.addView(r, rp);
        for (int i = 0; i < labels.length; i++) {
            LinearLayout c = k.col();
            c.setGravity(Gravity.CENTER);
            c.addView(k.txt(labels[i], Kit.T_MICRO, th.DIM));
            TextView v = k.num(values[i], Kit.T_H3, th.TXT, true);
            v.setPadding(0, k.dp(5), 0, 0);
            c.addView(v);
            LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(0, -2, 1f);
            r.addView(c, cp);
        }
    }

    // ============================================================
    //  功能模块开关
    // ============================================================

    private static void moduleSheet(final MainActivity h) {
        final Kit k = h.k;
        LinearLayout c = k.col();
        c.addView(k.txt("加载中…", Kit.T_SM, h.th.DIM));
        h.showSheet("功能模块", h.industry.isEmpty() ? "按账套启用能力" : ("行业：" + h.industry), c);

        h.bg(() -> {
            JSONObject o = null;
            String err = null;
            try { o = Api.get(h, "/api/settings/modules"); } catch (Exception e) { err = e.getMessage(); }
            final JSONObject data = o;
            final String ee = err;
            h.ui(() -> {
                LinearLayout c2 = k.col();
                if (ee != null || data == null) {
                    c2.addView(k.txt(ee == null ? "加载失败" : ee, Kit.T_SM, h.th.DANGER));
                    c2.addView(k.ghostBtn("重试", () -> moduleSheet(h)), k.fullTop(12));
                    if (h.overlay().getVisibility() == View.VISIBLE) h.showSheet("功能模块", null, c2);
                    return;
                }
                JSONArray mods = data.optJSONArray("modules");
                JSONArray enabled = data.optJSONArray("enabled");
                boolean all = data.optBoolean("all", true);
                final List<String> on = new ArrayList<>();
                final List<String> allIds = new ArrayList<>();
                for (int i = 0; mods != null && i < mods.length(); i++) {
                    JSONObject m = mods.optJSONObject(i);
                    if (m != null) allIds.add(m.optString("id"));
                }
                if (all) on.addAll(allIds);
                else for (int i = 0; enabled != null && i < enabled.length(); i++) on.add(enabled.optString(i));

                boolean canEdit = "owner".equals(h.activeRole) || "admin".equals(h.activeRole);
                c2.addView(k.txt(canEdit
                        ? "关闭的模块会在底部导航与快捷入口中隐藏，网页端同步生效。"
                        : "仅账套所有者 / 管理员可以修改模块开关。",
                    Kit.T_MICRO, h.th.DIM), k.full(12));

                // 按分组渲染
                Map<String, List<JSONObject>> byGroup = new LinkedHashMap<>();
                for (int i = 0; mods != null && i < mods.length(); i++) {
                    JSONObject m = mods.optJSONObject(i);
                    if (m == null) continue;
                    String g = m.optString("group", "other");
                    List<JSONObject> l = byGroup.get(g);
                    if (l == null) { l = new ArrayList<>(); byGroup.put(g, l); }
                    l.add(m);
                }
                final LinearLayout chipsHolder = k.col();
                for (Map.Entry<String, List<JSONObject>> e : byGroup.entrySet()) {
                    String gLabel = e.getKey();
                    for (String[] g : GROUPS) if (g[0].equals(e.getKey())) gLabel = g[1];
                    chipsHolder.addView(k.strong(gLabel, Kit.T_CAP, h.th.SUB), k.fullTop(12));
                    LinearLayout wrapRow = k.col();
                    // 每行 3 个
                    List<JSONObject> list = e.getValue();
                    for (int i = 0; i < list.size(); i += 3) {
                        LinearLayout line = k.row();
                        for (int j = i; j < Math.min(i + 3, list.size()); j++) {
                            final JSONObject m = list.get(j);
                            final String id = m.optString("id");
                            final TextView chip = k.chip(m.optString("label", id), on.contains(id), null);
                            chip.setGravity(Gravity.CENTER);
                            if (canEdit) {
                                k.tap(chip, Kit.R_PILL, () -> {
                                    if (on.contains(id)) on.remove(id); else on.add(id);
                                    boolean selected = on.contains(id);
                                    chip.setTextColor(selected ? k.onAccent() : h.th.SUB);
                                    chip.setBackground(selected ? k.solid(h.th.ACC, Kit.R_PILL)
                                        : k.roundStroke(Kit.R_PILL, h.th.PANEL2, h.th.hairline(), 1f));
                                });
                            }
                            LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(0, -2, 1f);
                            cp.bottomMargin = k.dp(7);
                            if (j > i) cp.leftMargin = k.dp(7);
                            line.addView(chip, cp);
                        }
                        wrapRow.addView(line);
                    }
                    chipsHolder.addView(wrapRow);
                }
                c2.addView(chipsHolder, k.full(0));

                if (canEdit) {
                    c2.addView(k.primaryBtn("保存模块配置", () -> {
                        JSONArray arr = new JSONArray();
                        for (String s : on) arr.put(s);
                        JSONObject body = new JSONObject();
                        try { body.put("features", arr); } catch (Exception ignore) { }
                        h.hideSheet();
                        h.bg(() -> {
                            try {
                                Api.put(h, "/api/settings/features", body);
                                h.ui(() -> {
                                    h.toast("模块配置已保存");
                                    // 重新拉取，让导航即刻反映
                                    h.loadMe();
                                });
                            } catch (Exception e) { h.ui(() -> h.toastErr(e)); }
                        });
                    }), k.fullTop(16));
                    c2.addView(k.textBtn("恢复为本行业推荐配置", h.th.DIM, () -> {
                        h.hideSheet();
                        h.bg(() -> {
                            try {
                                Api.postNoBody(h, "/api/settings/features/reset");
                                h.ui(() -> { h.toast("已按行业重置"); h.loadMe(); });
                            } catch (Exception e) { h.ui(() -> h.toastErr(e)); }
                        });
                    }), k.fullTop(10));
                }
                if (h.overlay().getVisibility() == View.VISIBLE) {
                    h.showSheet("功能模块", "已启用 " + on.size() + " / " + allIds.size() + " 个", c2);
                }
            });
        });
    }

    private ScreenMine() { }
}
