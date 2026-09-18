package com.xiaomei.erp;

import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * EDA51 扫码设置 / 自测页（面向霍尼韦尔 ScanPal EDA51 工业手持终端）
 *
 * EDA51 内置扫码头两种输出：
 *   ① 键盘楔入（Wedge，出厂默认）：按扫描键把条码当键盘事件打到「聚焦的输入框」+ 后缀。
 *      开单页「盲扫框」、查货页「条码框」已接住，无需任何配置。
 *   ② Data Intent（广播，免焦点高级模式）：需在本机「Honeywell 设置 → Internal Scanner →
 *      Data Processing → Data Intent」开启并配 Action/ExtraKey，或用本页「一键自动配置」。
 *
 * 本页提供：当前扫描引擎模式 / Data Intent 接收统计 / 硬件键自测 / 一键自动配置 / 手动配置指引。
 */
public class ScreenScanner {

    public static View build(final MainActivity h) {
        final Kit k = h.k;
        final XTheme th = h.th;
        final HoneywellScanner hs = HoneywellScanner.get();

        LinearLayout col = k.col();
        col.setPadding(k.dp(16), k.dp(12), k.dp(16), k.dp(96));

        LinearLayout head = k.row();
        head.addView(k.strong("EDA51 扫码设置", Kit.T_H2, th.TXT));
        col.addView(head, k.full(0));
        col.addView(k.txt("面向霍尼韦尔 ScanPal EDA51 工业手持终端的内置扫码头优化。"
            + "键盘楔入默认可用；Data Intent 为免焦点高级模式。", Kit.T_CAP, th.DIM), k.fullTop(6));

        // ==================== 当前状态 ====================
        col.addView(k.sectionHeader("当前状态", null, null), k.fullTop(14));
        LinearLayout st = k.card();
        st.setPadding(k.dp(12), k.dp(6), k.dp(12), k.dp(6));
        TextView vMode  = k.txt(modeLabel(hs), Kit.T_SM, th.TXT);
        TextView vCount = k.txt(String.valueOf(hs.getDiCount()) + " 次", Kit.T_SM, th.TXT);
        long ago = hs.getLastDiAgoSec();
        TextView vAgo   = k.txt(ago < 0 ? "从未" : (ago + " 秒前"), Kit.T_SM, th.TXT);
        st.addView(kvLine(k, th, "扫描引擎模式", vMode));
        st.addView(k.divider(), k.fullTop(4));
        st.addView(kvLine(k, th, "Data Intent 接收", vCount));
        st.addView(k.divider(), k.fullTop(4));
        st.addView(kvLine(k, th, "末次接收", vAgo));
        st.addView(k.divider(), k.fullTop(4));
        st.addView(kvLine(k, th, "键盘楔入", k.txt("始终可用（EDA51 默认）", Kit.T_SM, th.TXT)));
        st.addView(k.divider(), k.fullTop(4));
        // AIDC 真 SDK 就绪状态：app/libs/ 是否放入了 Honeywell AAR
        TextView vAidc = k.txt(HoneywellScanner.isAidcSdkPresent()
            ? "真引擎已就绪（放入 AAR，自动接管）" : "未放入 AAR（仅 Data Intent / 楔入）", Kit.T_SM,
            HoneywellScanner.isAidcSdkPresent() ? th.GREEN : th.DIM);
        st.addView(kvLine(k, th, "AIDC 真引擎", vAidc));
        col.addView(st, k.full(12));

        // ==================== 硬件键自测 ====================
        col.addView(k.sectionHeader("硬件键自测", null, null), k.fullTop(14));
        LinearLayout test = k.card();
        test.setPadding(k.dp(12), k.dp(10), k.dp(12), k.dp(10));
        final TextView result = k.txt("等待扫码…（按一下 EDA51 扫描键）", Kit.T_SM, th.DIM);
        test.addView(result, k.full(4));
        final int[] testCount = {0};
        final TextView cnt = k.txt("已自测 0 次", Kit.T_MICRO, th.SUB);
        test.addView(cnt, k.fullTop(6));
        col.addView(test, k.full(12));

        // 注册硬件扫码消费者：本页任意硬件扫描键结果都回显到这里（render 时自动重置，由本页重新注册）
        h.setScanConsumer(code -> h.ui(() -> {
            final String c = code == null ? "" : code;
            result.setText("✓ " + (c.length() > 40 ? c.substring(0, 40) + "…" : c));
            result.setTextColor(th.GREEN);
            testCount[0]++;
            cnt.setText("已自测 " + testCount[0] + " 次");
            vCount.setText(String.valueOf(HoneywellScanner.get().getDiCount()) + " 次");
            long a = HoneywellScanner.get().getLastDiAgoSec();
            vAgo.setText(a < 0 ? "从未" : (a + " 秒前"));
        }));

        // ==================== 一键自动配置 ====================
        col.addView(k.sectionHeader("Data Intent 一键配置", null, null), k.fullTop(14));
        LinearLayout cfg = k.card();
        cfg.setPadding(k.dp(12), k.dp(10), k.dp(12), k.dp(10));
        cfg.addView(k.txt("将设备解码结果定向到本 App（免焦点模式：无需先点输入框即可扫码）。"
            + "发送 Honeywell 解码服务的「设置默认 Intent」广播；若固件不支持则为空操作，请改用下方手动配置。",
            Kit.T_CAP, th.DIM), k.full(4));
        cfg.addView(k.primaryBtn("一键自动配置", () -> {
            boolean ok = hs.configureDataIntent(h);
            h.toast(ok ? "已发送配置广播，请按一下扫描键验证；若仍无反应请手动配置"
                       : "配置广播发送失败，请手动配置");
        }), k.fullTop(10));
        col.addView(cfg, k.full(12));

        // ==================== 手动配置指引 ====================
        col.addView(k.sectionHeader("手动配置指引", null, null), k.fullTop(14));
        LinearLayout guide = k.card();
        guide.setPadding(k.dp(12), k.dp(10), k.dp(12), k.dp(10));
        String pkg = h.getPackageName();
        StringBuilder sb = new StringBuilder();
        sb.append("若一键配置后仍未生效，请在 EDA51 上手动开启 Data Intent：\n");
        sb.append("1. 系统设置 → Honeywell 设置 → Internal Scanner\n");
        sb.append("2. 添加本应用（小莓ERP）并进入其配置\n");
        sb.append("3. Data Processing Settings → Data Intent 勾选\n");
        sb.append("4. Action 填：").append(pkg).append(".honeywell.barcode.DATA\n");
        sb.append("   或：com.honeywell.decode.intent.action.BARCODE_DATA\n");
        sb.append("5. ExtraKey 填：com.honeywell.decode.intent.extra.BARCODE_STRING\n\n");
        sb.append("当前 App 包名：").append(pkg);
        guide.addView(k.txt(sb.toString(), Kit.T_CAP, th.SUB), k.full(0));
        col.addView(guide, k.full(12));

        col.addView(k.txt("说明：EDA51 出厂默认即「键盘楔入」，开单 / 查货页已可直接用扫描键；"
            + "Data Intent 仅用于「任意页面免焦点扫码」等高级场景。", Kit.T_MICRO, th.DIM), k.fullTop(12));

        h.setRefresh(null);
        return k.scroll(col);
    }

    private static String modeLabel(HoneywellScanner hs) {
        String m = hs.mode();
        if ("aidc".equals(m)) return "AIDC SDK（真扫码引擎已接入）";
        if (hs.getDiCount() > 0) return "Data Intent 已生效（已收 " + hs.getDiCount() + " 次）";
        if ("data-intent".equals(m) || "aidc+data-intent".equals(m))
            return "Data Intent 监听中（待设备发送）";
        return "未识别（键盘楔入仍可用）";
    }

    private static LinearLayout kvLine(Kit k, XTheme th, String label, TextView value) {
        LinearLayout r = k.row();
        r.setPadding(0, k.dp(4), 0, k.dp(4));
        TextView l = k.txt(label, Kit.T_SM, th.DIM);
        l.setLayoutParams(new LinearLayout.LayoutParams(k.dp(96), -2));
        value.setLayoutParams(new LinearLayout.LayoutParams(0, -2, 1f));
        r.addView(l);
        r.addView(value);
        return r;
    }
}
