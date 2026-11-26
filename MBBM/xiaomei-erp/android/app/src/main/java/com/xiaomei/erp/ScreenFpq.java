package com.xiaomei.erp;

import android.content.ClipboardManager;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.graphics.Typeface;
import android.net.Uri;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.concurrent.atomic.AtomicBoolean;

/**
 * 在线收款屏（v3.29 · 富掌柜扫码支付 · 手机端入口）
 *
 * 与网页端「经营决策 → 在线收款」同源：
 *   通道开关与凭据状态 → 收款概览（成功/待支付/已关闭笔数 + 累计收款与退款）→ 收款能力 → 接入指引。
 *
 * 本次（v1.8.2）补齐与网页端一致的「发起收款（远程收款链接）」能力，做到手机端与原生收银台闭环：
 *   ① 录入金额/备注/通道 → POST /api/fpq/native 生成主扫收款单（source=android）；
 *   ② 拿到收款单 id 后拼出公开收款链接 https://erp.mbbm.asia/pay.html?o=<id>，
 *      提供「复制收款链接 / 系统分享 / 浏览器打开」三种方式发给客户（与网页端「复制收款链接」同源）；
 *   ③ 客户端每 4 秒轮询 GET /api/fpq/share/:id（公开接口，与网页 pay.html 同一数据源），
 *      付款成功后整卡切换为「收款成功」并提示已自动核销——对齐网页端 fpqPaidModal。
 *
 * 安全约定：支付凭据（机构号 / 商户号 / RSA 密钥）只存在于 Worker 环境变量，App 端不持有任何密钥；
 * 未配置或未开启时接口返回明确提示，本屏按提示引导，不做任何静默降级。
 */
public class ScreenFpq {

    private final MainActivity h;
    private final Kit k;
    private final XTheme th;

    /** 当前页面内容容器（实例级，便于收款态与创建态互相替换） */
    private LinearLayout body;

    /** 发起收款所选通道（默认微信，与网页端默认一致） */
    private String orderType = "WECHAT";

    /** 轮询停止开关（关闭收款态 / 退出本屏时置 true） */
    private final AtomicBoolean pollStop = new AtomicBoolean(false);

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

        body = k.col();
        page.addView(body);
        body.addView(k.skeletonCard());
        body.addView(k.skeletonCard(), k.fullTop(12));

        load();

        h.setRefresh(() -> {
            body.removeAllViews();
            body.addView(k.skeletonCard());
            load();
        });
        return k.scroll(page);
    }

    private void load() {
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
                // —— 与网页端对齐：手机端也可发起远程收款 ——
                body.addView(createCard(), k.fullTop(14));
                body.addView(howtoCard(c), k.fullTop(14));
            });
        });
    }

    // ==================== 发起收款（远程收款链接） ====================

    private LinearLayout createCard() {
        LinearLayout card = k.card();
        card.setTag("create");
        card.addView(k.strong("发起收款", Kit.T_H3, th.TXT));
        card.addView(k.txt("生成收款链接，发给客户扫码支付；客户付款后自动核销。", Kit.T_SM, th.SUB), k.fullTop(6));

        EditText amountEt = k.field("收款金额");
        amountEt.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        card.addView(amountEt, k.fullTop(12));

        EditText noteEt = k.field("备注（选填）");
        card.addView(noteEt, k.fullTop(10));

        card.addView(k.txt("收款通道", Kit.T_MICRO, th.DIM), k.fullTop(12));
        card.addView(channelRow(), k.fullTop(6));

        TextView btn = k.primaryBtn("生成收款链接", () -> genOrder(amountEt, noteEt));
        card.addView(btn, k.fullTop(14));
        return card;
    }

    private LinearLayout channelRow() {
        final String[][] opts = {
            {"微信", "WECHAT"}, {"支付宝", "ALIPAY"}, {"银联", "UNIONPAY"}, {"翼支付", "BESTPAY"}
        };
        LinearLayout row = k.row();
        refreshChannelRow(row, opts);
        return row;
    }

    private void refreshChannelRow(LinearLayout row, String[][] opts) {
        row.removeAllViews();
        for (String[] op : opts) {
            boolean sel = op[1].equals(orderType);
            TextView chip = k.chip(op[0], sel, () -> { orderType = op[1]; refreshChannelRow(row, opts); });
            row.addView(chip, k.weightGap(8));
        }
    }

    private void genOrder(EditText amountEt, EditText noteEt) {
        String a = amountEt.getText().toString().trim();
        double amt;
        try { amt = Double.parseDouble(a); } catch (Exception e) { amt = 0; }
        if (!(amt > 0)) { h.toast("请输入大于 0 的收款金额"); return; }
        k.hideKb(amountEt);
        final double amount = amt;
        final String note = noteEt.getText().toString().trim();
        h.toast("正在生成收款链接…");
        h.bg(() -> {
            try {
                JSONObject b = new JSONObject();
                b.put("amount", amount);
                b.put("order_type", orderType);
                b.put("note", note);
                b.put("goods_des", "小莓ERP收款");
                b.put("source", "android");
                JSONObject r = Api.post(h, "/api/fpq/native", b);
                if (r != null && r.optBoolean("ok", false)) {
                    final long id = r.optLong("id", 0);
                    h.ui(() -> showShare(id, amount));
                } else {
                    final String err = r == null ? "生成失败，请重试" : r.optString("error", "生成失败");
                    h.ui(() -> h.toast(err));
                }
            } catch (Api.ApiException e) {
                h.ui(() -> h.toast(e.getMessage()));
            } catch (Exception e) {
                h.ui(() -> h.toastErr(e));
            }
        });
    }

    private void showShare(long id, double amount) {
        String link = Api.BASE + "/pay.html?o=" + id;
        // 定位并移除「发起收款」卡片，在同位置插入「收款链接已生成」卡片
        int idx = body.getChildCount();
        for (int i = 0; i < body.getChildCount(); i++) {
            if ("create".equals(body.getChildAt(i).getTag())) { idx = i; break; }
        }
        if (idx < body.getChildCount()) body.removeViewAt(idx);
        LinearLayout sv = shareCard(id, amount, link);
        body.addView(sv, idx);
        startPoll(sv, id, amount);
    }

    /** 按 tag 移除某张卡片（用于关闭收款态） */
    private void removeCardByTag(String tag) {
        for (int i = body.getChildCount() - 1; i >= 0; i--) {
            Object t = body.getChildAt(i).getTag();
            if (tag.equals(t)) { body.removeViewAt(i); break; }
        }
    }

    private LinearLayout shareCard(long id, double amount, String link) {
        LinearLayout card = k.card();
        card.setTag("share");
        card.addView(k.strong("收款链接已生成", Kit.T_H3, th.TXT));

        TextView amtV = k.num("¥" + k.yuan(amount), 28f, th.TXT, true);
        amtV.setPadding(0, k.dp(6), 0, 0);
        card.addView(amtV);
        card.addView(k.txt("通过 " + chLabel(orderType) + " 收款 · 客户扫码或长按识别二维码付款", Kit.T_MICRO, th.DIM), k.fullTop(4));

        TextView linkV = k.txt(link, Kit.T_SM, th.SUB);
        linkV.setTextIsSelectable(true);
        card.addView(linkV, k.fullTop(10));

        TextView copyBtn = k.primaryBtn("复制收款链接", () -> copyLink(link));
        card.addView(copyBtn, k.fullTop(12));

        LinearLayout row2 = k.row();
        row2.addView(k.ghostBtn("系统分享", () -> shareLink(link)), k.weight());
        row2.addView(k.ghostBtn("浏览器打开", () -> openLink(link)), k.weightGap(0));
        card.addView(row2, k.fullTop(10));

        TextView status = k.txt("等待支付…", Kit.T_BODY, th.SUB);
        status.setTag("status");
        card.addView(status, k.fullTop(14));

        TextView closeBtn = k.textBtn("关闭", th.DIM, () -> {
            pollStop.set(true);
            removeCardByTag("share");
            body.addView(createCard(), body.getChildCount());
        });
        LinearLayout closeWrap = k.row();
        closeWrap.setGravity(Gravity.END);
        closeWrap.addView(closeBtn);
        card.addView(closeWrap, k.fullTop(6));
        return card;
    }

    private void startPoll(final LinearLayout sv, final long id, final double amount) {
        pollStop.set(false);
        h.bg(() -> {
            long start = System.currentTimeMillis();
            while (!pollStop.get() && System.currentTimeMillis() - start < 15L * 60 * 1000) {
                try { Thread.sleep(4000); } catch (InterruptedException e) { break; }
                if (pollStop.get()) break;
                try {
                    JSONObject d = Api.get(h, "/api/fpq/share/" + id);
                    if (d == null || !d.optBoolean("ok", false)) continue;
                    JSONObject o = d.optJSONObject("order");
                    if (o == null) continue;
                    String st = o.optString("status", "");
                    double amt = o.optDouble("amount", amount);
                    long exp = o.optLong("expire_at", 0);
                    if ("paid".equals(st)) {
                        h.ui(() -> { swapCard(sv, paidCard(amt)); h.toast("收款成功 ¥" + k.yuan(amt)); });
                        break;
                    } else if ("closed".equals(st) || "failed".equals(st)) {
                        h.ui(() -> swapCard(sv, closedCard(amt, "该收款单已关闭，请联系商家重新发起。")));
                        break;
                    } else if (exp > 0 && System.currentTimeMillis() > exp) {
                        h.ui(() -> swapCard(sv, closedCard(amt, "收款码已失效，请联系商家重新发起。")));
                        break;
                    }
                } catch (Exception ignore) { /* 网络抖动：继续轮询 */ }
            }
            pollStop.set(true);
        });
    }

    private void swapCard(View oldCard, View newCard) {
        int idx = body.indexOfChild(oldCard);
        if (idx < 0) { body.addView(newCard); return; }
        body.removeViewAt(idx);
        body.addView(newCard, idx);
    }

    private LinearLayout paidCard(double amount) {
        LinearLayout card = k.card();
        card.setGravity(Gravity.CENTER_HORIZONTAL);
        IconView ok = new IconView(h.act(), Ico.CHECK_C, th.OK, k.dp(48), 1.1f);
        LinearLayout okWrap = k.row();
        okWrap.setGravity(Gravity.CENTER);
        okWrap.addView(ok);
        card.addView(okWrap, k.fullTop(6));
        card.addView(k.strong("收款成功", Kit.T_H2, th.TXT));
        TextView amtV = k.num("¥" + k.yuan(amount), 30f, th.TXT, true);
        amtV.setPadding(0, k.dp(6), 0, 0);
        card.addView(amtV);
        card.addView(k.txt("本笔收款已到账并自动核销，您可关闭此页面。", Kit.T_SM, th.SUB), k.fullTop(8));
        return card;
    }

    private LinearLayout closedCard(double amount, String msg) {
        LinearLayout card = k.card();
        card.setGravity(Gravity.CENTER_HORIZONTAL);
        card.addView(k.strong("收款未成功", Kit.T_H2, th.DANGER));
        TextView amtV = k.num("¥" + k.yuan(amount), 24f, th.SUB, true);
        amtV.setPadding(0, k.dp(6), 0, 0);
        card.addView(amtV);
        card.addView(k.txt(msg, Kit.T_SM, th.SUB), k.fullTop(8));
        return card;
    }

    // ==================== 链接操作 ====================

    private void copyLink(String link) {
        try {
            ClipboardManager cm = (ClipboardManager) h.act().getSystemService(Context.CLIPBOARD_SERVICE);
            cm.setPrimaryClip(ClipData.newPlainText("小莓ERP收款链接", link));
            h.toast("收款链接已复制");
        } catch (Exception e) { h.toastErr(e); }
    }

    private void shareLink(String link) {
        try {
            Intent it = new Intent(Intent.ACTION_SEND);
            it.setType("text/plain");
            it.putExtra(Intent.EXTRA_TITLE, "小莓ERP收款");
            it.putExtra(Intent.EXTRA_TEXT, link);
            h.act().startActivity(Intent.createChooser(it, "分享收款链接"));
        } catch (Exception e) { h.toastErr(e); }
    }

    private void openLink(String link) {
        try {
            Intent it = new Intent(Intent.ACTION_VIEW, Uri.parse(link));
            it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            h.act().startActivity(it);
        } catch (Exception e) { h.toastErr(e); }
    }

    private static String chLabel(String t) {
        t = t == null ? "" : t.toUpperCase(java.util.Locale.ROOT);
        if (t.equals("WECHAT") || t.equals("WXAPP") || t.equals("WXH5") || t.equals("WXXS")) return "微信";
        if (t.equals("ALIPAY")) return "支付宝";
        if (t.equals("UNIONPAY")) return "银联";
        if (t.equals("BESTPAY")) return "翼支付";
        return "在线收款";
    }

    // ==================== 状态卡 ====================

    private LinearLayout offCard() {
        LinearLayout card = k.card();
        card.addView(k.strong("在线收款未启用", Kit.T_H3, th.TXT));
        card.addView(k.txt("服务端环境变量 FPQ_ENABLED 尚未置为 1，收款接口整体停用。",
            Kit.T_SM, th.SUB), k.fullTop(6));
        card.addView(k.txt("开启并配置凭据后，本入口即可查看收款概览与发起收款；网页端「经营决策 → 在线收款」提供完整收银台。",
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

        card.addView(k.txt("主扫与被扫收款请先在网页端收款台完成；手机端现已支持「发起收款」生成远程收款链接，发给客户扫码即可。",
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
