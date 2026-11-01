package com.xiaomei.erp;

import android.graphics.Color;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONObject;

/**
 * 登录 / 凭注册码开通
 *
 * 设计：品牌渐变头图 + 上浮卡片（负边距叠加），字段带显式标签而非仅靠 placeholder，
 * 移动端表单可读性优于同类产品一档。
 */
public class ScreenAuth {

    public static View login(final MainActivity h) { return build(h, false); }

    public static View reg(final MainActivity h) { return build(h, true); }

    private static View build(final MainActivity h, final boolean isReg) {
        final Kit k = h.k;
        final XTheme th = h.th;

        ScrollView sc = new ScrollView(h);
        sc.setFillViewport(true);
        sc.setBackgroundColor(th.BG);

        LinearLayout col = k.col();
        col.setMinimumHeight(k.dp(560));

        // ==================== 品牌头图 ====================
        LinearLayout hero = k.col();
        hero.setGravity(Gravity.CENTER);
        hero.setBackground(k.gradientBottom());
        hero.setPadding(k.dp(24), k.dp(40), k.dp(24), k.dp(46));

        View mark = h.mark(62);
        hero.addView(mark, new LinearLayout.LayoutParams(k.dp(62), k.dp(62)));

        TextView nm = k.strong("小莓ERP系统", 25f, Color.WHITE);
        nm.setGravity(Gravity.CENTER);
        nm.setPadding(0, k.dp(16), 0, 0);
        hero.addView(nm);

        TextView tag = k.txt("网页 / 手机 / 平板 多端同步 · 数据云端一体", Kit.T_SM, 0xCCFFFFFF);
        tag.setGravity(Gravity.CENTER);
        tag.setPadding(0, k.dp(8), 0, 0);
        hero.addView(tag);

        LinearLayout chips = k.row();
        chips.setGravity(Gravity.CENTER);
        chips.setPadding(0, k.dp(18), 0, 0);
        String[] feats = {"实时多端同步", "批次可追溯", "AI 补货建议"};
        for (String f : feats) {
            TextView c = k.txt(f, 10.5f, Color.WHITE);
            c.setPadding(k.dp(9), k.dp(4), k.dp(9), k.dp(4));
            c.setBackground(k.roundStroke(Kit.R_PILL, 0x26FFFFFF, 0x3DFFFFFF, 1f));
            LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(-2, -2);
            if (chips.getChildCount() > 0) p.leftMargin = k.dp(6);
            chips.addView(c, p);
        }
        hero.addView(chips);
        col.addView(hero);

        // ==================== 表单卡片（上浮叠加） ====================
        LinearLayout card = k.card();
        card.setBackground(k.cardBg());
        card.setPadding(k.dp(20), k.dp(20), k.dp(20), k.dp(18));
        LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(-1, -2);
        cp.leftMargin = k.dp(18);
        cp.rightMargin = k.dp(18);
        cp.topMargin = k.dp(-30);
        col.addView(card, cp);

        TextView hd = k.h1(isReg ? "凭注册码开通" : "登录账号");
        card.addView(hd);
        TextView hs = k.txt(isReg ? "注册码发邮件到 info@mbbm.asia 申请（与 MBBM-OS 序列号同渠道），一次有效，开通即建好独立账套"
                                  : "使用已开通的账号登录" + (h.activeWsName.isEmpty() ? "" : " · " + h.activeWsName),
            Kit.T_CAP, th.DIM);
        hs.setPadding(0, k.dp(6), 0, k.dp(14));
        card.addView(hs);

        if (!isReg) {
            final EditText user = field(k, "用户名 / 邮箱", "如 mbbm 或 you@mail.com", InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
            final EditText pw = field(k, "登录密码", "请输入密码", InputType.TYPE_TEXT_VARIATION_PASSWORD);
            labeled(k, th, card, "账号", user, 10);
            labeled(k, th, card, "密码", pw, 8);

            final TextView go = k.primaryBtn("登 录", null);
            card.addView(go, k.fullTop(16));
            go.setOnClickListener(v -> {
                String u = user.getText().toString().trim();
                String p = pw.getText().toString();
                if (u.isEmpty() || p.isEmpty()) { h.toast("请输入用户名与密码"); return; }
                k.hideKb(v);
                go.setEnabled(false);
                go.setAlpha(Kit.BTN_DISABLED_ALPHA);
                h.bg(() -> {
                    try {
                        JSONObject o = Api.post(h, "/api/auth/login",
                            new JSONObject().put("username", u).put("password", p));
                        h.ui(() -> h.onAuthOk(o, u));
                    } catch (Exception e) {
                        h.ui(() -> { go.setEnabled(true); go.setAlpha(1f); h.toastErr(e); });
                    }
                });
            });

            LinearLayout foot = k.row();
            foot.setGravity(Gravity.CENTER);
            foot.setPadding(0, k.dp(16), 0, 0);
            foot.addView(k.txt("还没有账号？", Kit.T_SM, th.DIM));
            TextView toReg = k.strong("凭注册码开通", Kit.T_SM, th.ACC_HI);
            toReg.setPadding(k.dp(2), k.dp(6), k.dp(2), k.dp(6));
            k.tap(toReg, 8f, () -> h.nav("reg"));
            foot.addView(toReg);
            foot.addView(k.txt(" →", Kit.T_SM, th.ACC_HI));
            card.addView(foot);

            TextView demo = k.txt("演示账号：mbbm / 1234", Kit.T_MICRO, th.DIM);
            demo.setGravity(Gravity.CENTER);
            demo.setPadding(0, k.dp(12), 0, 0);
            card.addView(demo);
        } else {
            final EditText nmE = field(k, "姓名 / 负责人", "如 丛松涛", InputType.TYPE_CLASS_TEXT);
            final EditText bizE = field(k, "企业 / 公司名称", "如 中联重科服务中心（可后改）", InputType.TYPE_CLASS_TEXT);
            final EditText emE = field(k, "登录邮箱", "you@mail.com", InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
            final EditText pwE = field(k, "设置登录密码", "至少 6 位", InputType.TYPE_TEXT_VARIATION_PASSWORD);
            final EditText cdE = field(k, "注册码", "发邮件到 info@mbbm.asia 申请", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS);
            labeled(k, th, card, "姓名", nmE, 10);
            labeled(k, th, card, "企业", bizE, 8);
            labeled(k, th, card, "邮箱", emE, 8);
            labeled(k, th, card, "密码", pwE, 8);
            labeled(k, th, card, "注册码", cdE, 8);

            final TextView go = k.primaryBtn("开通账号", null);
            card.addView(go, k.fullTop(16));
            go.setOnClickListener(v -> {
                String n = nmE.getText().toString().trim();
                String b = bizE.getText().toString().trim();
                String e = emE.getText().toString().trim();
                String p = pwE.getText().toString();
                String c = cdE.getText().toString().trim().toUpperCase(java.util.Locale.ROOT);
                if (n.isEmpty() || e.isEmpty() || p.isEmpty() || c.isEmpty()) {
                    h.toast("请填写姓名、邮箱、密码与注册码"); return;
                }
                if (p.length() < 6) { h.toast("密码至少 6 位"); return; }
                k.hideKb(v);
                go.setEnabled(false);
                go.setAlpha(Kit.BTN_DISABLED_ALPHA);
                h.bg(() -> {
                    try {
                        JSONObject req = new JSONObject();
                        req.put("email", e).put("password", p).put("name", n);
                        req.put("biz_name", b).put("code", c);
                        JSONObject o = Api.post(h, "/api/auth/register", req);
                        h.ui(() -> h.onAuthOk(o, e));
                    } catch (Exception ex) {
                        h.ui(() -> { go.setEnabled(true); go.setAlpha(1f); h.toastErr(ex); });
                    }
                });
            });

            LinearLayout foot = k.row();
            foot.setGravity(Gravity.CENTER);
            foot.setPadding(0, k.dp(16), 0, 0);
            foot.addView(k.txt("已有账号？", Kit.T_SM, th.DIM));
            TextView toLogin = k.strong("直接登录", Kit.T_SM, th.ACC_HI);
            toLogin.setPadding(k.dp(2), k.dp(6), k.dp(2), k.dp(6));
            k.tap(toLogin, 8f, () -> h.nav("auth"));
            foot.addView(toLogin);
            foot.addView(k.txt(" →", Kit.T_SM, th.ACC_HI));
            card.addView(foot);

            TextView note = k.txt("开通后自动按行业建好科目、仓库与商品分类，可随时在「我的」里开关功能模块。",
                Kit.T_MICRO, th.DIM);
            note.setGravity(Gravity.CENTER);
            note.setLineSpacing(k.dp(3), 1.3f);
            note.setPadding(0, k.dp(12), 0, 0);
            card.addView(note);
        }

        TextView about = k.txt("小莓ERP系统 · 数据云端一体，多端实时一致", Kit.T_MICRO, th.DIM);
        about.setGravity(Gravity.CENTER);
        about.setPadding(0, k.dp(26), 0, k.dp(20));
        col.addView(about);

        sc.addView(col);
        return sc;
    }

    private static EditText field(Kit k, String hint, String ph, int inputType) {
        EditText e = k.field(ph);
        e.setInputType(inputType);
        return e;
    }

    /** 字段 = 上方小标签 + 输入框（比纯 placeholder 更清晰，减少填写错误） */
    private static void labeled(Kit k, XTheme th, LinearLayout parent, String label, EditText e, int topGap) {
        if (topGap > 0) k.gap(topGap);
        TextView l = k.strong(label, Kit.T_CAP, th.SUB);
        l.setPadding(k.dp(2), 0, 0, k.dp(6));
        parent.addView(l);
        parent.addView(e, k.full(0));
    }

    private ScreenAuth() { }
}
