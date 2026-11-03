package com.xiaomei.erp;

import android.animation.ObjectAnimator;
import android.animation.ValueAnimator;
import android.app.Activity;
import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.text.Editable;
import android.text.TextWatcher;
import android.util.DisplayMetrics;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.animation.DecelerateInterpolator;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Space;
import android.widget.TextView;

import java.text.DecimalFormat;

/**
 * 小莓ERP · 组件工具箱
 *
 * 全应用唯一的视觉出口：卡片、按钮、输入、筛选、标签、指标卡、骨架屏、空态、库存条、头像……
 * 所有组件都从 {@link XTheme} 取色，主题切换后重建即整站换肤。
 *
 * 设计规范
 *   圆角：控件 12 / 卡片 18 / 大卡 24 / 胶囊 999
 *   间距：4 · 8 · 12 · 16 · 20 · 24
 *   字阶：30 大数 / 21 页标题 / 17 卡标题 / 15.5 强调 / 14 正文 / 13 小正文 / 12 说明 / 11 微注
 */
public class Kit {

    public static final float T_DISPLAY = 30f, T_H1 = 21f, T_H2 = 17f, T_H3 = 15.5f;
    public static final float T_BODY = 14f, T_SM = 13f, T_CAP = 12f, T_MICRO = 11f;

    /** 统一圆角体系：卡片 12dp / 控件 8dp / 胶囊 999（不随改）；R_HERO 英雄渐变卡并入卡片 12dp */
    public static final float R_CTRL = 8f, R_CARD = 12f, R_HERO = 12f, R_PILL = 999f;
    /** 按钮禁用态统一透明度（normal=实底 / pressed=涟漪 / disabled=降透明度+禁点） */
    public static final float BTN_DISABLED_ALPHA = 0.55f;

    public final Activity act;
    public XTheme th;
    private final DisplayMetrics dm;
    private static final DecimalFormat DF2 = new DecimalFormat("#,##0.00");
    private static final DecimalFormat DF0 = new DecimalFormat("#,##0");

    public Kit(Activity a, XTheme t) {
        act = a;
        th = t;
        dm = a.getResources().getDisplayMetrics();
    }

    public void retheme(XTheme t) { this.th = t; }

    // ==================== 尺寸 ====================

    public int dp(float v) { return Math.round(dm.density * v); }

    public static int dp(Context c, float v) {
        return Math.round(c.getResources().getDisplayMetrics().density * v);
    }

    public static int sp(Context c, float v) { return Math.round(v * c.getResources().getDisplayMetrics().scaledDensity); }

    // ==================== 背景绘制 ====================

    public GradientDrawable round(float radiusDp, int fill) {
        GradientDrawable g = new GradientDrawable();
        g.setShape(GradientDrawable.RECTANGLE);
        g.setColor(fill);
        g.setCornerRadius(dp(radiusDp));
        return g;
    }

    public GradientDrawable roundStroke(float radiusDp, int fill, int strokeColor, float strokeDp) {
        GradientDrawable g = round(radiusDp, fill);
        if (strokeColor != 0) g.setStroke(Math.max(1, dp(strokeDp)), strokeColor);
        return g;
    }

    /** 标准卡片底：面底 + 极细描边（任何主题下都靠描边界定边界，比纯阴影更稳） */
    public GradientDrawable cardBg() {
        GradientDrawable g = round(R_CARD, th.PANEL);
        g.setStroke(Math.max(1, dp(1f)), th.hairline());
        return g;
    }

    public GradientDrawable cardBgSoft() {
        GradientDrawable g = round(R_CARD, th.PANEL2);
        g.setStroke(Math.max(1, dp(1f)), th.hairline());
        return g;
    }

    /** 主色渐变（KPI 英雄卡） */
    public GradientDrawable heroBg() {
        GradientDrawable g = new GradientDrawable(GradientDrawable.Orientation.TL_BR,
            new int[]{th.GRAD_FROM, th.GRAD_TO});
        g.setCornerRadius(dp(R_HERO));
        return g;
    }

    /** 主色渐变正圆（底部导航中间的凸起圆钮） */
    public GradientDrawable heroBgRound() {
        GradientDrawable g = new GradientDrawable(GradientDrawable.Orientation.TL_BR,
            new int[]{th.GRAD_FROM, th.GRAD_TO});
        g.setShape(GradientDrawable.OVAL);
        return g;
    }

    /** 只圆下方两角（登录页品牌头图） */
    public GradientDrawable gradientBottom() {
        GradientDrawable g = new GradientDrawable(GradientDrawable.Orientation.TL_BR,
            new int[]{th.GRAD_FROM, th.GRAD_TO});
        g.setShape(GradientDrawable.RECTANGLE);
        float r = dp(20);
        g.setCornerRadii(new float[]{0, 0, 0, 0, r, r, r, r});
        return g;
    }

    /** 只圆上方两角（底部抽屉） */
    public GradientDrawable roundTop(float radiusDp, int fill) {
        GradientDrawable g = new GradientDrawable();
        g.setShape(GradientDrawable.RECTANGLE);
        g.setColor(fill);
        float r = dp(radiusDp);
        g.setCornerRadii(new float[]{r, r, r, r, 0, 0, 0, 0});
        return g;
    }

    /** 语义色软底胶囊 */
    public GradientDrawable softPill(int color) {
        GradientDrawable g = round(R_PILL, XTheme.alpha(color, th.light ? 0.12f : 0.20f));
        g.setStroke(Math.max(1, dp(1f)), XTheme.alpha(color, th.light ? 0.28f : 0.34f));
        return g;
    }

    /** 主色软底块（图标徽标底、选中 chip） */
    public GradientDrawable softBlock(int color, float radiusDp) {
        return round(radiusDp, XTheme.alpha(color, th.light ? 0.12f : 0.18f));
    }

    /** 主色实底（选中 chip / 主按钮） */
    public GradientDrawable solid(int color, float radiusDp) {
        return round(radiusDp, color);
    }

    /** 渐变上的文字色：亮底用深字，保证对比度 */
    public int onAccent() {
        double lum = 0.299 * Color.red(th.ACC) + 0.587 * Color.green(th.ACC) + 0.114 * Color.blue(th.ACC);
        return lum > 170 ? 0xFF111318 : 0xFFFFFFFF;
    }

    /** 涟漪反馈（Android 原生水波纹，比自绘按下态更"跟手"） */
    public void ripple(View v, float radiusDp) {
        try {
            Drawable content = v.getBackground();
            GradientDrawable mask = new GradientDrawable();
            mask.setColor(Color.WHITE);
            mask.setCornerRadius(dp(radiusDp));
            v.setBackground(new RippleDrawable(ColorStateList.valueOf(th.RIPPLE), content, mask));
        } catch (Exception ignore) { }
    }

    /** 绑定点击（自动带涟漪） */
    public View tap(View v, float radiusDp, final Runnable r) {
        if (r == null) return v;
        ripple(v, radiusDp);
        v.setClickable(true);
        v.setOnClickListener(x -> { android.util.Log.i("XMERP-TAP", "tap fired"); r.run(); });
        return v;
    }

    // ==================== 文本 ====================

    public TextView txt(String s, float size, int color) {
        TextView v = new TextView(act);
        v.setText(s == null ? "" : s);
        v.setTextSize(TypedValue.COMPLEX_UNIT_SP, size);
        v.setTextColor(color);
        v.setIncludeFontPadding(false);
        return v;
    }

    public TextView strong(String s, float size, int color) {
        TextView v = txt(s, size, color);
        v.setTypeface(Typeface.DEFAULT_BOLD);
        return v;
    }

    /** 数字专用字体：等宽感更强，金额纵向对齐更整齐 */
    public TextView num(String s, float size, int color, boolean bold) {
        TextView v = txt(s, size, color);
        v.setTypeface(Typeface.create("sans-serif-medium", bold ? Typeface.BOLD : Typeface.NORMAL));
        v.setLetterSpacing(-0.02f);
        return v;
    }

    public TextView h1(String s) { return strong(s, T_H1, th.TXT); }
    public TextView h2(String s) { return strong(s, T_H2, th.TXT); }
    public TextView h3(String s) { return strong(s, T_H3, th.TXT); }
    public TextView body(String s) { return txt(s, T_BODY, th.TXT); }
    public TextView dim(String s) { return txt(s, T_SM, th.SUB); }
    public TextView cap(String s) { return txt(s, T_CAP, th.DIM); }
    public TextView micro(String s) { return txt(s, T_MICRO, th.DIM); }

    /** 页内小节标题 */
    public TextView section(String s) {
        TextView v = strong(s, T_H3, th.TXT);
        v.setPadding(0, dp(4), 0, dp(10));
        return v;
    }

    // ==================== 结构 ====================

    public LinearLayout col() {
        LinearLayout l = new LinearLayout(act);
        l.setOrientation(LinearLayout.VERTICAL);
        return l;
    }

    public LinearLayout row() {
        LinearLayout l = new LinearLayout(act);
        l.setOrientation(LinearLayout.HORIZONTAL);
        l.setGravity(Gravity.CENTER_VERTICAL);
        return l;
    }

    /** 标准卡片容器（带内边距与描边） */
    public LinearLayout card() {
        LinearLayout c = col();
        c.setBackground(cardBg());
        c.setPadding(dp(16), dp(15), dp(16), dp(15));
        return c;
    }

    public LinearLayout cardFlush() {
        LinearLayout c = col();
        c.setBackground(cardBg());
        c.setPadding(0, 0, 0, 0);
        return c;
    }

    public Space gap(int dp) { Space s = new Space(act); s.setLayoutParams(new ViewGroup.LayoutParams(1, dp(dp))); return s; }

    public View divider() {
        View v = new View(act);
        v.setBackgroundColor(th.hairline());
        v.setLayoutParams(new LinearLayout.LayoutParams(-1, Math.max(1, dp(1f))));
        return v;
    }

    /** 卡片间距参数：占满宽 + 下方间距 */
    public LinearLayout.LayoutParams full(int bottomDp) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(-1, -2);
        if (bottomDp > 0) p.bottomMargin = dp(bottomDp);
        return p;
    }

    public LinearLayout.LayoutParams fullTop(int topDp) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(-1, -2);
        if (topDp > 0) p.topMargin = dp(topDp);
        return p;
    }

    /** 权重列（横向布局里均分） */
    public LinearLayout.LayoutParams weight() {
        return new LinearLayout.LayoutParams(0, -2, 1f);
    }

    public LinearLayout.LayoutParams weightGap(int gapDp) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, -2, 1f);
        int g = dp(gapDp / 2f);
        p.leftMargin = g;
        p.rightMargin = g;
        return p;
    }

    public ScrollView scroll(View content) {
        ScrollView s = new ScrollView(act);
        s.setFillViewport(true);
        s.setVerticalScrollBarEnabled(false);
        s.setClipToPadding(false);
        s.addView(content, new ViewGroup.LayoutParams(-1, -2));
        return s;
    }

    /** 标准页面骨架：垂直内容列，四边留白 */
    public LinearLayout page() {
        LinearLayout l = col();
        l.setPadding(dp(16), dp(12), dp(16), dp(96));   // 底部留出悬浮导航/吸底栏空间
        return l;
    }

    public HorizontalScrollView hscroll(View content) {
        HorizontalScrollView h = new HorizontalScrollView(act);
        h.setHorizontalScrollBarEnabled(false);
        h.setClipToPadding(false);
        h.addView(content, new ViewGroup.LayoutParams(-2, -2));
        return h;
    }

    // ==================== 小节头 ====================

    public LinearLayout sectionHeader(String title) { return sectionHeader(title, null, null); }

    /**
     * 小节头 + 右侧「说明文字」。
     *
     * 与下方三参重载的区别在于语义：这里只是一句静态注解（灰色小字、无箭头、不可点击），
     * 而三参版的第二参是「动作标签」（强调色 + 右箭头 + 可点）。
     * 早前把说明文字塞进三参版会渲染出一个点了没反应的箭头，形似可点实为死链，
     * 故单列此重载把两种语义分开。
     */
    public LinearLayout sectionHeader(String title, String note) {
        LinearLayout r = row();
        r.setPadding(0, dp(10), 0, dp(10));
        r.addView(strong(title, T_H3, th.TXT), new LinearLayout.LayoutParams(0, -2, 1f));
        if (note != null) r.addView(txt(note, T_MICRO, th.DIM));
        return r;
    }

    public LinearLayout sectionHeader(String title, String actionLabel, Runnable onClick) {
        LinearLayout r = row();
        r.setPadding(0, dp(10), 0, dp(10));
        TextView t = strong(title, T_H3, th.TXT);
        r.addView(t, new LinearLayout.LayoutParams(0, -2, 1f));
        if (actionLabel != null) {
            LinearLayout a = row();
            TextView av = strong(actionLabel, T_SM, th.ACC_HI);
            a.addView(av);
            IconView chev = new IconView(act, Ico.CHEV_R, th.ACC_HI, dp(13), 1.1f);
            LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(dp(13), dp(13));
            cp.leftMargin = dp(1);
            a.addView(chev, cp);
            tap(a, 8f, onClick);
            r.addView(a);
        }
        return r;
    }

    // ==================== 指标卡 ====================

    /** 英雄主指标卡：渐变底 + 大数字 + 副信息（工作台顶部） */
    public LinearLayout heroCard(String label, String value, String unit, String foot, String iconName, Runnable onClick) {
        LinearLayout c = col();
        c.setBackground(heroBg());
        c.setPadding(dp(20), dp(14), dp(20), dp(14));
        int fg = onAccent();

        LinearLayout top = row();
        top.addView(txt(label, T_SM, XTheme.alpha(fg, 0.82f)), new LinearLayout.LayoutParams(0, -2, 1f));
        if (iconName != null) {
            IconView ic = new IconView(act, iconName, XTheme.alpha(fg, 0.72f), dp(20), 1.05f);
            top.addView(ic);
        }
        c.addView(top);

        LinearLayout valRow = row();
        valRow.setPadding(0, dp(8), 0, 0);
        TextView big = num(value, T_DISPLAY, fg, true);
        valRow.addView(big);
        if (unit != null && !unit.isEmpty()) {
            TextView u = txt(" " + unit, T_SM, XTheme.alpha(fg, 0.78f));
            LinearLayout.LayoutParams up = new LinearLayout.LayoutParams(-2, -2);
            up.gravity = Gravity.BOTTOM;
            up.bottomMargin = dp(5);
            valRow.addView(u, up);
        }
        c.addView(valRow);

        if (foot != null && !foot.isEmpty()) {
            TextView f = txt(foot, T_CAP, XTheme.alpha(fg, 0.80f));
            f.setPadding(0, dp(8), 0, 0);
            c.addView(f);
        }
        if (onClick != null) tap(c, R_HERO, onClick);
        return c;
    }

    /** 次级指标小卡：图标 + 标签 + 数值 */
    public LinearLayout statTile(String label, String value, int accent, String iconName, String foot) {
        LinearLayout c = col();
        c.setBackground(cardBg());
        c.setPadding(dp(14), dp(13), dp(14), dp(13));

        LinearLayout head = row();
        if (iconName != null) {
            IconView ic = new IconView(act, iconName, accent, dp(17), 1.05f);
            LinearLayout.LayoutParams ip = new LinearLayout.LayoutParams(dp(17), dp(17));
            ip.rightMargin = dp(7);
            head.addView(ic, ip);
        }
        head.addView(txt(label, T_CAP, th.SUB), new LinearLayout.LayoutParams(0, -2, 1f));
        c.addView(head);

        TextView v = num(value, 19f, accent, true);
        v.setPadding(0, dp(9), 0, 0);
        v.setSingleLine(false);
        v.setMaxLines(2);
        v.setEllipsize(android.text.TextUtils.TruncateAt.END);
        c.addView(v);

        if (foot != null && !foot.isEmpty()) {
            TextView f = txt(foot, T_MICRO, th.DIM);
            f.setPadding(0, dp(5), 0, 0);
            c.addView(f);
        }
        return c;
    }

    // ==================== 按钮 ====================

    public TextView primaryBtn(String label, Runnable r) {
        TextView b = strong(label, T_H3, onAccent());
        b.setGravity(Gravity.CENTER);
        b.setBackground(solid(th.ACC, R_CTRL));
        b.setPadding(dp(18), dp(13), dp(18), dp(13));
        if (r != null) tap(b, R_CTRL, r);
        return b;
    }

    /** 带前置图标的实底按钮（返回 View：横向容器） */
    public View iconBtn(String label, String iconName, Runnable r) {
        LinearLayout wrap = row();
        wrap.setGravity(Gravity.CENTER);
        wrap.setBackground(solid(th.ACC, R_CTRL));
        wrap.setPadding(dp(18), dp(13), dp(18), dp(13));
        if (iconName != null) {
            IconView ic = new IconView(act, iconName, onAccent(), dp(17), 1.1f);
            LinearLayout.LayoutParams ip = new LinearLayout.LayoutParams(dp(17), dp(17));
            ip.rightMargin = dp(7);
            wrap.addView(ic, ip);
        }
        wrap.addView(strong(label, T_H3, onAccent()));
        if (r != null) tap(wrap, R_CTRL, r);
        return wrap;
    }

    public TextView ghostBtn(String label, Runnable r) {
        TextView b = strong(label, T_BODY, th.TXT);
        b.setGravity(Gravity.CENTER);
        b.setBackground(roundStroke(R_CTRL, th.PANEL2, th.LINE2, 1f));
        b.setPadding(dp(18), dp(12), dp(18), dp(12));
        if (r != null) tap(b, R_CTRL, r);
        return b;
    }

    public TextView textBtn(String label, int color, Runnable r) {
        TextView b = strong(label, T_SM, color);
        b.setPadding(dp(6), dp(6), dp(6), dp(6));
        if (r != null) tap(b, 8f, r);
        return b;
    }

    // ==================== 筛选 / 标签 ====================

    /** 胶囊筛选（状态筛选、分类筛选） */
    public TextView chip(String label, boolean selected, Runnable r) {
        TextView c = strong(label, T_SM, selected ? onAccent() : th.SUB);
        c.setGravity(Gravity.CENTER);
        c.setBackground(selected ? solid(th.ACC, R_PILL) : roundStroke(R_PILL, th.PANEL2, th.hairline(), 1f));
        c.setPadding(dp(14), dp(7), dp(14), dp(7));
        if (r != null) tap(c, R_PILL, r);
        return c;
    }

    /** 状态标签（小、语义色软底） */
    public TextView tag(String label, int color) {
        TextView t = strong(label, T_MICRO, color);
        t.setGravity(Gravity.CENTER);
        t.setBackground(softPill(color));
        t.setPadding(dp(9), dp(3.5f), dp(9), dp(3.5f));
        return t;
    }

    /** 计数徽标 */
    public TextView badge(String label, int color) {
        TextView t = strong(label, T_MICRO, onAccentOn(color));
        t.setGravity(Gravity.CENTER);
        t.setBackground(solid(color, R_PILL));
        t.setPadding(dp(6), dp(1.5f), dp(6), dp(1.5f));
        return t;
    }

    private int onAccentOn(int color) {
        double lum = 0.299 * Color.red(color) + 0.587 * Color.green(color) + 0.114 * Color.blue(color);
        return lum > 175 ? 0xFF111318 : 0xFFFFFFFF;
    }

    // ==================== 列表行 ====================

    /** 图标 + 标题/副标题 + 右侧内容 的标准行 */
    public LinearLayout listRow(String iconName, int iconColor, String title, String sub2,
                                String right, Runnable onClick) {
        LinearLayout r = row();
        r.setBackground(round(R_CTRL, Color.TRANSPARENT));
        r.setPadding(dp(2), dp(9), dp(2), dp(9));
        if (iconName != null) {
            LinearLayout.LayoutParams bp = new LinearLayout.LayoutParams(dp(34), dp(34));
            bp.rightMargin = dp(11);
            r.addView(IconView.badge(act, iconName, iconColor,
                XTheme.alpha(iconColor, th.light ? 0.12f : 0.17f), 34, 0.52f), bp);
        }
        LinearLayout mid = col();
        TextView tt = strong(title, T_BODY, th.TXT);
        tt.setSingleLine(true);
        tt.setEllipsize(android.text.TextUtils.TruncateAt.END);
        mid.addView(tt);
        if (sub2 != null && !sub2.isEmpty()) {
            TextView s = txt(sub2, T_CAP, th.DIM);
            s.setPadding(0, dp(3), 0, 0);
            s.setSingleLine(true);
            s.setEllipsize(android.text.TextUtils.TruncateAt.END);
            mid.addView(s);
        }
        r.addView(mid, new LinearLayout.LayoutParams(0, -2, 1f));
        if (right != null && !right.isEmpty()) {
            TextView rv = num(right, T_SM, th.SUB, true);
            LinearLayout.LayoutParams rp = new LinearLayout.LayoutParams(-2, -2);
            rp.leftMargin = dp(8);
            r.addView(rv, rp);
        }
        if (onClick != null) {
            IconView chev = new IconView(act, Ico.CHEV_R, XTheme.alpha(th.DIM, 0.8f), dp(14), 1.1f);
            LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(dp(14), dp(14));
            cp.leftMargin = dp(6);
            r.addView(chev, cp);
            tap(r, R_CTRL, onClick);
        }
        return r;
    }

    /** 键值行（详情页单头信息） */
    public LinearLayout kvRow(String k, String val) {
        LinearLayout r = row();
        r.setPadding(0, dp(5), 0, dp(5));
        TextView kk = txt(k, T_SM, th.DIM);
        r.addView(kk, new LinearLayout.LayoutParams(dp(74), -2));
        TextView vv = txt(val == null ? "—" : val, T_SM, th.TXT);
        vv.setLineSpacing(dp(2), 1.15f);
        r.addView(vv, new LinearLayout.LayoutParams(0, -2, 1f));
        return r;
    }

    // ==================== 输入 ====================

    public EditText field(String hint) {
        EditText e = new EditText(act);
        e.setHint(hint);
        e.setTextSize(TypedValue.COMPLEX_UNIT_SP, T_BODY);
        e.setTextColor(th.TXT);
        e.setHintTextColor(XTheme.alpha(th.DIM, 0.85f));
        e.setBackground(roundStroke(R_CTRL, th.PANEL2, th.hairline(), 1f));
        e.setPadding(dp(14), dp(12), dp(14), dp(12));
        e.setSingleLine(true);
        return e;
    }

    /** 带图标搜索框 */
    public LinearLayout searchBox(String hint, TextWatcher w) {
        LinearLayout box = row();
        box.setBackground(roundStroke(R_CTRL, th.PANEL2, th.hairline(), 1f));
        box.setPadding(dp(12), 0, dp(8), 0);
        IconView ic = new IconView(act, Ico.SEARCH, th.DIM, dp(17), 1.05f);
        LinearLayout.LayoutParams ip = new LinearLayout.LayoutParams(dp(17), dp(17));
        ip.rightMargin = dp(8);
        box.addView(ic, ip);
        EditText e = new EditText(act);
        e.setHint(hint);
        e.setTextSize(TypedValue.COMPLEX_UNIT_SP, T_BODY);
        e.setTextColor(th.TXT);
        e.setHintTextColor(XTheme.alpha(th.DIM, 0.85f));
        e.setBackgroundColor(Color.TRANSPARENT);
        e.setPadding(0, dp(11), 0, dp(11));
        e.setSingleLine(true);
        if (w != null) e.addTextChangedListener(w);
        box.addView(e, new LinearLayout.LayoutParams(0, -2, 1f));
        box.setTag(e);
        return box;
    }

    // ==================== 空态 / 骨架 / 加载 ====================

    public LinearLayout emptyState(String iconName, String title, String desc, String actionLabel, Runnable action) {
        LinearLayout c = col();
        c.setGravity(Gravity.CENTER);
        c.setPadding(dp(20), dp(46), dp(20), dp(46));
        if (iconName != null) {
            LinearLayout b = row();
            b.setGravity(Gravity.CENTER);
            b.addView(IconView.badge(act, iconName, th.DIM, XTheme.alpha(th.DIM, 0.13f), 60, 0.46f));
            c.addView(b);
        }
        TextView t = strong(title, T_H3, th.SUB);
        t.setGravity(Gravity.CENTER);
        t.setPadding(0, dp(14), 0, 0);
        c.addView(t);
        if (desc != null && !desc.isEmpty()) {
            TextView d = txt(desc, T_CAP, th.DIM);
            d.setGravity(Gravity.CENTER);
            d.setLineSpacing(dp(3), 1.35f);
            d.setPadding(dp(10), dp(7), dp(10), 0);
            c.addView(d);
        }
        if (actionLabel != null && action != null) {
            TextView a = ghostBtn(actionLabel, action);
            LinearLayout.LayoutParams ap = new LinearLayout.LayoutParams(-2, -2);
            ap.gravity = Gravity.CENTER;
            ap.topMargin = dp(16);
            c.addView(a, ap);
        }
        return c;
    }

    /** 骨架屏：加载时用灰块占位，比"加载中…"更有质感、避免布局跳动 */
    public View skeletonBlock(int heightDp, float radiusDp, int widthDp) {
        View v = new View(act);
        v.setBackground(round(radiusDp, XTheme.alpha(th.LINE2, th.light ? 0.55f : 0.45f)));
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(
            widthDp <= 0 ? -1 : dp(widthDp), dp(heightDp));
        p.bottomMargin = dp(10);
        v.setLayoutParams(p);
        shimmer(v);
        return v;
    }

    public View skeletonCard() {
        LinearLayout c = card();
        c.addView(skeletonBlock(11, 6, 90));
        c.addView(skeletonBlock(20, 7, 150));
        c.addView(skeletonBlock(10, 5, 200));
        return c;
    }

    private void shimmer(View v) {
        ObjectAnimator a = ObjectAnimator.ofFloat(v, "alpha", 0.40f, 0.95f);
        a.setDuration(820);
        a.setRepeatCount(ValueAnimator.INFINITE);
        a.setRepeatMode(ValueAnimator.REVERSE);
        a.setInterpolator(new DecelerateInterpolator());
        a.start();
        v.setTag(a);
    }

    /** 骨架屏整页（列表页加载态） */
    public LinearLayout skeletonList(int cards) {
        LinearLayout l = page();
        l.addView(skeletonBlock(14, 7, 120));
        for (int i = 0; i < cards; i++) {
            View c = skeletonCard();
            l.addView(c, full(10));
        }
        return l;
    }

    // ==================== 加载动画（v1.14.0） ====================

    /** v1.14.0：旋转加载图标（REFRESH 无限旋转） */
    public View spinner(final int dpSize, final int color) {
        FrameLayout wrap = new FrameLayout(act);
        final IconView iv = new IconView(act, Ico.REFRESH, color, dpSize, 1.15f);
        FrameLayout.LayoutParams p = new FrameLayout.LayoutParams(dpSize, dpSize);
        p.gravity = Gravity.CENTER;
        wrap.addView(iv, p);
        wrap.post(() -> {
            android.view.animation.RotateAnimation ra = new android.view.animation.RotateAnimation(
                0f, 360f, android.view.animation.Animation.RELATIVE_TO_SELF, 0.5f,
                android.view.animation.Animation.RELATIVE_TO_SELF, 0.5f);
            ra.setDuration(900);
            ra.setRepeatCount(android.view.animation.Animation.INFINITE);
            ra.setInterpolator(new android.view.animation.LinearInterpolator());
            iv.startAnimation(ra);
        });
        return wrap;
    }

    /** v1.14.0：统一的加载行（旋转图标 + 文字），替换纯文字"加载中…" */
    public LinearLayout loadingRow(String text) {
        LinearLayout row = row();
        row.setGravity(Gravity.CENTER);
        row.setPadding(dp(0), dp(14), dp(0), dp(14));
        row.addView(spinner(dp(16), th.ACC));
        TextView tv = txt(text == null ? "加载中…" : text, T_SM, th.SUB);
        tv.setPadding(dp(9), 0, 0, 0);
        row.addView(tv);
        return row;
    }

    /** 细进度条 */
    public View progressBar(float pct, int color) {
        FrameLayout f = new FrameLayout(act);
        f.setBackground(round(4, XTheme.alpha(th.LINE2, 0.5f)));
        View fill = new View(act);
        fill.setBackground(round(4, color));
        float p = Math.max(0f, Math.min(1f, pct));
        FrameLayout.LayoutParams fp = new FrameLayout.LayoutParams(0, -1);
        fp.width = 0;
        f.addView(fill, fp);
        f.post(() -> {
            int total = f.getWidth();
            ViewGroup.LayoutParams lp = fill.getLayoutParams();
            lp.width = Math.round(total * p);
            fill.setLayoutParams(lp);
        });
        return f;
    }

    /** 库存条：相对安全库存的填充（低库存自动转警示色） */
    public View stockBar(int qty, int safety) {
        int cap = Math.max(safety, 1) * 3;
        float pct = Math.min(1f, Math.max(0f, qty / (float) cap));
        int color = qty <= 0 ? th.DANGER : (qty <= safety ? th.WARN : th.OK);
        FrameLayout f = new FrameLayout(act);
        f.setBackground(round(3, XTheme.alpha(th.LINE2, th.light ? 0.55f : 0.45f)));
        View fill = new View(act);
        fill.setBackground(round(3, color));
        f.addView(fill, new FrameLayout.LayoutParams(0, -1));
        f.post(() -> {
            ViewGroup.LayoutParams lp = fill.getLayoutParams();
            lp.width = Math.max(dp(3), Math.round(f.getWidth() * pct));
            fill.setLayoutParams(lp);
        });
        f.setLayoutParams(new LinearLayout.LayoutParams(-1, dp(4)));
        return f;
    }

    // ==================== 头像 ====================

    /** 代码生成头像：取名字首字 + 由 seed 决定的稳定配色（零图片资源） */
    public View avatar(String name, String seed, int dpBox) {
        int box = dp(dpBox);
        TextView v = new TextView(act);
        String s = (name == null || name.isEmpty()) ? "莓" : name.substring(0, 1);
        v.setText(s);
        v.setTextSize(TypedValue.COMPLEX_UNIT_SP, dpBox * 0.40f);
        v.setTypeface(Typeface.DEFAULT_BOLD);
        v.setGravity(Gravity.CENTER);
        int[] palette = {0xFFE53935, 0xFF2563EB, 0xFF0F9D58, 0xFFF59E0B, 0xFF7C3AED,
                         0xFF0891B2, 0xFFDB2777, 0xFF65A30D};
        int seedV = 0;
        if (seed != null) for (int i = 0; i < seed.length(); i++) seedV = seedV * 31 + seed.charAt(i);
        int c = palette[Math.abs(seedV) % palette.length];
        GradientDrawable g = new GradientDrawable(GradientDrawable.Orientation.TL_BR,
            new int[]{c, XTheme.mix(c, 0xFF000000, 0.28f)});
        g.setShape(GradientDrawable.OVAL);
        v.setBackground(g);
        v.setTextColor(0xFFFFFFFF);
        v.setLayoutParams(new LinearLayout.LayoutParams(box, box));
        return v;
    }

    // ==================== 数值格式 ====================

    public String money(double d) { return "¥" + DF2.format(d); }

    public String yuan(double d) { return DF2.format(d); }

    public String int0(double d) { return DF0.format(d); }

    /** 大额缩写：1.2万 / 3.4亿（看板与列表用，避免数字过长撑破布局） */
    public String shortMoney(double d) {
        double a = Math.abs(d);
        if (a >= 1e8) return "¥" + trim(d / 1e8) + "亿";
        if (a >= 1e4) return "¥" + trim(d / 1e4) + "万";
        return "¥" + DF0.format(d);
    }

    public String shortNum(double d) {
        double a = Math.abs(d);
        if (a >= 1e8) return trim(d / 1e8) + "亿";
        if (a >= 1e4) return trim(d / 1e4) + "万";
        return DF0.format(d);
    }

    private String trim(double d) {
        if (Math.abs(d) >= 100) return DF0.format(d);
        DecimalFormat f = new DecimalFormat("#,##0.#");
        return f.format(d);
    }

    /** 涨跌色（中国习惯：红涨绿跌） */
    public int deltaColor(double d) { return d >= 0 ? th.UP : th.DOWN; }

    public String deltaText(double d, String suffix) {
        String sign = d >= 0 ? "▲ " : "▼ ";
        return sign + DF2.format(Math.abs(d)) + (suffix == null ? "" : suffix);
    }

    /** 友好时间：刚刚 / 12 分钟前 / 今天 14:30 / 09-08 14:30 */
    public String ago(long ms) {
        if (ms <= 0) return "";
        long now = System.currentTimeMillis();
        long diff = now - ms;
        java.util.Calendar c1 = java.util.Calendar.getInstance();
        java.util.Calendar c2 = java.util.Calendar.getInstance();
        c1.setTimeInMillis(ms);
        c2.setTimeInMillis(now);
        if (diff < 60_000) return "刚刚";
        if (diff < 3600_000) return (diff / 60_000) + " 分钟前";
        boolean sameDay = c1.get(java.util.Calendar.YEAR) == c2.get(java.util.Calendar.YEAR)
            && c1.get(java.util.Calendar.DAY_OF_YEAR) == c2.get(java.util.Calendar.DAY_OF_YEAR);
        String hm = new java.text.SimpleDateFormat("HH:mm", java.util.Locale.CHINA).format(new java.util.Date(ms));
        if (sameDay) return "今天 " + hm;
        String md = new java.text.SimpleDateFormat("MM-dd", java.util.Locale.CHINA).format(new java.util.Date(ms));
        return md + " " + hm;
    }

    /** 顶栏副标题用的今日日期：9月10日 星期四 */
    public String todayLabel() {
        java.util.Calendar c = java.util.Calendar.getInstance();
        String[] wk = {"日", "一", "二", "三", "四", "五", "六"};
        return (c.get(java.util.Calendar.MONTH) + 1) + "月" + c.get(java.util.Calendar.DAY_OF_MONTH) + "日 星期"
            + wk[c.get(java.util.Calendar.DAY_OF_WEEK) - 1];
    }

    /** 问候语（按当前时段） */
    public String greet() {
        int h = java.util.Calendar.getInstance().get(java.util.Calendar.HOUR_OF_DAY);
        if (h < 5) return "夜深了";
        if (h < 9) return "早上好";
        if (h < 12) return "上午好";
        if (h < 14) return "中午好";
        if (h < 18) return "下午好";
        if (h < 23) return "晚上好";
        return "夜深了";
    }

    /** 隐藏软键盘 */
    public void hideKb(View v) {
        try {
            android.view.inputmethod.InputMethodManager im =
                (android.view.inputmethod.InputMethodManager) act.getSystemService(Context.INPUT_METHOD_SERVICE);
            if (im != null && v != null) im.hideSoftInputFromWindow(v.getWindowToken(), 0);
        } catch (Exception ignore) { }
    }

    public void showKb(View v) {
        try {
            android.view.inputmethod.InputMethodManager im =
                (android.view.inputmethod.InputMethodManager) act.getSystemService(Context.INPUT_METHOD_SERVICE);
            if (im != null && v != null) im.showSoftInput(v, android.view.inputmethod.InputMethodManager.SHOW_IMPLICIT);
        } catch (Exception ignore) { }
    }

    /** 简易文本变更适配器，避免每处都写三方法 */
    public abstract static class SimpleWatcher implements TextWatcher {
        @Override public void beforeTextChanged(CharSequence s, int a, int b, int c) { }
        @Override public void onTextChanged(CharSequence s, int a, int b, int c) { }
    }
}
