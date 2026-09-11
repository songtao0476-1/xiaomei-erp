package com.xiaomei.erp;

import android.content.Intent;
import android.net.Uri;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 在线收款屏（v3.29 · 富掌柜扫码支付 · 手机端预留入口）
 *
 * 数据源为 Worker 端独立模块 /api/fpq（配置状态 / 收款统计），与网页端「经营决策 → 在线收款」同源：
 *   通道开关与凭据状态 → 收款概览（成功/待支付/已关闭笔数 + 累计收款与退款）→ 收款能力 → 接入指引。
 *
 * 安全约定：支付凭据（机构号 / 商户号 / RSA 密钥）只存在于 Worker 环境变量，App 端不持有任何密钥；
 * 未配置或未开启时接口返回明确提示，本屏按提示引导，不做任何静默降级。
 * 主扫（出收款码）与被扫（扫码枪）收款先在网页端收款台完成，手机端原生收银台在后续版本接入。
 */
public class ScreenFpq {

    private final MainActivity h;
    private final Kit k;
    private final XTheme th;

    public static View build(MainActivity h, Object arg) {
        return new ScreenFpq(h).assemble();
    }

    private ScreenFpq(MainActivity h) {
        this.h = h;
        this.k = h.k;
        this.th = h.th;
    }

    private View assemble() {
        LinearLayout page = k.page();
        page.setPadding(k.dp(16), k.dp(10), k.dp(16), k.dp(96));

        final LinearLayout body = k.col();
        page.addView(body);
        body.addView(k.skeletonCard());
        body.addView(k.skeletonCard(), k.fullTop(12));

        load(body);

        h.setRefresh(() -> {
            body.removeAllViews();
            body.addView(k.skeletonCard());
            load(body);
        });
        return k.scroll(page);
    }

    private void load(final LinearLayout body) {
        h.bg(() -> {
            JSONObject cfg = null;
            JSONObject stats = null;
            try { cfg = Api.get(h, "/api/fpq/config"); } catch (Exception ignore) { }
            if (cfg != null && cfg.optBoolean("enabled", false) && cfg.optBoolean("ready", false)) {
                try { stats = Api.get(h, "/api/fpq/stats"); } catch (Exception ignore) { }
            }
            final JSONObject c = cfg, s = stats;
            h.ui(() -> {
                h.doneRefresh();
                body.removeAllViews();
                body.addView(k.txt("扫码支付通道由富友富掌柜提供，支付结果自动核销到既有收款项："
                    + "挂销售单的收款累加「已收金额」，纯扫码则独立落收款流水。", Kit.T_SM, th.SUB));

                if (c == null) {
                    body.addView(k.txt("收款接口暂不可用：请确认当前账套已开启「财务」模块且网络正常。",
                        Kit.T_SM, th.DANGER), k.fullTop(14));
                    return;
                }
                if (!c.optBoolean("enabled", false)) {
                    body.addView(offCard(), k.fullTop(14));
                    body.addView(howtoCard(c), k.fullTop(14));
                    return;
                }
                if (!c.optBoolean("ready", false)) {
                    body.addView(missingCard(c), k.fullTop(14));
                    body.addView(howtoCard(c), k.fullTop(14));
                    return;
                }
                body.addView(statsCard(s), k.fullTop(14));
                body.addView(capCard(), k.fullTop(14));
                body.addView(howtoCard(c), k.fullTop(14));
            });
        });
    }

    // ==================== 状态卡 ====================

    private LinearLayout offCard() {
        LinearLayout card = k.card();
        card.addView(k.strong("在线收款未启用", Kit.T_H3, th.TXT));
        card.addView(k.txt("服务端环境变量 FPQ_ENABLED 尚未置为 1，收款接口整体停用。",
            Kit.T_SM, th.SUB), k.fullTop(6));
        card.addView(k.txt("开启并配置凭据后，本入口即可查看收款概览；网页端「经营决策 → 在线收款」提供完整收银台。",
            Kit.T_MICRO, th.DIM), k.fullTop(8));
        return card;
    }

    private LinearLayout missingCard(JSONObject c) {
        LinearLayout card = k.card();
        card.addView(k.strong("收款凭据未配置完整", Kit.T_H3, th.TXT));
        card.addView(k.txt("缺失项：" + joinArray(c.optJSONArray("missing")), Kit.T_SM, th.DANGER),
            k.fullTop(6));
        card.addView(k.txt("凭据不落库、不下发到客户端，全部通过服务端环境变量注入；未配置时收款接口返回 503 并给出缺失清单。",
            Kit.T_MICRO, th.DIM), k.fullTop(8));
        return card;
    }

    private LinearLayout statsCard(JSONObject s) {
        LinearLayout card = k.card();
        card.addView(k.strong("收款概览", Kit.T_H3, th.TXT));

        long paid = s == null ? 0 : s.optLong("paid_count", 0);
        long pending = s == null ? 0 : s.optLong("pending_count", 0);
        long closed = s == null ? 0 : s.optLong("closed_count", 0);
        long total = s == null ? 0 : s.optLong("total", 0);
        double paidAmt = s == null ? 0 : s.optDouble("paid_amount", 0);
        double refundAmt = s == null ? 0 : s.optDouble("refund_amount", 0);

        LinearLayout r1 = k.row();
        r1.addView(k.kvRow("支付成功", paid + " 笔"), k.weight());
        r1.addView(k.kvRow("待支付", pending + " 笔"), k.weight());
        card.addView(r1, k.fullTop(10));

        LinearLayout r2 = k.row();
        r2.addView(k.kvRow("累计收款", k.money(paidAmt)), k.weight());
        r2.addView(k.kvRow("累计退款", k.money(refundAmt)), k.weight());
        card.addView(r2, k.fullTop(6));

        LinearLayout r3 = k.row();
        r3.addView(k.kvRow("已关闭", closed + " 笔"), k.weight());
        r3.addView(k.kvRow("订单总数", total + " 笔"), k.weight());
        card.addView(r3, k.fullTop(6));

        card.addView(k.txt("统计为当前账套全量数据；按状态与日期筛选请在网页端收款台查看。",
            Kit.T_MICRO, th.DIM), k.fullTop(8));
        return card;
    }

    private LinearLayout capCard() {
        LinearLayout card = k.card();
        card.addView(k.strong("收款能力", Kit.T_H3, th.TXT));
        card.addView(k.listRow(Ico.SCAN, th.ACC, "主扫收款",
            "顾客扫商户收款码 · 支付结果异步通知自动核销", null, null));
        card.addView(k.divider());
        card.addView(k.listRow(Ico.CART, th.BLUE, "被扫收款",
            "收银端扫顾客付款码 · 实时返回支付结果", null, null));
        card.addView(k.divider());
        card.addView(k.listRow(Ico.SEARCH, th.ACC_HI, "订单查询 / 关单",
            "订单状态以主动查询为准，未支付订单可关闭", null, null));
        card.addView(k.divider());
        card.addView(k.listRow(Ico.REFRESH, th.WARN, "退款 / 退款查询",
            "支持全额或多次部分退款，金额受原单约束", null, null));
        return card;
    }

    private LinearLayout howtoCard(JSONObject c) {
        LinearLayout card = k.card();
        card.addView(k.strong("接入与使用", Kit.T_H3, th.TXT));

        String gw = c.optString("gateway", "");
        String mch = c.optString("mchnt_cd", "");
        String notify = c.optString("notify_url", "");
        if (gw.length() > 0) card.addView(k.kvRow("支付网关", gw), k.fullTop(8));
        if (mch.length() > 0) card.addView(k.kvRow("商户号", mch), k.fullTop(6));
        if (notify.length() > 0) card.addView(k.kvRow("异步通知", notify), k.fullTop(6));

        card.addView(k.txt("主扫与被扫收款请先在网页端收款台完成；手机端原生收银台（扫码枪 / 相机识码）在后续版本接入。",
            Kit.T_MICRO, th.DIM), k.fullTop(10));

        TextView btn = k.primaryBtn("打开网页端收款台", this::openWeb);
        card.addView(btn, k.fullTop(10));
        return card;
    }

    // ==================== 工具 ====================

    private void openWeb() {
        try {
            Intent it = new Intent(Intent.ACTION_VIEW, Uri.parse(Api.BASE));
            it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            h.act().startActivity(it);
            h.toast("登录后进入「经营决策 → 在线收款」");
        } catch (Exception e) {
            h.toastErr(e);
        }
    }

    private String joinArray(JSONArray arr) {
        if (arr == null || arr.length() == 0) return "无";
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < arr.length(); i++) {
            if (i > 0) sb.append("、");
            sb.append(arr.optString(i));
        }
        return sb.toString();
    }
}
