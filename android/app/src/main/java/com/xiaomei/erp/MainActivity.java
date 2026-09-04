package com.xiaomei.erp;

import android.animation.ObjectAnimator;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.InputMethodManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import androidx.appcompat.app.AppCompatActivity;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/** 小莓进销存 —— 安卓端（红黑主题 · 纯动态视图 · 零二进制图片资源） */
public class MainActivity extends AppCompatActivity {
    // 主题色
    private static final int C_BG = Color.rgb(10, 11, 14);
    private static final int C_PANEL = Color.rgb(23, 26, 33);
    private static final int C_PANEL2 = Color.rgb(30, 34, 43);
    private static final int C_LINE = Color.rgb(38, 43, 54);
    private static final int C_RED = Color.rgb(229, 57, 53);
    private static final int C_RED_HI = Color.rgb(255, 90, 82);
    private static final int C_TXT = Color.rgb(237, 239, 244);
    private static final int C_SUB = Color.rgb(162, 169, 184);
    private static final int C_DIM = Color.rgb(107, 114, 128);
    private static final int C_GREEN = Color.rgb(52, 211, 153);
    private static final int C_AMBER = Color.rgb(251, 191, 36);

    private final Handler ui = new Handler(Looper.getMainLooper());
    private FrameLayout root;
    private LinearLayout mainContent;      // 各 tab 内容容器
    private View currentAuth;
    private int curTab = 0;
    private List<JSONObject> prodCache = new ArrayList<>();
    private String userEmail = "";

    // UI 线程安全执行网络
    private interface Cb { void run(JSONObject o) throws Exception; }

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        getWindow().setStatusBarColor(C_BG);
        getWindow().setNavigationBarColor(C_BG);
        root = new FrameLayout(this);
        root.setBackgroundColor(C_BG);
        setContentView(root);
        // 有 token 直接进主界面，否则登录
        if (Api.token(this) != null) { try { loadMe(); } catch (Exception e) { showLogin(); } }
        else showLogin();
    }

    /* ================= 网络工具 ================= */
    private void bg(final Runnable r) { new Thread(r).start(); }
    private void toast(String s) { Toast.makeText(this, s, Toast.LENGTH_SHORT).show(); }
    private void toastErr(Exception e) { toast(e instanceof Api.ApiException ? e.getMessage() : "网络异常，请重试"); }

    private void loadMe() {
        bg(() -> {
            try {
                JSONObject o = Api.get(MainActivity.this, "/api/me");
                ui.post(() -> { userEmail = o.optJSONObject("user").optString("email"); buildMain(); });
            } catch (Exception e) { ui.post(() -> { Api.clearSession(MainActivity.this); showLogin(); }); }
        });
    }

    /* ================= 登录 / 注册 ================= */
    private void showLogin() {
        ui.post(() -> {
            root.removeAllViews();
            ScrollView sv = new ScrollView(this); sv.setFillViewport(true);
            LinearLayout wrap = new LinearLayout(this);
            wrap.setOrientation(LinearLayout.VERTICAL);
            wrap.setGravity(Gravity.CENTER);
            LinearLayout card = card(300);
            card.setPadding(dp(26), dp(30), dp(26), dp(26));

            TextView logo = t("莓", 34, Color.WHITE, true);
            logo.setGravity(Gravity.CENTER);
            logo.setBackground(roundRect(18, C_RED));
            LinearLayout.LayoutParams llp = new LinearLayout.LayoutParams(dp(64), dp(64));
            llp.gravity = Gravity.CENTER; llp.bottomMargin = dp(16);
            wrap.addView(logo, llp);

            TextView title = t("小莓进销存", 22, C_TXT, true); title.setGravity(Gravity.CENTER);
            wrap.addView(title);
            TextView sub = t("进 · 销 · 存 · 云同步", 12, C_DIM, false); sub.setGravity(Gravity.CENTER);
            wrap.addView(sub, lp(dp(8)));

            final EditText email = input("邮箱", "you@example.com");
            final EditText pw = input("密码", "至少 6 位"); pw.setInputType(0x81);
            wrap.addView(email, lp(dp(6)));
            wrap.addView(pw, lp(dp(6)));

            final EditText name = input("商户名称", "我的小店"); name.setVisibility(View.GONE);
            wrap.addView(name, lp(dp(6)));

            final boolean[] loginMode = {true};
            Button go = btn("登 录", C_RED);
            wrap.addView(go, lp(dp(8)));
            TextView sw = t("没有账号？立即注册", 13, C_SUB, false);
            sw.setGravity(Gravity.CENTER);
            sw.setOnClickListener(v -> {
                loginMode[0] = !loginMode[0];
                name.setVisibility(loginMode[0] ? View.GONE : View.VISIBLE);
                go.setText(loginMode[0] ? "登 录" : "注 册");
                sw.setText(loginMode[0] ? "没有账号？立即注册" : "已有账号？去登录");
            });
            wrap.addView(sw, lp(dp(6)));

            go.setOnClickListener(v -> {
                String em = text(email), p = text(pw);
                if (em.isEmpty() || p.isEmpty()) { toast("请填写邮箱与密码"); return; }
                hideKb(v);
                go.setEnabled(false);
                final boolean isLogin = loginMode[0];
                bg(() -> {
                    try {
                        JSONObject o;
                        if (isLogin) o = Api.post(MainActivity.this, "/api/auth/login", obj("email", em, "password", p));
                        else {
                            if (text(name).isEmpty()) throw new Api.ApiException("请填写商户名称");
                            o = Api.post(MainActivity.this, "/api/auth/register", obj3("email", em, "password", p, "name", text(name)));
                        }
                        String tk = o.getString("token");
                        Api.saveSession(MainActivity.this, tk);
                        JSONObject u = o.optJSONObject("user");
                        ui.post(() -> { userEmail = u != null ? u.optString("email") : em; buildMain(); });
                    } catch (Exception e) {
                        ui.post(() -> { go.setEnabled(true); toastErr(e); });
                    }
                });
            });

            card.addView(wrap);
            FrameLayout.LayoutParams cpl = new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            cpl.gravity = Gravity.CENTER; cpl.setMargins(dp(18), 0, dp(18), 0);
            root.addView(card, cpl);
        });
    }

    /* ================= 主界面：底部导航 ================= */
    private void buildMain() {
        ui.post(() -> {
            root.removeAllViews();
            LinearLayout col = new LinearLayout(this);
            col.setOrientation(LinearLayout.VERTICAL);
            // 顶栏
            LinearLayout top = new LinearLayout(this);
            top.setOrientation(LinearLayout.HORIZONTAL);
            top.setGravity(Gravity.CENTER_VERTICAL);
            top.setPadding(dp(16), dp(12), dp(16), dp(12));
            TextView brand = t("小莓进销存", 17, C_TXT, true);
            top.addView(brand);
            TextView biz = t("  ·  " + (userEmail.isEmpty() ? "" : userEmail), 12, C_SUB, false);
            top.addView(biz, lp(0));
            // 内容区
            mainContent = new LinearLayout(this);
            mainContent.setOrientation(LinearLayout.VERTICAL);
            // 底导航
            LinearLayout nav = navBar();
            col.addView(top);
            LinearLayout.LayoutParams ml = new LinearLayout.LayoutParams(-1, 0, 1);
            col.addView(mainContent, ml);
            col.addView(nav);
            root.addView(col, new ViewGroup.LayoutParams(-1, -1));
            switchTab(0);
        });
    }

    private LinearLayout navBar() {
        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setBackgroundColor(Color.rgb(13, 15, 19));
        String[] items = {"工作台", "商品", "开单", "我的"};
        for (int i = 0; i < items.length; i++) {
            final int idx = i;
            TextView tv = t(items[i], 13, i == curTab ? C_RED_HI : C_SUB, i == curTab);
            tv.setGravity(Gravity.CENTER);
            tv.setPadding(0, dp(14), 0, dp(14));
            tv.setOnClickListener(v -> switchTab(idx));
            LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, -2, 1);
            bar.addView(tv, p);
        }
        return bar;
    }

    private void switchTab(int idx) {
        curTab = idx;
        // 重绘导航高亮（简单方式：重建内容）
        mainContent.removeAllViews();
        if (idx == 0) renderDash();
        else if (idx == 1) renderProducts();
        else if (idx == 2) renderOrder();
        else renderMine();
    }

    /* ================= 工作台 ================= */
    private void renderDash() {
        loading();
        bg(() -> {
            try {
                JSONObject ov = Api.get(this, "/api/reports/overview");
                ui.post(() -> {
                    mainContent.removeAllViews();
                    ScrollView sc = new ScrollView(this);
                    LinearLayout col = new LinearLayout(this);
                    col.setOrientation(LinearLayout.VERTICAL);
                    col.setPadding(dp(16), dp(14), dp(16), dp(20));
                    addStat(col, "今日销售额", money(ov.optDouble("today_sales")), C_RED);
                    addStatRow(col, ov);
                    col.addView(section("快速操作"));
                    LinearLayout ops = row();
                    ops.addView(opBtn("＋ 新增商品", () -> addProduct()));
                    ops.addView(opBtn("销售开单", () -> { switchTab(2); }));
                    col.addView(ops);
                    sc.addView(col);
                    mainContent.addView(sc, new ViewGroup.LayoutParams(-1, -1));
                });
            } catch (Exception e) { ui.post(() -> { toastErr(e); }); }
        });
    }
    private void addStat(LinearLayout col, String label, String val, int color) {
        LinearLayout card = card(0);
        TextView l = t(label, 12, C_SUB, false);
        TextView v = t(val, 28, color, true);
        card.addView(l);
        card.addView(v);
        col.addView(card, lp(dp(12)));
    }
    private void addStatRow(LinearLayout col, JSONObject ov) {
        LinearLayout row = row();
        statCell(row, "商品", String.valueOf(ov.optInt("products")), C_TXT);
        statCell(row, "本月销售", money(ov.optDouble("month_sales")), C_RED_HI);
        statCell(row, "低库存", String.valueOf(ov.optInt("low_stock")), C_AMBER);
        row.addView(statDivider());
        statCell(row, "应收", money(ov.optDouble("receivable")), C_GREEN);
        col.addView(row, lp(dp(12)));
    }

    /* ================= 商品 ================= */
    private void renderProducts() {
        loading();
        bg(() -> {
            try {
                JSONObject d = Api.get(this, "/api/products?pageSize=100");
                final JSONArray rows = d.optJSONArray("rows") == null ? d.optJSONArray("results") : d.optJSONArray("rows");
                ui.post(() -> {
                    mainContent.removeAllViews();
                    ScrollView sc = new ScrollView(this);
                    LinearLayout col = new LinearLayout(this);
                    col.setOrientation(LinearLayout.VERTICAL);
                    col.setPadding(dp(16), dp(14), dp(16), dp(20));
                    col.addView(section("商品列表 (" + rows.length() + ")"));
                    LinearLayout top2 = row();
                    top2.addView(opBtn("＋ 新增商品", () -> addProduct()));
                    col.addView(top2);
                    for (int i = 0; i < rows.length(); i++) {
                        JSONObject p = rows.optJSONObject(i);
                        col.addView(prodCard(p), lp(dp(10)));
                    }
                    sc.addView(col);
                    mainContent.addView(sc, new ViewGroup.LayoutParams(-1, -1));
                });
            } catch (Exception e) { ui.post(() -> toastErr(e)); }
        });
    }
    private View prodCard(JSONObject p) {
        LinearLayout card = card(0);
        card.setOrientation(LinearLayout.HORIZONTAL);
        card.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout left = new LinearLayout(this); left.setOrientation(LinearLayout.VERTICAL);
        TextView nm = t(p.optString("name", "未命名"), 15, C_TXT, true);
        TextView sk = t("SKU " + (p.optString("sku", "").isEmpty() ? "—" : p.optString("sku")), 11, C_DIM, false);
        left.addView(nm); left.addView(sk);
        card.addView(left, new LinearLayout.LayoutParams(0, -2, 1));
        LinearLayout right = new LinearLayout(this); right.setOrientation(LinearLayout.VERTICAL);
        right.setGravity(Gravity.END);
        TextView pr = t(money(p.optDouble("price")), 16, C_RED_HI, true);
        TextView st = t("库存 " + p.optInt("stock", 0), 12, p.optInt("stock", 0) <= 0 ? C_RED : C_SUB, false);
        right.addView(pr); right.addView(st);
        card.addView(right);
        return card;
    }

    /* ================= 开单（销售） ================= */
    private void renderOrder() {
        loading();
        bg(() -> {
            try {
                JSONObject d = Api.get(this, "/api/products?pageSize=100");
                final JSONArray rows = d.optJSONArray("rows");
                ui.post(() -> {
                    mainContent.removeAllViews();
                    ScrollView sc = new ScrollView(this);
                    LinearLayout col = new LinearLayout(this);
                    col.setOrientation(LinearLayout.VERTICAL);
                    col.setPadding(dp(16), dp(14), dp(16), dp(20));
                    col.addView(section("销售开单"));
                    LinearLayout holder = new LinearLayout(this); holder.setOrientation(LinearLayout.VERTICAL);
                    col.addView(holder);
                    LinearLayout line = row();
                    line.addView(opBtn("＋ 添加商品", null)); // placeholder
                    col.addView(line);
                    // 简单商品点选区
                    HorizontalScrollView hsv = new HorizontalScrollView(this);
                    LinearLayout chips = new LinearLayout(this);
                    chips.setOrientation(LinearLayout.HORIZONTAL);
                    for (int i = 0; i < rows.length(); i++) {
                        JSONObject p = rows.optJSONObject(i);
                        final long pid = p.optLong("id");
                        final double price = p.optDouble("price");
                        TextView chip = t(p.optString("name"), 12, C_TXT, false);
                        chip.setPadding(dp(12), dp(8), dp(12), dp(8));
                        chip.setBackground(roundRect(20, C_PANEL2));
                        LinearLayout.LayoutParams p2 = new LinearLayout.LayoutParams(-2, -2);
                        p2.rightMargin = dp(8);
                        chips.addView(chip, p2);
                    }
                    hsv.addView(chips);
                    col.addView(hsv, lp(dp(12)));
                    TextView hint = t("提示：云端手机端开单主流程在网页/桌面版完善；本 App 已可扫码登录同步。", 11, C_DIM, false);
                    col.addView(hint, lp(dp(12)));
                    sc.addView(col);
                    mainContent.addView(sc, new ViewGroup.LayoutParams(-1, -1));
                });
            } catch (Exception e) { ui.post(() -> toastErr(e)); }
        });
    }

    /* ================= 我的 ================= */
    private void renderMine() {
        mainContent.removeAllViews();
        ScrollView sc = new ScrollView(this);
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(dp(16), dp(14), dp(16), dp(20));
        col.addView(section("账号"));
        LinearLayout card = card(0);
        card.addView(t(userEmail.isEmpty() ? "已登录" : userEmail, 16, C_TXT, true));
        col.addView(card, lp(dp(12)));
        Button out = btn("退出登录", C_PANEL2);
        out.setTextColor(C_RED);
        out.setOnClickListener(v -> { Api.clearSession(this); toast("已退出"); showLogin(); });
        col.addView(out, lp(dp(12)));
        TextView about = t("小莓进销存 v1.0\nCloudflare 云端一体 · 网页/手机同步", 12, C_DIM, false);
        about.setGravity(Gravity.CENTER);
        about.setPadding(0, dp(30), 0, 0);
        col.addView(about);
        sc.addView(col);
        mainContent.addView(sc, new ViewGroup.LayoutParams(-1, -1));
    }

    private void addProduct() {
        // 简易新增商品对话框（用程序化输入）
        android.app.AlertDialog.Builder b = new android.app.AlertDialog.Builder(this);
        LinearLayout lay = new LinearLayout(this);
        lay.setOrientation(LinearLayout.VERTICAL);
        lay.setPadding(dp(20), dp(16), dp(20), 0);
        EditText nm = new EditText(this); nm.setHint("商品名称");
        EditText pr = new EditText(this); pr.setHint("售价"); pr.setInputType(0x2002);
        lay.addView(nm); lay.addView(pr);
        b.setTitle("新增商品"); b.setView(lay);
        b.setNegativeButton("取消", null);
        b.setPositiveButton("创建", (d, w) -> {
            String name = nm.getText().toString().trim();
            if (name.isEmpty()) { toast("请输入名称"); return; }
            bg(() -> {
                try {
                    JSONObject body = new JSONObject();
                    body.put("name", name);
                    body.put("price", pr.getText().length() == 0 ? 0 : Double.parseDouble(pr.getText().toString()));
                    Api.post(this, "/api/products", body);
                    ui.post(() -> { toast("已创建"); renderProducts(); });
                } catch (Exception e) { ui.post(() -> toastErr(e)); }
            });
        });
        b.show();
    }

    /* ================= 视图构造助手 ================= */
    private void loading() {
        mainContent.removeAllViews();
        TextView l = t("加载中…", 14, C_SUB, false); l.setGravity(Gravity.CENTER);
        l.setPadding(0, dp(40), 0, 0);
        mainContent.addView(l, new ViewGroup.LayoutParams(-1, -2));
    }
    private TextView section(String s) {
        TextView t = t(s, 15, C_TXT, true);
        t.setPadding(0, dp(6), 0, dp(10));
        return t;
    }
    private LinearLayout card(int maxWidth) {
        LinearLayout c = new LinearLayout(this);
        c.setOrientation(LinearLayout.VERTICAL);
        c.setBackground(roundRect(14, C_PANEL));
        c.setPadding(dp(16), dp(14), dp(16), dp(14));
        return c;
    }
    private LinearLayout row() {
        LinearLayout r = new LinearLayout(this);
        r.setOrientation(LinearLayout.HORIZONTAL);
        return r;
    }
    private void statCell(LinearLayout row, String label, String val, int color) {
        LinearLayout c = new LinearLayout(this); c.setOrientation(LinearLayout.VERTICAL);
        TextView l = t(label, 11, C_DIM, false); TextView v = t(val, 15, color, true);
        c.addView(l); c.addView(v);
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, -2, 1);
        p.setMargins(dp(6), 0, dp(6), 0);
        row.addView(c, p);
    }
    private View statDivider() {
        View v = new View(this); v.setBackgroundColor(C_LINE);
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(dp(1), dp(34));
        p.gravity = Gravity.CENTER_VERTICAL;
        return v;
    }
    private TextView opBtn(String s, Runnable r) {
        TextView b = t(s, 13, C_RED_HI, true);
        b.setGravity(Gravity.CENTER);
        b.setBackground(roundRect(10, C_RED));
        b.setTextColor(Color.WHITE);
        b.setPadding(dp(16), dp(10), dp(16), dp(10));
        b.setOnClickListener(v -> { if (r != null) r.run(); });
        return b;
    }
    private EditText input(String label, String hint) {
        EditText e = new EditText(this);
        e.setHint(hint);
        e.setSingleLine(true);
        e.setTextColor(C_TXT);
        e.setHintTextColor(C_DIM);
        e.setBackground(roundRect(10, C_PANEL2));
        e.setPadding(dp(14), dp(11), dp(14), dp(11));
        return e;
    }
    private Button btn(String s, int bg) {
        Button b = new Button(this);
        b.setText(s); b.setTextSize(15); b.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        b.setTextColor(Color.WHITE);
        b.setBackground(roundRect(10, bg));
        return b;
    }
    private TextView t(String s, float sp, int color, boolean bold) {
        TextView v = new TextView(this);
        v.setText(s); v.setTextSize(sp); v.setTextColor(color);
        v.setTypeface(Typeface.DEFAULT, bold ? Typeface.BOLD : Typeface.NORMAL);
        return v;
    }
    private GradientDrawable roundRect(int dp, int color) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(color); g.setCornerRadius(dp(dp));
        return g;
    }
    private LinearLayout.LayoutParams lp(int top) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(-1, -2);
        if (top > 0) p.topMargin = dp(top);
        return p;
    }
    private int dp(int v) { return Math.round(getResources().getDisplayMetrics().density * v); }
    private String text(EditText e) { return e.getText().toString().trim(); }
    private void hideKb(View v) {
        InputMethodManager im = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
        if (im != null) im.hideSoftInputFromWindow(v.getWindowToken(), 0);
    }
    private String money(double d) {
        java.text.DecimalFormat df = new java.text.DecimalFormat("#,##0.00");
        return "¥" + df.format(d);
    }
    private JSONObject obj(String k1, String v1, String k2, String v2) { try { return new JSONObject().put(k1, v1).put(k2, v2); } catch (Exception e) { return new JSONObject(); } }
    private JSONObject obj3(String k1, String v1, String k2, String v2, String k3, String v3) { try { return new JSONObject().put(k1, v1).put(k2, v2).put(k3, v3); } catch (Exception e) { return new JSONObject(); } }
}
