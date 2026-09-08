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
    private long activeWsId = 0;            // 当前账套
    private String activeWsName = "";       // 当前账套名
    private String activeRole = "";         // 当前角色
    private boolean needSetup = false;      // 是否需期初建账/开账
    private List<JSONObject> wsCache = new ArrayList<>(); // 我的账套列表
    private TextView topWsName;             // 顶栏账套名（可点击切换）
    // —— 移动销售开单草稿状态（v3.6）——
    private long selWhId = 0; private String selWhName = "";
    private long selCustId = 0; private String selCustName = "";
    private String saleNote = "";
    private final java.util.List<JSONObject> saleLines = new ArrayList<>();
    private JSONArray prodRows = null;      // 开单可选商品缓存
    // —— 售后工单填报草稿状态（v3.7）——
    private long svcWhId = 0; private String svcWhName = "";
    private long svcCustId = 0; private String svcCustName = "";
    private long svcMachId = 0; private String svcMachLabel = "";
    private String svcFault = ""; private String svcNote = "";
    private double svcLabor = 0;
    private final java.util.List<JSONObject> svcLines = new ArrayList<>();
    private LinearLayout svcBody;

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
        if (Api.token(this) != null) {
            activeWsId = Api.wsid(this); activeWsName = Api.wsName(this); activeRole = Api.role(this);
            needSetup = Api.needSetup(this);
            if (needSetup) { showSetup(); }
            else { try { loadMe(); } catch (Exception e) { showLogin(); } }
        }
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
                ui.post(() -> {
                    userEmail = o.optJSONObject("user").optString("email");
                    long wsid = o.optLong("active_workspace_id", 0);
                    JSONObject ws = o.optJSONObject("workspace");
                    String wsName = ws != null ? ws.optString("name", "") : "";
                    String role = o.optString("role", "");
                    boolean ns = o.optBoolean("need_setup", ws != null && "initial".equals(ws.optString("status")));
                    activeWsId = wsid; activeWsName = wsName; activeRole = role; needSetup = ns;
                    Api.saveWorkspace(this, wsid, wsName, role, ns);
                    refreshWsList();
                    if (ns) showSetup();
                    else buildMain();
                });
            } catch (Exception e) { ui.post(() -> { Api.clearSession(this); showLogin(); }); }
        });
    }

    /* 拉取我的账套列表（供顶栏切换） */
    private void refreshWsList() {
        bg(() -> {
            try {
                JSONObject o = Api.get(this, "/api/workspaces");
                final JSONArray rows = o.optJSONArray("rows");
                ui.post(() -> {
                    wsCache.clear();
                    for (int i = 0; rows != null && i < rows.length(); i++) wsCache.add(rows.optJSONObject(i));
                    updateTopWsName();
                });
            } catch (Exception e) { /* 非致命，静默 */ }
        });
    }
    private void updateTopWsName() {
        if (topWsName != null) {
            String extra = needSetup ? " · 未开账" : "";
            topWsName.setText(activeWsName + extra);
        }
    }

    /* ================= 登录 / 注册 ================= */
    private void showLogin() {
        ui.post(() -> {
            root.removeAllViews();
            ScrollView sv = new ScrollView(this); sv.setFillViewport(true);
            LinearLayout wrap = new LinearLayout(this);
            wrap.setOrientation(LinearLayout.VERTICAL);
            wrap.setGravity(Gravity.CENTER);
            wrap.setPadding(dp(24), dp(40), dp(24), dp(30));
            LinearLayout card = card(0);
            card.setPadding(dp(26), dp(30), dp(26), dp(26));

            View logoV = markView(dp(60));
            LinearLayout.LayoutParams mlp = new LinearLayout.LayoutParams(dp(60), dp(60));
            mlp.gravity = Gravity.CENTER; mlp.bottomMargin = dp(16);
            wrap.addView(logoV, mlp);

            TextView title = t("小莓进销存", 22, C_TXT, true); title.setGravity(Gravity.CENTER);
            wrap.addView(title);
            TextView sub = t("SaaS 进销存 · 邀请码入驻 · 云同步", 12, C_DIM, false); sub.setGravity(Gravity.CENTER);
            wrap.addView(sub, lp(dp(6)));

            // 企业邀请码（纯邀请制：注册必需）
            final EditText invite = input("企业邀请码（加入账套）", "如 2A259WX2");
            invite.setInputType(0x21);
            wrap.addView(invite, lp(dp(10)));
            final TextView inviteFb = t("", 11, C_GREEN, false);
            wrap.addView(inviteFb, lp(dp(4)));

            final EditText email = input("邮箱", "you@example.com"); email.setInputType(0x21);
            final EditText pw = input("密码", "至少 6 位"); pw.setInputType(0x81);
            wrap.addView(email, lp(dp(8)));
            wrap.addView(pw, lp(dp(8)));

            // 注册态显示：姓名 / 企业名称（首用户无邀请码建账时用）
            final EditText name = input("你的姓名", "合伙人"); name.setVisibility(View.GONE);
            final EditText biz = input("企业名称（无邀请码建账）", "我的公司"); biz.setVisibility(View.GONE);
            wrap.addView(name, lp(dp(8)));
            wrap.addView(biz, lp(dp(8)));

            final boolean[] loginMode = {true};
            Button go = btn("登 录", C_RED);
            wrap.addView(go, lp(dp(14)));
            TextView sw = t("还没有账号？注册 / 加入账套", 13, C_SUB, false);
            sw.setGravity(Gravity.CENTER);
            sw.setOnClickListener(v -> {
                loginMode[0] = !loginMode[0];
                name.setVisibility(loginMode[0] ? View.GONE : View.VISIBLE);
                biz.setVisibility(loginMode[0] ? View.GONE : View.VISIBLE);
                inviteFb.setText("");
                go.setText(loginMode[0] ? "登 录" : "注 册 / 加入");
                sw.setText(loginMode[0] ? "还没有账号？注册 / 加入账套" : "已是成员？去登录");
            });
            wrap.addView(sw, lp(dp(8)));

            final boolean[] verifying = {false};
            invite.setOnEditorActionListener((v, a, ev) -> { verifyInviteCode(invite, inviteFb, verifying); return true; });

            go.setOnClickListener(v -> {
                String em = text(email), p = text(pw), code = text(invite);
                if (em.isEmpty() || p.isEmpty()) { toast("请填写邮箱与密码"); return; }
                hideKb(v);
                go.setEnabled(false);
                final boolean isLogin = loginMode[0];
                bg(() -> {
                    try {
                        JSONObject o;
                        if (isLogin) {
                            o = Api.post(MainActivity.this, "/api/auth/login", obj("email", em, "password", p));
                        } else {
                            JSONObject b = new JSONObject();
                            b.put("email", em); b.put("password", p);
                            b.put("name", text(name).isEmpty() ? (text(biz).isEmpty() ? "伙伴" : text(biz)) : text(name));
                            if (!text(biz).isEmpty()) b.put("biz_name", text(biz));
                            // 纯邀请制：填了邀请码则带上；未填则由后端判断（首用户可建企业账套）
                            b.put("code", code.isEmpty() ? "" : code);
                            o = Api.post(MainActivity.this, "/api/auth/register", b);
                        }
                        final JSONObject res = o;
                        ui.post(() -> handleAuth(res, em));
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

    /* 注册前校验邀请码 → 显示企业名 */
    private void verifyInviteCode(EditText invite, TextView fb, final boolean[] verifying) {
        final String code = text(invite).toUpperCase();
        if (code.isEmpty()) { fb.setText("请输入邀请码"); fb.setTextColor(C_AMBER); return; }
        if (verifying[0]) return;
        verifying[0] = true; fb.setText("校验中…"); fb.setTextColor(C_SUB);
        bg(() -> {
            try {
                JSONObject body = new JSONObject(); body.put("code", code);
                JSONObject r = Api.post(MainActivity.this, "/api/auth/peek-invite", body);
                ui.post(() -> {
                    verifying[0] = false;
                    fb.setText("✓ 加入「" + r.optString("workspace_name", "") + "」");
                    fb.setTextColor(C_GREEN);
                });
            } catch (Exception e) {
                ui.post(() -> { verifying[0] = false; fb.setText("✕ " + (e instanceof Api.ApiException ? e.getMessage() : "无法校验")); fb.setTextColor(C_RED); });
            }
        });
    }

    /* 登录/注册成功后的统一路由：解析账套上下文，needSetup→开账向导，否则进主界面 */
    private void handleAuth(JSONObject o, String fallbackEmail) {
        try {
            String tk = o.getString("token");
            Api.saveSession(this, tk);
            JSONObject u = o.optJSONObject("user");
            String em = u != null ? u.optString("email") : fallbackEmail;
            userEmail = em;
            // 解析账套
            long wsid = o.optLong("active_workspace_id", o.optLong("workspace_id", 0));
            JSONObject ws = o.optJSONObject("workspace");
            String wsName = ws != null ? ws.optString("name", "") : o.optString("wsName", "");
            String role = o.optString("role", "");
            boolean ns = o.optBoolean("need_setup", ws != null && "initial".equals(ws.optString("status")));
            activeWsId = wsid; activeWsName = wsName; activeRole = role; needSetup = ns;
            Api.saveWorkspace(this, wsid, wsName, role, ns);
            if (ns) { showSetup(); }
            else buildMain();
        } catch (Exception e) { toastErr(e); }
    }

    /* ================= 主界面：底部导航 ================= */
    private void buildMain() {
        ui.post(() -> {
            root.removeAllViews();
            LinearLayout col = new LinearLayout(this);
            col.setOrientation(LinearLayout.VERTICAL);
            // 顶栏：账套名（点击切换）+ 当前用户
            LinearLayout top = new LinearLayout(this);
            top.setOrientation(LinearLayout.HORIZONTAL);
            top.setGravity(Gravity.CENTER_VERTICAL);
            top.setPadding(dp(16), dp(10), dp(16), dp(10));
            top.setBackgroundColor(Color.rgb(13, 15, 19));
            View mark = markView(dp(24));
            top.addView(mark, new LinearLayout.LayoutParams(dp(24), dp(24)));
            topWsName = t(activeWsName.isEmpty() ? "我的账套" : activeWsName, 16, C_TXT, true);
            topWsName.setPadding(dp(8), 0, 0, 0);
            topWsName.setClickable(true);
            topWsName.setOnClickListener(v -> showWsSwitcher());
            top.addView(topWsName, new LinearLayout.LayoutParams(0, -2, 1));
            TextView who = t(userEmail.isEmpty() ? "我的" : shortEmail(userEmail), 12, C_SUB, false);
            who.setClickable(true);
            who.setOnClickListener(v -> switchTab(4));
            top.addView(who);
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
            refreshWsList();
            switchTab(0);
        });
    }

    /* 顶栏账套切换下拉 */
    private void showWsSwitcher() {
        final boolean[] ownerOnes = {false};
        java.util.List<String> names = new ArrayList<>();
        java.util.List<Long> ids = new ArrayList<>();
        for (JSONObject w : wsCache) { names.add(w.optString("name")); ids.add(w.optLong("id")); }
        String[] arr = names.toArray(new String[0]);
        if (arr.length == 0) { toast("暂无其他账套"); return; }
        final int[] sel = {0};
        for (int i = 0; i < ids.size(); i++) if (ids.get(i) == activeWsId) sel[0] = i;
        android.app.AlertDialog.Builder b = new android.app.AlertDialog.Builder(this);
        b.setTitle("切换账套（当前：" + activeWsName + "）");
        b.setSingleChoiceItems(arr, sel[0], (d, w) -> sel[0] = w);
        b.setPositiveButton("切换", (d, w) -> {
            long target = ids.get(sel[0]);
            if (target == activeWsId) return;
            bg(() -> {
                try {
                    JSONObject body = new JSONObject(); body.put("workspace_id", target);
                    Api.post(this, "/api/workspaces/switch", body);
                    ui.post(() -> {
                        activeWsId = target;
                        JSONObject tw = wsCache.get(sel[0]);
                        activeWsName = tw.optString("name"); activeRole = tw.optString("role", "");
                        boolean ns = "initial".equals(tw.optString("status"));
                        needSetup = ns;
                        Api.saveWorkspace(this, activeWsId, activeWsName, activeRole, ns);
                        toast("已切换到「" + activeWsName + "」");
                        if (ns) showSetup(); else { loadMe(); }
                    });
                } catch (Exception e) { ui.post(() -> toastErr(e)); }
            });
        });
        b.setNeutralButton("新建账套", (d, w) -> createWorkspaceDialog());
        b.setNegativeButton("取消", null);
        b.show();
    }

    private void createWorkspaceDialog() {
        android.app.AlertDialog.Builder b = new android.app.AlertDialog.Builder(this);
        LinearLayout lay = new LinearLayout(this);
        lay.setOrientation(LinearLayout.VERTICAL);
        lay.setPadding(dp(20), dp(16), dp(20), 0);
        EditText nm = new EditText(this); nm.setHint("账套名称（如：分店 / 新公司）");
        lay.addView(nm);
        b.setTitle("新建账套"); b.setView(lay);
        b.setNegativeButton("取消", null);
        b.setPositiveButton("创建", (d, w) -> {
            String name = nm.getText().toString().trim();
            if (name.isEmpty()) { toast("请输入账套名称"); return; }
            bg(() -> {
                try {
                    JSONObject body = new JSONObject();
                    body.put("name", name); body.put("type", "company");
                    Api.post(this, "/api/workspaces", body);
                    ui.post(() -> { toast("账套已创建"); loadMe(); });
                } catch (Exception e) { ui.post(() -> toastErr(e)); }
            });
        });
        b.show();
    }
    private String shortEmail(String e) { return e != null && e.length() > 14 ? e.substring(0, 13) + "…" : e; }

    private LinearLayout navBar() {
        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setBackgroundColor(Color.rgb(13, 15, 19));
        String[] items = {"工作台", "商品", "开单", "工单", "我的"};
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
        if (needSetup && (idx == 1 || idx == 2 || idx == 3)) { renderSetupGate(); return; } // 未开账，业务被门禁
        if (idx == 0) renderDash();
        else if (idx == 1) renderProducts();
        else if (idx == 2) renderOrder();
        else if (idx == 3) renderServiceForm();
        else renderMine();
    }

    /* 未开账提示：引导去开账 */
    private void renderSetupGate() {
        mainContent.removeAllViews();
        ScrollView sc = new ScrollView(this);
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(dp(20), dp(40), dp(20), dp(20));
        col.addView(section("账套尚未开账"));
        TextView tip = t("「" + activeWsName + "」还处于期初设置阶段，请先完成仓库、期初库存并「开账启用」，才能开始采购 / 销售等业务操作。", 13, C_SUB, false);
        tip.setLineSpacing(0, 1.4f);
        col.addView(tip, lp(dp(8)));
        TextView b = t("→ 去开账", 14, Color.WHITE, true);
        b.setGravity(Gravity.CENTER);
        b.setBackground(roundRect(12, C_RED));
        b.setPadding(dp(16), dp(12), dp(16), dp(12));
        b.setOnClickListener(v -> showSetup());
        col.addView(b, lp(dp(18)));
        sc.addView(col);
        mainContent.addView(sc, new ViewGroup.LayoutParams(-1, -1));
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
                    ops.addView(opBtn("🔧 售后工单", () -> { switchTab(3); }));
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
        double salePrice = p.optDouble("sale_price", p.optDouble("price", 0));
        int stock = p.optInt("total_qty", p.optInt("stock", 0));
        TextView pr = t(money(salePrice), 16, C_RED_HI, true);
        TextView st = t("库存 " + stock, 12, stock <= 0 ? C_RED : C_SUB, false);
        right.addView(pr); right.addView(st);
        card.addView(right);
        return card;
    }

    /* ================= 开单（销售） v3.6 真可用 ================= */
    private LinearLayout orderBody; // 明细+合计+提交区（行增删时仅重绘此区）

    private void renderOrder() {
        loading();
        bg(() -> {
            try {
                prodRows = Api.get(this, "/api/products?pageSize=500").optJSONArray("rows");
                if (prodRows == null) prodRows = Api.get(this, "/api/products").optJSONArray("rows");
                ui.post(this::buildOrderShell);
            } catch (Exception e) { ui.post(() -> toastErr(e)); }
        });
    }

    private void buildOrderShell() {
        mainContent.removeAllViews();
        ScrollView sc = new ScrollView(this);
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(dp(16), dp(14), dp(16), dp(20));
        col.addView(section("销售开单"));

        // —— 单头：网点仓（必选）、客户（可选）、备注 ——
        LinearLayout hd = card(0);
        TextView whTxt = t(selWhId == 0 ? "① 选择销售网点 / 仓库（必选）" : "① 仓库：" + selWhName, 14,
            selWhId == 0 ? C_AMBER : C_TXT, selWhId == 0);
        whTxt.setPadding(0, dp(2), 0, dp(8));
        whTxt.setOnClickListener(v -> whPicker());
        hd.addView(whTxt);
        TextView custTxt = t(selCustId == 0 ? "② 客户：散客 / 免客户（可空）" : "② 客户：" + selCustName, 13, C_SUB, false);
        custTxt.setPadding(0, dp(4), 0, dp(4));
        custTxt.setOnClickListener(v -> custPicker());
        hd.addView(custTxt);
        TextView noteTxt = t("③ 备注：" + (saleNote.isEmpty() ? "（点此填写）" : saleNote), 13, C_SUB, false);
        noteTxt.setPadding(0, dp(4), 0, dp(4));
        noteTxt.setOnClickListener(v -> noteDialog());
        hd.addView(noteTxt);
        col.addView(hd, lp(dp(10)));

        // —— 明细 + 合计 + 提交（整体可重绘）——
        orderBody = new LinearLayout(this);
        orderBody.setOrientation(LinearLayout.VERTICAL);
        col.addView(orderBody, lp(dp(10)));
        redrawOrderBody();

        sc.addView(col);
        mainContent.addView(sc, new ViewGroup.LayoutParams(-1, -1));
    }

    private void redrawOrderBody() {
        if (orderBody == null) return;
        orderBody.removeAllViews();
        if (saleLines.isEmpty()) {
            TextView em = t("明细为空，请点下方「＋ 添加商品」开单。", 13, C_DIM, false);
            em.setPadding(0, dp(10), 0, dp(4));
            orderBody.addView(em);
        } else {
            orderBody.addView(section("明细（" + saleLines.size() + "）"));
            for (int i = 0; i < saleLines.size(); i++) {
                final int idx = i;
                final JSONObject ln = saleLines.get(i);
                boolean mm = ln.optInt("mm", 0) == 1;
                double price = ln.optDouble("price", 0);
                int qty = ln.optInt("qty", 1);
                double sub = price * qty;
                LinearLayout card = card(0);
                card.setOrientation(LinearLayout.HORIZONTAL);
                card.setGravity(Gravity.CENTER_VERTICAL);
                LinearLayout left = new LinearLayout(this); left.setOrientation(LinearLayout.VERTICAL);
                TextView nm = t((mm ? "🚜 " : "") + ln.optString("name"), 14, C_TXT, true);
                TextView meta = t("¥" + new java.text.DecimalFormat("#,##0.00").format(price) + " × " + qty + "　小计 " + money(sub), 11, C_SUB, false);
                left.addView(nm); left.addView(meta);
                card.addView(left, new LinearLayout.LayoutParams(0, -2, 1));
                // 数量步进（整机固定 1 台）
                LinearLayout st = row(); st.setGravity(Gravity.CENTER_VERTICAL);
                if (!mm) {
                    st.addView(sqBtn("−", () -> lineQty(idx, -1), C_PANEL2, C_TXT));
                    TextView qn = t(String.valueOf(qty), 15, C_TXT, true);
                    qn.setGravity(Gravity.CENTER);
                    st.addView(qn, new LinearLayout.LayoutParams(dp(40), -2));
                    st.addView(sqBtn("＋", () -> lineQty(idx, 1), C_PANEL2, C_TXT));
                } else {
                    TextView qn = t("1 台", 13, C_RED_HI, true); st.addView(qn);
                }
                card.addView(st);
                TextView del = t("✕", 15, C_SUB, false);
                del.setPadding(dp(8), dp(4), dp(2), dp(4));
                del.setOnClickListener(v -> { saleLines.remove(idx); redrawOrderBody(); });
                card.addView(del);
                orderBody.addView(card, lp(dp(8)));
            }
        }
        LinearLayout addRow = row();
        addRow.addView(opBtn("＋ 添加商品", this::pickProduct));
        orderBody.addView(addRow, lp(dp(10)));

        // 合计 + 提交
        LinearLayout foot = card(0);
        double total = 0;
        for (JSONObject ln : saleLines) total += ln.optDouble("price", 0) * ln.optInt("qty", 1);
        LinearLayout totRow = row(); totRow.setGravity(Gravity.CENTER_VERTICAL);
        totRow.addView(t("合计", 15, C_TXT, true), new LinearLayout.LayoutParams(0, -2, 1));
        totRow.addView(t(money(total), 24, C_RED_HI, true));
        foot.addView(totRow);
        orderBody.addView(foot, lp(dp(10)));

        TextView submit = t("提交开单", 15, Color.WHITE, true);
        submit.setGravity(Gravity.CENTER);
        submit.setBackground(roundRect(12, C_RED));
        submit.setPadding(dp(16), dp(14), dp(16), dp(14));
        submit.setOnClickListener(v -> submitSale());
        orderBody.addView(submit, lp(dp(8)));
    }

    private TextView sqBtn(String s, Runnable r, int bg, int fg) {
        TextView b = t(s, 16, fg, true);
        b.setGravity(Gravity.CENTER);
        b.setBackground(roundRect(8, bg));
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(dp(34), dp(34));
        p.setMargins(dp(3), 0, dp(3), 0);
        b.setLayoutParams(p);
        b.setOnClickListener(v -> { if (r != null) r.run(); });
        return b;
    }

    private void lineQty(int idx, int delta) {
        JSONObject ln = saleLines.get(idx);
        int q = ln.optInt("qty", 1) + delta;
        if (q < 1) q = 1;
        try { ln.put("qty", q); } catch (Exception ignore) {}
        redrawOrderBody();
    }

    private void whPicker() {
        bg(() -> {
            try {
                JSONObject d = Api.get(this, "/api/warehouses");
                final JSONArray rows = d.optJSONArray("rows");
                ui.post(() -> {
                    if (rows == null || rows.length() == 0) { toast("暂无可销售仓库，请先在桌面版/网页新建网点"); return; }
                    String[] names = new String[rows.length()];
                    for (int i = 0; i < rows.length(); i++) names[i] = rows.optJSONObject(i).optString("name");
                    final int[] sel = {0};
                    for (int i = 0; i < rows.length(); i++) if (rows.optJSONObject(i).optLong("id") == selWhId) sel[0] = i;
                    android.app.AlertDialog.Builder b = new android.app.AlertDialog.Builder(this);
                    b.setTitle("选择销售网点");
                    b.setSingleChoiceItems(names, sel[0], (d2, w) -> sel[0] = w);
                    b.setPositiveButton("确定", (d2, w) -> {
                        JSONObject wh = rows.optJSONObject(sel[0]);
                        selWhId = wh.optLong("id"); selWhName = wh.optString("name");
                        rebuildOrderShell();
                    });
                    b.setNegativeButton("取消", null);
                    b.show();
                });
            } catch (Exception e) { ui.post(() -> toastErr(e)); }
        });
    }

    private void custPicker() {
        bg(() -> {
            try {
                JSONObject d = Api.get(this, "/api/customers");
                final JSONArray rows = d.optJSONArray("rows");
                ui.post(() -> {
                    android.app.AlertDialog.Builder b = new android.app.AlertDialog.Builder(this);
                    b.setTitle("选择客户");
                    int n = rows == null ? 0 : rows.length();
                    String[] names = new String[n + 1];
                    long[] ids = new long[n + 1];
                    names[0] = "（散客 / 不记名）"; ids[0] = 0;
                    for (int i = 0; i < n; i++) {
                        JSONObject c = rows.optJSONObject(i);
                        names[i + 1] = c.optString("name");
                        ids[i + 1] = c.optLong("id");
                    }
                    b.setItems(names, (d2, w) -> {
                        selCustId = ids[w];
                        selCustName = w == 0 ? "" : names[w];
                        rebuildOrderShell();
                    });
                    b.setNegativeButton("取消", null);
                    b.show();
                });
            } catch (Exception e) { ui.post(() -> toastErr(e)); }
        });
    }

    private void noteDialog() {
        final EditText e = input("", "选填：备注 / 收货信息等");
        e.setText(saleNote);
        android.app.AlertDialog.Builder b = new android.app.AlertDialog.Builder(this);
        b.setTitle("销售备注");
        b.setView(e);
        b.setPositiveButton("保存", (d, w) -> { saleNote = text(e); rebuildOrderShell(); });
        b.setNegativeButton("取消", null);
        b.show();
    }

    private void rebuildOrderShell() {
        // 仅整页重绘（单头或明细变化后统一刷新），保留已选 prodRows
        if (prodRows == null) { renderOrder(); return; }
        ui.post(this::buildOrderShell);
    }

    private void pickProduct() {
        if (prodRows == null || prodRows.length() == 0) { toast("暂无商品，请先在商品页新增"); return; }
        int n = prodRows.length();
        final String[] names = new String[n];
        final long[] ids = new long[n];
        final double[] prices = new double[n];
        final int[] mms = new int[n];
        final int[] stocks = new int[n];
        for (int i = 0; i < n; i++) {
            JSONObject p = prodRows.optJSONObject(i);
            ids[i] = p.optLong("id");
            names[i] = p.optString("name");
            prices[i] = p.optDouble("sale_price", p.optDouble("price", 0));
            mms[i] = p.optInt("machine_model_id", 0) > 0 ? 1 : 0;
            stocks[i] = p.optInt("total_qty", p.optInt("stock", 0));
        }
        android.app.AlertDialog.Builder b = new android.app.AlertDialog.Builder(this);
        b.setTitle("添加商品（整机=台 / 配件=个）");
        String[] items = new String[n];
        for (int i = 0; i < n; i++) {
            items[i] = names[i] + "\n  ¥" + new java.text.DecimalFormat("#,##0.00").format(prices[i])
                + "　库存 " + stocks[i] + (mms[i] == 1 ? " 台" : " 个");
        }
        b.setItems(items, (d2, w) -> {
            final long pid = ids[w];
            // 已存在则 +1
            for (JSONObject ln : saleLines) {
                if (ln.optLong("id") == pid && ln.optInt("mm") == mms[w]) {
                    if (mms[w] == 1) { toast("该整机商品每单按 1 台开单"); return; }
                    try { ln.put("qty", ln.optInt("qty", 1) + 1); } catch (Exception ignore) {}
                    redrawOrderBody();
                    return;
                }
            }
            JSONObject ln = new JSONObject();
            try {
                ln.put("id", pid); ln.put("name", names[w]); ln.put("price", prices[w]);
                ln.put("qty", 1); ln.put("mm", mms[w]);
            } catch (Exception ignore) {}
            saleLines.add(ln);
            redrawOrderBody();
        });
        b.setNegativeButton("取消", null);
        b.show();
    }

    private void submitSale() {
        if (selWhId == 0) { toast("请先选择销售网点 / 仓库"); return; }
        if (saleLines.isEmpty()) { toast("明细为空，请先添加商品"); return; }
        hideKb(orderBody == null ? root : orderBody);
        // 提交中禁用：用全局 loading 反馈
        loading();
        bg(() -> {
            try {
                JSONObject head = new JSONObject();
                head.put("warehouse_id", selWhId);
                if (selCustId != 0) head.put("customer_id", selCustId);
                if (!saleNote.isEmpty()) head.put("note", saleNote);
                org.json.JSONArray items = new org.json.JSONArray();
                for (JSONObject ln : saleLines) {
                    JSONObject it = new JSONObject();
                    it.put("product_id", ln.optLong("id"));
                    it.put("qty", ln.optInt("qty", 1));
                    it.put("price", ln.optDouble("price", 0));
                    items.put(it);
                }
                head.put("items", items);
                JSONObject r = Api.post(this, "/api/sales", head);
                long sid = r.optLong("id");
                if (sid == 0) throw new Api.ApiException("开单失败");
                JSONObject cf = Api.postNoBody(this, "/api/sales/" + sid + "/confirm");
                if (cf.has("error") && !cf.optBoolean("ok", false)) throw new Api.ApiException(cf.optString("error", "确认失败"));
                ui.post(() -> {
                    toast("开单成功（单号 #" + sid + "）");
                    // 清空草稿
                    selWhId = 0; selWhName = ""; selCustId = 0; selCustName = ""; saleNote = "";
                    saleLines.clear(); prodRows = null;
                    switchTab(0);
                });
            } catch (Exception e) { ui.post(() -> { toastErr(e); renderOrder(); }); }
        });
    }

    /* ================= 售后工单填报 v3.7 ================= */
    private EditText svcFaultEt, svcLaborEt, svcNoteEt;

    private void renderServiceForm() {
        mainContent.removeAllViews();
        ScrollView sc = new ScrollView(this);
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(dp(16), dp(14), dp(16), dp(20));
        col.addView(section("🔧 售后工单（报修）"));

        // —— 单头：领料网点（必选）/ 客户 / 设备机 ——
        LinearLayout hd = card(0);
        TextView whTxt = t(svcWhId == 0 ? "① 领料网点 / 仓库（必选）" : "① 领料网点：" + svcWhName, 14,
            svcWhId == 0 ? C_AMBER : C_TXT, svcWhId == 0);
        whTxt.setPadding(0, dp(2), 0, dp(6));
        whTxt.setOnClickListener(v -> svcWhPicker());
        hd.addView(whTxt);
        TextView custTxt = t(svcCustId == 0 ? "② 客户：散客 / 不记名（可空）" : "② 客户：" + svcCustName, 13, C_SUB, false);
        custTxt.setPadding(0, dp(4), 0, dp(2));
        custTxt.setOnClickListener(v -> svcCustPicker());
        hd.addView(custTxt);
        TextView machTxt = t(svcMachId == 0 ? "③ 设备 / 机号（可空）" : "③ 设备：" + svcMachLabel, 13, C_SUB, false);
        machTxt.setPadding(0, dp(4), 0, dp(2));
        machTxt.setOnClickListener(v -> svcMachPicker());
        hd.addView(machTxt);
        col.addView(hd, lp(dp(10)));

        // 故障描述（多行）
        LinearLayout fd = card(0);
        fd.addView(t("④ 故障 / 服务内容", 13, C_SUB, true));
        svcFaultEt = new EditText(this);
        svcFaultEt.setHint("如：整车无法启动 / 换液压滤芯 / 例行保养…");
        svcFaultEt.setText(svcFault);
        svcFaultEt.setTextColor(C_TXT); svcFaultEt.setHintTextColor(C_DIM);
        svcFaultEt.setBackground(roundRect(10, C_PANEL2));
        svcFaultEt.setPadding(dp(14), dp(10), dp(14), dp(10));
        svcFaultEt.setMinLines(2); svcFaultEt.setGravity(Gravity.TOP);
        fd.addView(svcFaultEt, lp(dp(8)));
        // 工时费 + 备注
        LinearLayout rr = row();
        EditText lb = new EditText(this);
        lb.setHint("工时费(元)"); lb.setText(svcLabor > 0 ? String.valueOf(svcLabor) : "");
        lb.setInputType(0x2002); lb.setTextColor(C_TXT); lb.setHintTextColor(C_DIM);
        lb.setBackground(roundRect(10, C_PANEL2)); lb.setPadding(dp(14), dp(11), dp(14), dp(11));
        rr.addView(lb, new LinearLayout.LayoutParams(dp(120), -2));
        svcNoteEt = new EditText(this);
        svcNoteEt.setHint("备注"); svcNoteEt.setText(svcNote);
        svcNoteEt.setTextColor(C_TXT); svcNoteEt.setHintTextColor(C_DIM);
        svcNoteEt.setBackground(roundRect(10, C_PANEL2)); svcNoteEt.setPadding(dp(12), dp(11), dp(12), dp(11));
        LinearLayout.LayoutParams lpN = new LinearLayout.LayoutParams(0, -2, 1); lpN.leftMargin = dp(8);
        rr.addView(svcNoteEt, lpN);
        fd.addView(rr, lp(dp(8)));
        svcLaborEt = lb;
        col.addView(fd, lp(dp(10)));

        // 领料配件 + 合计 + 提交（可整区重绘）
        svcBody = new LinearLayout(this);
        svcBody.setOrientation(LinearLayout.VERTICAL);
        col.addView(svcBody, lp(dp(10)));
        redrawServiceBody();

        sc.addView(col);
        mainContent.addView(sc, new ViewGroup.LayoutParams(-1, -1));
    }

    private double svcLaborVal() {
        try {
            return svcLaborEt != null && svcLaborEt.getText().length() > 0
                ? Double.parseDouble(svcLaborEt.getText().toString()) : 0;
        } catch (Exception e) { return 0; }
    }

    private void redrawServiceBody() {
        if (svcBody == null) return;
        svcBody.removeAllViews();
        svcBody.addView(section("领料配件明细" + (svcLines.isEmpty() ? "" : "（" + svcLines.size() + "）")));
        if (svcLines.isEmpty()) {
            TextView em = t("尚无领料配件。维修用到配件时点下方「＋ 加配件」登记，将从此工单的领料网点出库。", 12, C_DIM, false);
            em.setPadding(0, dp(4), 0, dp(6));
            svcBody.addView(em);
        } else {
            for (int i = 0; i < svcLines.size(); i++) {
                final int idx = i;
                JSONObject ln = svcLines.get(i);
                double price = ln.optDouble("price", 0);
                int qty = ln.optInt("qty", 1);
                LinearLayout card = card(0);
                card.setOrientation(LinearLayout.HORIZONTAL);
                card.setGravity(Gravity.CENTER_VERTICAL);
                LinearLayout left = new LinearLayout(this); left.setOrientation(LinearLayout.VERTICAL);
                left.addView(t(ln.optString("name"), 13, C_TXT, true));
                left.addView(t("¥" + new java.text.DecimalFormat("#,##0.00").format(price) + " × " + qty, 11, C_SUB, false));
                card.addView(left, new LinearLayout.LayoutParams(0, -2, 1));
                LinearLayout st = row(); st.setGravity(Gravity.CENTER_VERTICAL);
                st.addView(sqBtn("−", () -> svcLineQty(idx, -1), C_PANEL2, C_TXT));
                TextView qn = t(String.valueOf(qty), 14, C_TXT, true);
                qn.setGravity(Gravity.CENTER);
                st.addView(qn, new LinearLayout.LayoutParams(dp(38), -2));
                st.addView(sqBtn("＋", () -> svcLineQty(idx, 1), C_PANEL2, C_TXT));
                card.addView(st);
                TextView del = t("✕", 15, C_SUB, false);
                del.setPadding(dp(8), dp(4), dp(2), dp(4));
                del.setOnClickListener(v -> { svcLines.remove(idx); redrawServiceBody(); });
                card.addView(del);
                svcBody.addView(card, lp(dp(6)));
            }
        }
        TextView addB = opBtn("＋ 加配件", this::svcPickPart);
        svcBody.addView(addB, lp(dp(8)));

        // 合计：配件额 + 工时费
        double parts = 0;
        for (JSONObject ln : svcLines) parts += ln.optDouble("price", 0) * ln.optInt("qty", 1);
        double labor = svcLaborVal();
        double total = parts + labor;
        LinearLayout foot = card(0);
        foot.addView(t("配件 " + money(parts) + "　＋　工时 " + money(labor), 13, C_SUB, false), lp(dp(2)));
        LinearLayout tr = row(); tr.setGravity(Gravity.CENTER_VERTICAL);
        tr.addView(t("工单合计", 15, C_TXT, true), new LinearLayout.LayoutParams(0, -2, 1));
        tr.addView(t(money(total), 22, C_RED_HI, true));
        foot.addView(tr, lp(dp(6)));
        svcBody.addView(foot, lp(dp(10)));

        TextView submit = t("保存报修工单", 15, Color.WHITE, true);
        submit.setGravity(Gravity.CENTER);
        submit.setBackground(roundRect(12, C_RED));
        submit.setPadding(dp(16), dp(14), dp(16), dp(14));
        submit.setOnClickListener(v -> submitService());
        svcBody.addView(submit, lp(dp(8)));
        svcBody.addView(t("提交后为「待处理」草稿单；领料出库 / 派工 / 结算收款请在网页端完成。", 10.5f, C_DIM, false), lp(dp(6)));
    }

    private void svcLineQty(int idx, int delta) {
        JSONObject ln = svcLines.get(idx);
        int q = ln.optInt("qty", 1) + delta;
        if (q < 1) q = 1;
        try { ln.put("qty", q); } catch (Exception ignore) {}
        redrawServiceBody();
    }

    private void svcWhPicker() {
        bg(() -> {
            try {
                JSONObject d = Api.get(this, "/api/warehouses");
                final JSONArray rows = d.optJSONArray("rows");
                ui.post(() -> {
                    if (rows == null || rows.length() == 0) { toast("暂无网点/仓库，请先在网页端新建"); return; }
                    String[] names = new String[rows.length()];
                    for (int i = 0; i < rows.length(); i++) names[i] = rows.optJSONObject(i).optString("name");
                    final int[] sel = {0};
                    for (int i = 0; i < rows.length(); i++) if (rows.optJSONObject(i).optLong("id") == svcWhId) sel[0] = i;
                    android.app.AlertDialog.Builder b = new android.app.AlertDialog.Builder(this);
                    b.setTitle("领料网点 / 仓库");
                    b.setSingleChoiceItems(names, sel[0], (d2, w) -> sel[0] = w);
                    b.setPositiveButton("确定", (d2, w) -> {
                        JSONObject wh = rows.optJSONObject(sel[0]);
                        svcWhId = wh.optLong("id"); svcWhName = wh.optString("name");
                        renderServiceForm();
                    });
                    b.setNegativeButton("取消", null);
                    b.show();
                });
            } catch (Exception e) { ui.post(() -> toastErr(e)); }
        });
    }

    private void svcCustPicker() {
        bg(() -> {
            try {
                JSONObject d = Api.get(this, "/api/customers");
                final JSONArray rows = d.optJSONArray("rows");
                ui.post(() -> {
                    int n = rows == null ? 0 : rows.length();
                    String[] names = new String[n + 1];
                    long[] ids = new long[n + 1];
                    names[0] = "（散客 / 不记名）"; ids[0] = 0;
                    for (int i = 0; i < n; i++) {
                        JSONObject c = rows.optJSONObject(i);
                        names[i + 1] = c.optString("name"); ids[i + 1] = c.optLong("id");
                    }
                    android.app.AlertDialog.Builder b = new android.app.AlertDialog.Builder(this);
                    b.setTitle("客户");
                    b.setItems(names, (d2, w) -> { svcCustId = ids[w]; svcCustName = w == 0 ? "" : names[w]; svcMachId = 0; svcMachLabel = ""; renderServiceForm(); });
                    b.setNegativeButton("取消", null);
                    b.show();
                });
            } catch (Exception e) { ui.post(() -> toastErr(e)); }
        });
    }

    private void svcMachPicker() {
        bg(() -> {
            try {
                JSONObject d = Api.get(this, "/api/machines?pageSize=200");
                final JSONArray rows = d.optJSONArray("rows");
                ui.post(() -> {
                    int n = rows == null ? 0 : rows.length();
                    String[] items = new String[n];
                    long[] ids = new long[n];
                    for (int i = 0; i < n; i++) {
                        JSONObject mc = rows.optJSONObject(i);
                        String no = mc.optString("machine_no");
                        String mdl = mc.optString("model_name", mc.optString("model_id", ""));
                        ids[i] = mc.optLong("id");
                        items[i] = (no.isEmpty() ? ("#"+mc.optLong("id")) : no) + (mdl.isEmpty() ? "" : " · " + mdl) + "（" + mc.optString("status", "") + "）";
                    }
                    if (n == 0) { toast("暂无整机档案"); return; }
                    android.app.AlertDialog.Builder b = new android.app.AlertDialog.Builder(this);
                    b.setTitle("选择设备 / 整机");
                    b.setItems(items, (d2, w) -> { svcMachId = ids[w]; svcMachLabel = items[w]; renderServiceForm(); });
                    b.setNegativeButton("取消", null);
                    b.show();
                });
            } catch (Exception e) { ui.post(() -> { /* 机器可空，静默 */ }); }
        });
    }

    private void svcPickPart() {
        bg(() -> {
            try {
                JSONArray rows;
                if (prodRows != null) rows = prodRows;
                else { rows = Api.get(this, "/api/products?pageSize=500").optJSONArray("rows"); prodRows = rows; }
                if (rows == null || rows.length() == 0) { toast("暂无配件，请先在商品页新增"); return; }
                int n = rows.length();
                final String[] items = new String[n];
                final long[] ids = new long[n];
                final double[] prices = new double[n];
                final int[] mm = new int[n];
                for (int i = 0; i < n; i++) {
                    JSONObject p = rows.optJSONObject(i);
                    ids[i] = p.optLong("id");
                    prices[i] = p.optDouble("sale_price", p.optDouble("price", 0));
                    mm[i] = p.optInt("machine_model_id", 0) > 0 ? 1 : 0;
                    items[i] = p.optString("name") + "　¥" + new java.text.DecimalFormat("#,##0.00").format(prices[i]);
                }
                android.app.AlertDialog.Builder b = new android.app.AlertDialog.Builder(this);
                b.setTitle("选择领料配件");
                b.setItems(items, (d2, w) -> {
                    final long pid = ids[w];
                    if (mm[w] == 1) { toast("整机商品不走工单领料"); return; }
                    for (JSONObject ln : svcLines) {
                        if (ln.optLong("id") == pid) {
                            try { ln.put("qty", ln.optInt("qty", 1) + 1); } catch (Exception ignore) {}
                            redrawServiceBody(); return;
                        }
                    }
                    JSONObject ln = new JSONObject();
                    try { ln.put("id", pid); ln.put("name", items[w].split("　")[0]); ln.put("price", prices[w]); ln.put("qty", 1); } catch (Exception ignore) {}
                    svcLines.add(ln);
                    redrawServiceBody();
                });
                b.setNegativeButton("取消", null);
                b.show();
            } catch (Exception e) { ui.post(() -> toastErr(e)); }
        });
    }

    private void submitService() {
        if (svcWhId == 0) { toast("请先选择领料网点 / 仓库"); return; }
        svcFault = text(svcFaultEt);
        if (svcFault.isEmpty()) { toast("请填写故障 / 服务内容"); return; }
        svcLabor = svcLaborVal();
        svcNote = text(svcNoteEt);
        loading();
        bg(() -> {
            try {
                JSONObject head = new JSONObject();
                head.put("warehouse_id", svcWhId);
                if (svcCustId != 0) head.put("customer_id", svcCustId);
                if (svcMachId != 0) head.put("machine_id", svcMachId);
                head.put("fault_desc", svcFault);
                head.put("labor_fee", svcLabor);
                if (!svcNote.isEmpty()) head.put("note", svcNote);
                org.json.JSONArray items = new org.json.JSONArray();
                for (JSONObject ln : svcLines) {
                    JSONObject it = new JSONObject();
                    it.put("product_id", ln.optLong("id"));
                    it.put("qty", ln.optInt("qty", 1));
                    items.put(it);
                }
                head.put("items", items);
                JSONObject r = Api.post(this, "/api/service-orders", head);
                String code = r.optString("code", "");
                ui.post(() -> {
                    toast("工单已保存" + (code.isEmpty() ? "" : "　#" + code));
                    svcWhId = 0; svcWhName = ""; svcCustId = 0; svcCustName = "";
                    svcMachId = 0; svcMachLabel = ""; svcFault = ""; svcNote = ""; svcLabor = 0;
                    svcLines.clear();
                    switchTab(0);
                });
            } catch (Exception e) { ui.post(() -> { toastErr(e); renderServiceForm(); }); }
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
        out.setOnClickListener(v -> logout(true));
        col.addView(out, lp(dp(12)));
        TextView about = t("小莓进销存 v1.1\nSaaS 多账套 · 纯邀请制 · 网页/手机同步", 12, C_DIM, false);
        about.setGravity(Gravity.CENTER);
        about.setPadding(0, dp(30), 0, 0);
        col.addView(about);
        sc.addView(col);
        mainContent.addView(sc, new ViewGroup.LayoutParams(-1, -1));
    }

    /* 登出：静默清本地会话并回登录页（会尝试使服务端会话失效） */
    private void logout(boolean silent) {
        bg(() -> {
            try { Api.postNoBody(MainActivity.this, "/api/auth/logout"); } catch (Exception e) { /* 忽略 */ }
            Api.clearSession(this); Api.clearWorkspace(this);
            needSetup = false;
        });
        ui.post(() -> { toast(silent ? "已退出登录" : ""); showLogin(); });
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
                    body.put("sale_price", pr.getText().length() == 0 ? 0 : Double.parseDouble(pr.getText().toString()));
                    Api.post(this, "/api/products", body);
                    ui.post(() -> { toast("已创建"); renderProducts(); });
                } catch (Exception e) { ui.post(() -> toastErr(e)); }
            });
        });
        b.show();
    }

    /* ================= 商务线条 Logo（自定义 View：暗底+红菱形+白结存折线+勾） ================= */
    private View markView(final int px) {
        return new android.view.View(this) {
            @Override protected void onDraw(android.graphics.Canvas c) {
                float s = getWidth();
                float pad = s * 0.10f;
                android.graphics.Paint bg = new android.graphics.Paint();
                bg.setColor(Color.rgb(10, 11, 14)); bg.setAntiAlias(true);
                float r = s * 0.22f;
                android.graphics.RectF b = new android.graphics.RectF(0, 0, s, s);
                c.drawRoundRect(b, r, r, bg);
                // 红描边菱形（4 顶点）
                android.graphics.Paint line = new android.graphics.Paint();
                line.setStyle(android.graphics.Paint.Style.STROKE);
                line.setAntiAlias(true); line.setStrokeWidth(Math.max(1f, s * 0.055f));
                line.setStrokeCap(android.graphics.Paint.Cap.ROUND);
                line.setStrokeJoin(android.graphics.Paint.Join.ROUND);
                line.setColor(Color.rgb(229, 0, 43));
                float cx = s / 2f, cy = s / 2f;
                float d = s * 0.62f; // 菱形对角半径
                float tx = cx, ty = cy - d, rx = cx + d, ry = cy, bx = cx, by = cy + d, lx = cx - d, ly = cy;
                android.graphics.Path dia = new android.graphics.Path();
                dia.moveTo(tx, ty); dia.lineTo(rx, ry); dia.lineTo(bx, by); dia.lineTo(lx, ly); dia.close();
                c.drawPath(dia, line);
                // 白色递增结存折线（进→销→存，右-上-右-上 4 台阶），顶点落在菱形内部偏下
                android.graphics.Paint w = new android.graphics.Paint();
                w.setStyle(android.graphics.Paint.Style.STROKE);
                w.setAntiAlias(true); w.setStrokeWidth(Math.max(1.2f, s * 0.07f));
                w.setStrokeCap(android.graphics.Paint.Cap.ROUND); w.setStrokeJoin(android.graphics.Paint.Join.ROUND);
                w.setColor(Color.WHITE);
                // 归一：菱形内部可用范围计算 —— 在 sx*~0.36 到 0.64 之间做 3 段台阶
                float x0 = s * 0.30f, x1 = s * 0.40f, x2 = s * 0.50f, x3 = s * 0.60f, x4 = s * 0.68f;
                float yB = cy + d * 0.55f;   // 起点基线（菱形内底部附近）
                float y0 = yB, y1 = y0 - s*0.12f, y2 = y1, y3 = y2 - s*0.12f, y4 = y3;
                android.graphics.Path step = new android.graphics.Path();
                step.moveTo(x0, y0);
                step.lineTo(x1, y0); step.lineTo(x1, y1);
                step.lineTo(x2, y1); step.lineTo(x2, y2);
                step.lineTo(x3, y2); step.lineTo(x3, y3);
                step.lineTo(x4, y3); step.lineTo(x4, y4); // 上升横勾
                c.drawPath(step, w);
                // 顶部增长斜钩（check 的右上扬起）
                android.graphics.Paint hook = new android.graphics.Paint();
                hook.setStyle(android.graphics.Paint.Style.STROKE);
                hook.setAntiAlias(true); hook.setStrokeWidth(Math.max(1.2f, s * 0.07f));
                hook.setStrokeCap(android.graphics.Paint.Cap.ROUND);
                hook.setColor(Color.WHITE);
                float hy0 = cy - d * 0.34f, hx0 = cx - d * 0.14f, hx1 = cx + d * 0.06f, hy1 = cy - d * 0.58f;
                c.drawLine(hx0, hy0, hx1, hy1, hook);
            }
        };
    }

    /* ================= 期初建账 / 开账向导 ================= */
    private void showSetup() {
        ui.post(() -> {
            if (needSetup) { } // needSetup 保持 true，顶部导航业务被门禁
            root.removeAllViews();
            LinearLayout col = new LinearLayout(this);
            col.setOrientation(LinearLayout.VERTICAL);
            col.setBackgroundColor(C_BG);
            // 顶部
            LinearLayout top = new LinearLayout(this);
            top.setOrientation(LinearLayout.HORIZONTAL);
            top.setGravity(Gravity.CENTER_VERTICAL);
            top.setPadding(dp(16), dp(12), dp(16), dp(12));
            top.setBackgroundColor(Color.rgb(13, 15, 19));
            TextView ttl = t("「" + activeWsName + "」开账引导", 16, C_TXT, true);
            top.addView(ttl, new LinearLayout.LayoutParams(0, -2, 1));
            TextView skip = t("退出", 13, C_SUB, false);
            skip.setPadding(dp(10), dp(6), dp(4), dp(6));
            skip.setOnClickListener(v -> logout(true));
            top.addView(skip);
            col.addView(top);

            ScrollView sc = new ScrollView(this);
            LinearLayout body = new LinearLayout(this);
            body.setOrientation(LinearLayout.VERTICAL);
            body.setPadding(dp(18), dp(16), dp(18), dp(24));

            // 步骤指示
            TextView stepT = t("第 1 步 / 4 · 建立仓库", 14, C_RED_HI, true);
            body.addView(stepT, lp(dp(4)));
            TextView stepD = t("开账前需至少一个仓库（门店 / 总仓）。仓库用于归集进销存库存。", 12, C_SUB, false);
            stepD.setLineSpacing(0, 1.4f);
            body.addView(stepD, lp(dp(6)));

            // 仓库列表 + 新增
            final LinearLayout whBox = new LinearLayout(this);
            whBox.setOrientation(LinearLayout.VERTICAL);
            body.addView(whBox, lp(dp(10)));
            LinearLayout addRow = row();
            EditText whName = input("仓库名称", "如：总仓 / 一号库");
            LinearLayout.LayoutParams inp = new LinearLayout.LayoutParams(0, -2, 1);
            addRow.addView(whName, inp);
            TextView addWh = t("＋ 新增", 13, Color.WHITE, true);
            addWh.setGravity(Gravity.CENTER);
            addWh.setBackground(roundRect(10, C_RED));
            addWh.setPadding(dp(16), dp(11), dp(16), dp(11));
            final EditText fWh = whName;
            addWh.setOnClickListener(v -> {
                String nm = text(fWh);
                if (nm.isEmpty()) { toast("请输入仓库名"); return; }
                bg(() -> {
                    try {
                        JSONObject b = new JSONObject(); b.put("name", nm);
                        Api.post(this, "/api/warehouses", b);
                        ui.post(() -> { fWh.setText(""); toast("仓库已建"); loadSetupWarehouses(whBox); });
                    } catch (Exception e) { ui.post(() -> toastErr(e)); }
                });
            });
            addRow.addView(addWh, lp0(8));
            body.addView(addRow, lp(dp(4)));

            // 下一步(建商品) / 直接开账
            TextView next = t("下一步：建立商品档案 →", 14, Color.WHITE, true);
            next.setGravity(Gravity.CENTER);
            next.setBackground(roundRect(12, C_RED));
            next.setPadding(dp(16), dp(13), dp(16), dp(13));
            next.setOnClickListener(v -> showSetupStep2());
            body.addView(next, lp(dp(18)));
            TextView direct = t("跳过，直接开账启用（可稍后补录商品/期初库存）", 13, C_SUB, false);
            direct.setGravity(Gravity.CENTER);
            direct.setPadding(0, dp(8), 0, 0);
            direct.setOnClickListener(v -> confirmOpen());
            body.addView(direct, lp(dp(6)));

            sc.addView(body);
            col.addView(sc, new LinearLayout.LayoutParams(-1, 0, 1));
            root.addView(col, new ViewGroup.LayoutParams(-1, -1));
            loadSetupWarehouses(whBox);
        });
    }

    private LinearLayout.LayoutParams lp0(int left) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(-2, -2);
        if (left > 0) p.leftMargin = dp(left);
        return p;
    }
    private void loadSetupWarehouses(final LinearLayout box) {
        bg(() -> {
            try {
                JSONObject o = Api.get(this, "/api/warehouses");
                final JSONArray rows = o.optJSONArray("rows");
                ui.post(() -> {
                    box.removeAllViews();
                    if (rows == null || rows.length() == 0) {
                        box.addView(t("（暂无仓库，请新建）", 12, C_DIM, false));
                        return;
                    }
                    for (int i = 0; i < rows.length(); i++) {
                        JSONObject r = rows.optJSONObject(i);
                        TextView tv = t("✓ " + r.optString("name") + (r.optString("location", "").isEmpty() ? "" : " · " + r.optString("location")), 13, C_GREEN, false);
                        tv.setPadding(dp(4), dp(4), 0, dp(4));
                        box.addView(tv);
                    }
                });
            } catch (Exception e) { /* 静默 */ }
        });
    }

    /* 第 2 步：可选建商品（快速录入名+售价），然后可直接开账 */
    private void showSetupStep2() {
        ui.post(() -> {
            root.removeAllViews();
            LinearLayout col = new LinearLayout(this);
            col.setOrientation(LinearLayout.VERTICAL);
            col.setBackgroundColor(C_BG);
            LinearLayout top = new LinearLayout(this);
            top.setOrientation(LinearLayout.HORIZONTAL);
            top.setGravity(Gravity.CENTER_VERTICAL);
            top.setPadding(dp(16), dp(12), dp(16), dp(12));
            top.setBackgroundColor(Color.rgb(13, 15, 19));
            TextView ttl = t("「" + activeWsName + "」开账 · 建商品", 16, C_TXT, true);
            top.addView(ttl, new LinearLayout.LayoutParams(0, -2, 1));
            TextView skip = t("退出", 13, C_SUB, false);
            skip.setPadding(dp(10), dp(6), dp(4), dp(6));
            skip.setOnClickListener(v -> logout(true));
            top.addView(skip);
            col.addView(top);

            ScrollView sc = new ScrollView(this);
            LinearLayout body = new LinearLayout(this);
            body.setOrientation(LinearLayout.VERTICAL);
            body.setPadding(dp(18), dp(16), dp(18), dp(24));
            body.addView(t("第 2 步 / 4 · 商品档案（可选）", 14, C_RED_HI, true), lp(dp(4)));
            body.addView(t("录入将上架销售的货品（可稍后在「商品」页补全）。", 12, C_SUB, false), lp(dp(6)));

            // 已添加商品清单（内存暂存，开账时一并提交）
            final List<JSONObject> pend = new ArrayList<>();
            final LinearLayout plist = new LinearLayout(this);
            plist.setOrientation(LinearLayout.VERTICAL);
            body.addView(plist, lp(dp(8)));
            final Runnable redrawList = () -> {
                plist.removeAllViews();
                for (JSONObject pj : pend) {
                    TextView tv = t("✓ " + pj.optString("name") + "  ¥" + pj.optDouble("sale_price", 0), 13, C_GREEN, false);
                    tv.setPadding(dp(4), dp(4), 0, dp(4));
                    plist.addView(tv);
                }
            };

            // 名 + 售价 + 添加按钮
            LinearLayout r = row();
            EditText nm = input("商品名", "可乐 330ml");
            EditText pv = input("售价", "3.5"); pv.setInputType(0x2002);
            r.addView(nm, new LinearLayout.LayoutParams(0, -2, 1));
            LinearLayout.LayoutParams pvp = new LinearLayout.LayoutParams(dp(86), -2);
            pvp.leftMargin = dp(8);
            r.addView(pv, pvp);
            TextView add = t("添加", 13, Color.WHITE, true);
            add.setGravity(Gravity.CENTER);
            add.setBackground(roundRect(10, C_RED));
            add.setPadding(dp(16), dp(11), dp(16), dp(11));
            LinearLayout.LayoutParams addp = new LinearLayout.LayoutParams(-2, -2);
            addp.leftMargin = dp(8);
            r.addView(add, addp);
            body.addView(r, lp(dp(6)));

            add.setOnClickListener(v -> {
                String nmS = text(nm);
                if (nmS.isEmpty()) { toast("请输入商品名"); return; }
                try {
                    JSONObject pj = new JSONObject();
                    pj.put("name", nmS);
                    pj.put("sale_price", pv.getText().length() == 0 ? 0 : Double.parseDouble(pv.getText().toString()));
                    pend.add(pj);
                    nm.setText(""); pv.setText("");
                    redrawList.run();
                    toast("已添加，可继续或进入下一步");
                } catch (Exception ex) { toast("售价需为数字"); }
            });

            TextView back = t("← 上一步（仓库）", 13, C_RED_HI, false);
            back.setPadding(0, dp(10), 0, 0);
            back.setOnClickListener(v -> showSetup());
            body.addView(back, lp(dp(10)));

            TextView next = t("提交商品并开账启用 →", 14, Color.WHITE, true);
            next.setGravity(Gravity.CENTER);
            next.setBackground(roundRect(12, C_RED));
            next.setPadding(dp(16), dp(13), dp(16), dp(13));
            final List<JSONObject> fp = pend;
            next.setOnClickListener(v -> {
                bg(() -> {
                    try {
                        for (JSONObject pj : fp) Api.post(this, "/api/products", pj);
                    } catch (Exception e) { /* 单个失败不阻塞开账 */ }
                    ui.post(() -> confirmOpen());
                });
            });
            body.addView(next, lp(dp(14)));
            TextView hint = t("期初库存可在开账后通过「库存 / 期初录入」补录。", 11, C_DIM, false);
            hint.setGravity(Gravity.CENTER);
            body.addView(hint, lp(dp(4)));
            sc.addView(body);
            col.addView(sc, new LinearLayout.LayoutParams(-1, 0, 1));
            root.addView(col, new ViewGroup.LayoutParams(-1, -1));
        });
    }

    /* 开账：校验至少 1 仓库后 POST /api/workspaces/:id/open */
    private void confirmOpen() {
        ui.post(() -> {
            android.app.AlertDialog.Builder b = new android.app.AlertDialog.Builder(this);
            b.setTitle("确认开账");
            b.setMessage("开账后将锁定期初设置，正式进入日常经营（采购/销售/库存）。确认启用「" + activeWsName + "」？");
            b.setNegativeButton("再想想", null);
            b.setPositiveButton("确认开账", (d, w) -> {
                bg(() -> {
                    try {
                        Api.post(this, "/api/workspaces/" + activeWsId + "/open", new JSONObject());
                        ui.post(() -> { needSetup = false; toast("🎉 开账成功，开始经营！"); buildMain(); });
                    } catch (Exception e) { ui.post(() -> toastErr(e)); }
                });
            });
            b.show();
        });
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
