package com.xiaomei.erp;

import android.app.Activity;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.animation.DecelerateInterpolator;
import android.view.Menu;
import android.view.MenuItem;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout;

import com.google.android.material.bottomnavigation.BottomNavigationView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.function.Consumer;

/**
 * 小莓ERP系统 · 应用外壳（v1.7.0 全量 UI 重构）
 *
 * 职责：主题装配、顶栏与悬浮底部导航、路由栈、下拉刷新、浮层（底部抽屉）、账号与账套上下文。
 * 业务页面全部拆到 Screen*.java，本类不掺杂任何业务规则。
 *
 * 视觉要点：
 *   · 悬浮胶囊底部导航（中间「开单」为凸起主色圆钮）
 *   · 顶栏随滚动收起阴影、账套选择器 + 预警铃铛 + 换肤入口
 *   · 页面切换带淡入上浮过渡；所有卡片带描边界定，深浅主题同源
 */
public class MainActivity extends AppCompatActivity {

    // ==================== 主题与组件 ====================
    public XTheme th;
    public Kit k;

    // ==================== 会话 / 账套上下文 ====================
    public String userEmail = "";
    public long activeWsId = 0;
    public String activeWsName = "";
    public String activeRole = "";
    public boolean needSetup = false;
    public final List<JSONObject> wsCache = new ArrayList<>();
    /** 启用模块（来自 /api/settings/modules）；featuresAll=true 表示未做限制 */
    public boolean featuresAll = true;
    public final List<String> features = new ArrayList<>();
    /** 顶栏预警计数（低库存 + 临期批次 + 在修工单） */
    public int alertCount = 0;
    public String industry = "";

    /**
     * 销售开单草稿：挂在 Activity 上而不是页面实例上，
     * 这样切到别的 Tab 再回来，未提交的单据与明细都还在 —— 现场边点货边开单不会被误清。
     */
    public static class OrderDraft {
        public long whId = 0; public String whName = "";
        public long custId = 0; public String custName = "";
        public String note = "";
        public String signPath = "";   // v1.15.0 签字 PNG 私有路径
        public String signB64 = "";    // v1.15.0 签字 base64（附单据）
        /**
         * v3.111 当前客户的开单价目（key=product_id）：客户档案档价 + 客户专属价覆盖。
         * 后端 createSale 不会自动套客户价，端上不带价就会按默认售价开出错价单。
         * 与 Web onPartyChange 同源；custPriceFor 记录这份价目属于哪个客户，0=散客/未加载。
         */
        public final Map<Long, Double> custPrice = new HashMap<>();
        public long custPriceFor = 0;
        public final List<JSONObject> lines = new ArrayList<>();
        public void clear() { whId = 0; whName = ""; custId = 0; custName = ""; note = ""; signPath = ""; signB64 = "";
            custPrice.clear(); custPriceFor = 0; lines.clear(); }
        public boolean isEmpty() { return lines.isEmpty(); }
    }
    public final OrderDraft draft = new OrderDraft();
    /** v3.111 客户价目请求序号：快速连切客户时用于丢弃过期异步回包 */
    private long priceSeq = 0;

    // ==================== 视图骨架 ====================
    private FrameLayout root, overlayHost;
    /** 底部抽屉当前是否打开（异步回调返回时用来判断要不要刷新抽屉内容） */
    private boolean sheetOpen = false;
    private LinearLayout topBar, navBar;
    private FrameLayout headerSlot;
    private SwipeRefreshLayout refresher;
    private Runnable refreshHandler;

    // ==================== 硬件扫码（EDA51 / 霍尼韦尔扫描引擎） ====================
    /** 当前前台屏注册的扫码消费者；硬件扫码结果路由到它。render 时重置，由各页 build 时注册。 */
    private Consumer<String> scanConsumer;
    private Consumer<String> sheetScanConsumer;
    /** 扫描成功顶部确认横幅（连扫时给操作员即时反馈） */
    private TextView scanAck;
    private final Runnable scanAckHide = () -> { if (scanAck != null) scanAck.setVisibility(View.GONE); };

    // ==================== 路由 ====================
    public static class Nav {
        public final String route; public final Object arg;
        Nav(String r, Object a) { route = r; arg = a; }
    }
    private final Deque<Nav> stack = new ArrayDeque<>();
    private static final String[] TITLES = {
        "工作台", "货品", "开单", "工单", "我的"
    };
    public static final String[] TABS = {"dash", "products", "order", "service", "mine"};

    private final Handler ui = new Handler(Looper.getMainLooper());
    public Handler uiHandler() { return ui; }

    public Activity act() { return this; }

    // ==================== 生命周期 ====================

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        th = XTheme.of(this, themePref());
        k = new Kit(this, th);
        th.applyChrome(this);

        root = new FrameLayout(this);
        root.setBackgroundColor(th.BG);
        setContentView(root);

        // EDA51 / 霍尼韦尔硬件扫描引擎：默认启用，扫描键结果路由到当前前台屏的消费者
        // v1.14.0：延迟到首帧后再初始化（反射探测 + 广播注册不阻塞冷启动首屏）
        ui.postDelayed(() -> HoneywellScanner.get().init(this, this::onHardwareScan), 300);

        overlayHost = new FrameLayout(this);
        overlayHost.setVisibility(View.GONE);
        overlayHost.setClickable(true);

        if (Api.token(this) != null) {
            activeWsId = Api.wsid(this); activeWsName = Api.wsName(this);
            activeRole = Api.role(this); needSetup = Api.needSetup(this);
            if (needSetup) {
                nav("setup");
            } else if (activeWsId != 0 && !Api.meWsName(this).isEmpty()) {
                // v1.14.0：缓存首屏——先用上次账套缓存立即渲染工作台（加载态），后台刷新 /api/me
                startedWithCache = true;
                nav("dash");
                loadMe();
            } else {
                loadMe();
            }
        } else {
            nav("auth");
        }
    }

    // v1.14.0：本次冷启动是否走了缓存首屏（loadMe 刷新后避免重复重建工作台）
    private boolean startedWithCache = false;

    // ==================== 网络工具 ====================

    // v1.14.0：固定线程池复用，避免每次请求新建线程（线程创建/销毁开销 + 无并发上限）
    private static final java.util.concurrent.ExecutorService NET =
        java.util.concurrent.Executors.newFixedThreadPool(4);

    public void bg(final Runnable r) { NET.execute(r); }
    public void ui(final Runnable r) { ui.post(r); }

    public void toast(String s) {
        ui(() -> showToast(s));
    }

    public void toastNow(String s) { showToast(s); }

    /** v1.14.0：自定义圆角深色 Toast（替代系统默认白底），深浅色主题自适应 */
    private void showToast(String s) {
        try {
            Toast t = Toast.makeText(this, s, Toast.LENGTH_SHORT);
            View v = t.getView();
            if (v != null) {
                v.setBackground(k.round(R_PILL_DP, XTheme.alpha(th.TXT, 0.93f)));
                if (v instanceof android.widget.LinearLayout) {
                    android.widget.LinearLayout ll = (android.widget.LinearLayout) v;
                    for (int i = 0; i < ll.getChildCount(); i++) {
                        View c = ll.getChildAt(i);
                        if (c instanceof TextView) {
                            TextView tv = (TextView) c;
                            tv.setTextColor(th.PANEL);
                            tv.setTextSize(android.util.TypedValue.COMPLEX_UNIT_SP, Kit.T_BODY);
                            tv.setTypeface(null, android.graphics.Typeface.BOLD);
                            tv.setPadding(k.dp(16), k.dp(10), k.dp(16), k.dp(10));
                        }
                    }
                }
                v.setPadding(k.dp(4), k.dp(4), k.dp(4), k.dp(4));
            }
            t.show();
        } catch (Exception e) {
            Toast.makeText(this, s, Toast.LENGTH_SHORT).show();
        }
    }

    public void toastErr(Exception e) {
        String m = e instanceof Api.ApiException ? e.getMessage() : "网络异常，请检查连接后重试";
        toast(m);
    }

    /** 触觉反馈：ok=true 单短振（成功），false 双短振（失败）。供扫码/提交等关键动作提示。 */
    public void vibrate(boolean ok) {
        try {
            android.os.Vibrator v = (android.os.Vibrator) getSystemService(VIBRATOR_SERVICE);
            if (v == null || !v.hasVibrator()) return;
            long[] pattern = ok ? new long[]{0, 30} : new long[]{0, 40, 70, 40};
            if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
                v.vibrate(android.os.VibrationEffect.createWaveform(pattern, -1));
            } else {
                v.vibrate(pattern, -1);
            }
        } catch (Exception ignore) { }
    }

    // ==================== 账号 ====================

    public void loadMe() {
        bg(() -> {
            try {
                final String oldWsName = Api.wsName(this);   // 启动缓存值（v1.14.0 缓存首屏比较基准）
                final String oldRole = Api.role(this);
                JSONObject o = Api.get(this, "/api/me");
                JSONObject u = o.optJSONObject("user");
                userEmail = u != null ? u.optString("email", "") : "";
                long wsid = o.optLong("active_workspace_id", 0);
                JSONObject ws = o.optJSONObject("workspace");
                String wsName = ws != null ? ws.optString("name", "") : "";
                String role = o.optString("role", "");
                industry = ws != null ? ws.optString("industry", "") : "";
                boolean ns = o.optBoolean("need_setup", ws != null && "initial".equals(ws.optString("status")));
                activeWsId = wsid; activeWsName = wsName; activeRole = role; needSetup = ns;
                Api.saveWorkspace(this, wsid, wsName, role, ns);
                Api.saveMeCache(this, userEmail, wsName, industry, role);
                ui(() -> {
                    loadThemeCloud();
                    loadFeatures();
                    refreshWsList();
                    if (ns) {
                        nav("setup");
                    } else if (startedWithCache && stack.size() == 1 && TABS[0].equals(peekRoute())) {
                        // 缓存首屏路径：仅刷新账套名/顶栏，不整页重建（避免闪屏与重复请求）
                        if (!wsName.equals(oldWsName) || !role.equals(oldRole)) {
                            activeWsId = wsid; activeWsName = wsName; activeRole = role;
                            buildShell(); render(false);
                        } else {
                            activeWsId = wsid; activeWsName = wsName; activeRole = role;
                            refreshTopBar();
                        }
                        startedWithCache = false;
                    } else {
                        nav("dash");
                    }
                    syncOfflineNow();   // v1.15.0 登录成功自动同步离线单据
                });
            } catch (Exception e) {
                ui(() -> { Api.clearSession(this); nav("auth"); });
            }
        });
    }

    // ==================== 离线能力（v1.15.0） ====================

    /** 网络可达性：有可用网络即视为在线（WiFi/移动数据/以太网任一） */
    public boolean isOnline() {
        try {
            android.net.ConnectivityManager cm =
                (android.net.ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
            if (cm == null) return false;
            android.net.NetworkInfo ni = cm.getActiveNetworkInfo();
            return ni != null && ni.isConnected();
        } catch (Exception e) { return false; }
    }

    /** 自动同步：登录成功/联网后调用，把 pending 离线单据逐条 POST 到后端并标记 synced */
    public void syncOfflineNow() {
        bg(() -> {
            try {
                if (!isOnline()) return;
                final OfflineDb db = OfflineDb.get(this);
                if (db.pendingCount() == 0) return;
                int ok = 0, fail = 0;
                for (JSONObject o : db.pendingOrders()) {
                    long id = o.optLong("id", -1);
                    try {
                        JSONObject payload = o.optJSONObject("payload");
                        JSONObject body = payload == null ? null : payload.optJSONObject("body");
                        if (body == null) { db.markFailed(id, "无body"); fail++; continue; }
                        JSONObject r = Api.post(this, "/api/sales", body);
                        String sid = r.optString("id", "");
                        if (!sid.isEmpty()) {
                            try { Api.postNoBody(this, "/api/sales/" + sid + "/confirm"); } catch (Exception ignore) { }
                            db.markSynced(id, sid);
                        } else {
                            db.markSynced(id, "");
                        }
                        ok++;
                    } catch (Exception e) {
                        db.markFailed(id, e.getMessage());
                        fail++;
                    }
                }
                if (ok > 0) {
                    final int okf = ok, fl = fail;
                    ui(() -> toast("✓ 离线单据自动同步完成：成功 " + okf + "，失败 " + fl));
                }
            } catch (Exception ignore) { }
        });
    }

    public void onAuthOk(JSONObject o, String fallbackEmail) {
        try {
            Api.saveSession(this, o.getString("token"));
            JSONObject u = o.optJSONObject("user");
            userEmail = u != null ? u.optString("email", fallbackEmail) : fallbackEmail;
            long wsid = o.optLong("active_workspace_id", o.optLong("workspace_id", 0));
            JSONObject ws = o.optJSONObject("workspace");
            activeWsName = ws != null ? ws.optString("name", "") : "";
            activeRole = o.optString("role", "");
            industry = ws != null ? ws.optString("industry", "") : "";
            needSetup = o.optBoolean("need_setup", ws != null && "initial".equals(ws.optString("status")));
            activeWsId = wsid;
            Api.saveWorkspace(this, wsid, activeWsName, activeRole, needSetup);
            loadThemeCloud();
            loadFeatures();
            refreshWsList();
            if (needSetup) nav("setup"); else nav("dash");
            syncOfflineNow();   // v1.15.0 登录成功自动同步离线单据
        } catch (Exception e) { toastErr(e); }
    }

    public void logout() {
        bg(() -> { try { Api.postNoBody(MainActivity.this, "/api/auth/logout"); } catch (Exception ignore) { } });
        Api.clearSession(this);
        Api.clearWorkspace(this);
        userEmail = ""; activeWsId = 0; activeWsName = ""; activeRole = ""; needSetup = false;
        wsCache.clear(); features.clear(); alertCount = 0;
        nav("auth");
        toast("已退出登录");
    }

    /**
     * 版本更新检测：查询后端 /api/app/version（约定返回 {version,url,notes}）。
     * 后端接口未配置时提示当前已是最新，不阻塞使用；发现新版本且有下载地址时拉起系统浏览器。
     */
    public void checkUpdate() {
        toast("正在检查更新…");
        bg(() -> {
            JSONObject o;
            try {
                o = Api.get(this, "/api/app/version");
            } catch (Exception e) {
                ui(() -> toast("更新服务未配置，当前已是最新 v" + BuildConfig.VERSION_NAME));
                return;
            }
            final String v = o.optString("version", "");
            final String url = o.optString("url", "");
            final String notes = o.optString("notes", "");
            ui(() -> {
                if (v.isEmpty()) { toast("已是最新版本 v" + BuildConfig.VERSION_NAME); return; }
                boolean newer = compareVersion(v, BuildConfig.VERSION_NAME) > 0;
                if (!newer) { toast("已是最新版本 v" + BuildConfig.VERSION_NAME); return; }
                String msg = "发现新版本 v" + v + (notes.isEmpty() ? "" : "：" + notes);
                if (!url.isEmpty()) {
                    try {
                        startActivity(new android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(url)));
                    } catch (Exception ignore) { toast(msg); }
                } else {
                    toast(msg);
                }
            });
        });
    }

    /** 语义化版本比较：a 高于 b 返回正数 */
    private static int compareVersion(String a, String b) {
        String[] pa = a.replace("v", "").split("\\.");
        String[] pb = b.replace("v", "").split("\\.");
        int n = Math.max(pa.length, pb.length);
        for (int i = 0; i < n; i++) {
            int x = i < pa.length ? parseIntSafe(pa[i]) : 0;
            int y = i < pb.length ? parseIntSafe(pb[i]) : 0;
            if (x != y) return x - y;
        }
        return 0;
    }

    private static int parseIntSafe(String s) {
        try { return Integer.parseInt(s.trim()); } catch (Exception e) { return 0; }
    }

    private void refreshWsList() {
        bg(() -> {
            try {
                JSONObject o = Api.get(this, "/api/workspaces");
                JSONArray rows = o.optJSONArray("rows");
                ui(() -> {
                    wsCache.clear();
                    for (int i = 0; rows != null && i < rows.length(); i++) wsCache.add(rows.optJSONObject(i));
                    if (stack.size() == 1 && TABS[0].equals(peekRoute())) refreshTopBar();
                });
            } catch (Exception ignore) { }
        });
    }

    /** 拉取账套启用模块，决定导航与快捷入口显示哪些能力（与网页端功能模块开关同源） */
    private void loadFeatures() {
        bg(() -> {
            try {
                JSONObject o = Api.get(this, "/api/settings/modules");
                final boolean all = o.optBoolean("all", true);
                final JSONArray en = o.optJSONArray("enabled");
                final List<String> next = new ArrayList<>();
                for (int i = 0; en != null && i < en.length(); i++) next.add(en.optString(i));
                ui(() -> {
                    // ⚠ v1.7.0 修复：旧实现在此处只调 buildShell() 而不 render()，
                    // 会新建一个**空的** SwipeRefreshLayout 顶掉已经装好页面的那一个 ——
                    // 因为 /api/settings/modules 总比 /api/reports/cockpit 先返回，
                    // 结果就是「登录后工作台一片空白」（页面其实已加载，只是被换了壳）。
                    boolean changed = (all != featuresAll) || !next.equals(new ArrayList<>(features));
                    featuresAll = all;
                    features.clear();
                    features.addAll(next);
                    // 只有模块开关确实变化时才需要重建；且必须"壳 + 页"一起重建。
                    if (changed && stack.size() == 1) { buildShell(); render(false); }
                });
            } catch (Exception ignore) { }
        });
    }

    public boolean moduleOn(String id) {
        if (featuresAll) return true;
        return features.contains(id);
    }

    // ==================== 主题 ====================

    public String themePref() {
        return getSharedPreferences("xiaomei_erp", MODE_PRIVATE).getString("theme", "auto");
    }

    public void setTheme(String id) {
        getSharedPreferences("xiaomei_erp", MODE_PRIVATE).edit().putString("theme", id).apply();
        th = XTheme.of(this, id);
        k.retheme(th);
        th.applyChrome(this);
        bg(() -> {
            try {
                JSONObject b = new JSONObject();
                b.put("theme", id);
                Api.put(MainActivity.this, "/api/me/prefs", b);
            } catch (Exception ignore) { }
        });
        buildShell();
        render(true);
    }

    private void loadThemeCloud() {
        bg(() -> {
            try {
                JSONObject o = Api.get(this, "/api/me/prefs");
                JSONObject p = o != null ? o.optJSONObject("prefs") : null;
                String remote = p == null ? "" : p.optString("theme", "");
                if (remote == null || remote.isEmpty() || "auto".equals(remote)) return;
                if (!remote.equals(themePref())) {
                    ui(() -> {
                        getSharedPreferences("xiaomei_erp", MODE_PRIVATE).edit().putString("theme", remote).apply();
                        th = XTheme.of(this, remote);
                        k.retheme(th);
                        th.applyChrome(this);
                        if (route().equals("auth") || route().equals("reg")) { render(true); }
                        else { buildShell(); render(true); }
                    });
                }
            } catch (Exception ignore) { }
        });
    }

    // ==================== 路由 ====================

    private Nav top() { Nav n = stack.peek(); return n == null ? new Nav("dash", null) : n; }
    public String route() { return top().route; }
    public Object routeArg() { return top().arg; }
    private String peekRoute() { return top().route; }

    /** 切换根页面（清空二级栈） */
    public void nav(String route) { nav(route, null); }

    public void nav(String route, Object arg) {
        stack.clear();
        stack.push(new Nav(route, arg));
        buildShell();
        render(true);
    }

    /** 压入二级页（自带返回） */
    public void push(String route, Object arg) {
        stack.push(new Nav(route, arg));
        buildShell();
        render(true);
    }

    public boolean back() {
        if (sheetOpen) { hideSheet(); return true; }
        if (stack.size() > 1) {
            stack.pop();
            buildShell();
            render(false);
            return true;
        }
        return false;
    }

    @Override public void onBackPressed() {
        if (back()) return;
        if (!TABS[0].equals(peekRoute())) { nav(TABS[0]); return; }
        super.onBackPressed();
    }

    // ==================== EDA51 / 霍尼韦尔硬件扫码 ====================

    /** 硬件扫码结果回调（来自 HoneywellScanner）：浮层内优先作用于当前浮层，否则走页面级消费者 */
    private void onHardwareScan(String code) {
        showScanAck(code);                                   // 顶部横幅：连扫即时确认
        if (sheetScanConsumer != null) { sheetScanConsumer.accept(code); return; }
        if (scanConsumer != null) { scanConsumer.accept(code); return; }
        // 无页面级消费者（如工作台 / 库存页）：直接拉起「扫码查货」，让扫码枪在任意页都可用
        if (Api.token(this) != null) {
            vibrate(true);
            ScreenProducts.scanSheetWithCode(this, code);
        }
    }

    /** 顶部短暂横幅：已扫到 XXX，1.3s 后自动隐藏 */
    private void showScanAck(String code) {
        ensureScanAck();
        if (scanAck == null) return;
        final String c = code == null ? "" : code;
        scanAck.setText("已扫 " + (c.length() > 24 ? c.substring(0, 24) + "…" : c));
        scanAck.setVisibility(View.VISIBLE);
        scanAck.removeCallbacks(scanAckHide);
        scanAck.postDelayed(scanAckHide, 1300);
    }

    private void ensureScanAck() {
        if (scanAck != null || root == null) return;
        scanAck = new TextView(this);
        scanAck.setBackgroundColor(XTheme.alpha(th.ACC, 0.96f));
        scanAck.setTextColor(k.onAccent());
        scanAck.setTextSize(android.util.TypedValue.COMPLEX_UNIT_SP, Kit.T_BODY);
        scanAck.setTypeface(null, android.graphics.Typeface.BOLD);
        scanAck.setGravity(Gravity.CENTER);
        scanAck.setPadding(0, k.dp(10), 0, k.dp(10));
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(-1, -2);
        lp.gravity = Gravity.TOP;
        lp.topMargin = k.dp(0);
        root.addView(scanAck, lp);
        scanAck.setVisibility(View.GONE);
    }

    /** 当前页注册硬件扫码消费者；render 时会先清空，新页面再自行注册 */
    public void setScanConsumer(Consumer<String> c) { scanConsumer = c; }
    public void clearScanConsumer() { scanConsumer = null; }

    @Override protected void onResume() {
        super.onResume();
        HoneywellScanner.get().onResume();
    }

    @Override protected void onPause() {
        super.onPause();
        HoneywellScanner.get().onPause();
    }

    @Override protected void onDestroy() {
        HoneywellScanner.get().onDestroy();
        super.onDestroy();
    }

    /** 重绘当前页（保留路由栈） */
    public void render() { render(true); }

    public void render(boolean enterAnim) {
        clearScanConsumer();                   // 切页先清硬件扫码消费者，由新页面在 build 时重新注册
        refreshHandler = null;                 // 先清空，页面在构建时再注册自己的刷新回调
        if (refresher != null) {
            refresher.setEnabled(false);
            refresher.setRefreshing(false);
        }
        View page = buildPage(route(), routeArg());
        refresher.removeAllViews();
        refresher.addView(page, new ViewGroup.LayoutParams(-1, -1));
        if (enterAnim && page != null) {
            page.setAlpha(0f);
            page.setTranslationY(k.dp(10));
            page.animate().alpha(1f).translationY(0f).setDuration(200)
                .setInterpolator(new DecelerateInterpolator()).start();
        }
    }

    /** 页面注册下拉刷新回调；未注册则禁用下拉手势 */
    public void setRefresh(Runnable r) {
        refreshHandler = r;
        refresher.setEnabled(r != null);
    }

    /** 页面数据加载结束后调用，收起下拉指示器 */
    public void doneRefresh() {
        ui(() -> { if (refresher != null) refresher.setRefreshing(false); });
    }

    private View buildPage(String route, Object arg) {
        switch (route) {
            case "auth": return ScreenAuth.login(this);
            case "reg":  return ScreenAuth.reg(this);
            case "setup": return ScreenSetup.build(this);
            case "products": return ScreenProducts.build(this, arg);
            case "members": return ScreenMembers.build(this, arg);
            case "promotions": return ScreenPromotions.build(this, arg);
            case "approvals": return ScreenApprovals.build(this, arg);
            case "commission": return ScreenCommission.build(this, arg);
            case "customerprices": return ScreenCustomerPrices.build(this, arg);
            case "rfm": return ScreenRfm.build(this, arg);
            case "inventory": return ScreenInventory.build(this, arg);
            case "purchase": return ScreenPurchase.build(this, arg);
            case "reorder": return ScreenReorder.build(this, arg);
            case "crm": return ScreenCrm.build(this, arg);
            case "machines": return ScreenMachines.build(this, arg);
            case "reports": return ScreenReports.build(this, arg);
            case "finance": return ScreenFinance.build(this, arg);
            case "fpq": return ScreenFpq.build(this, arg);
            case "order": return ScreenOrder.build(this);
            case "salesquote": return ScreenSalesQuote.build(this);
            case "aiorder": return ScreenAiOrder.build(this);
            case "service": return ScreenService.build(this, arg);
            case "mine": return ScreenMine.build(this);
            case "scanner": return ScreenScanner.build(this);
            case "serial": return ScreenSerial.build(this, arg);
            case "returns": return ScreenReturns.build(this, arg);
            case "assemble": return ScreenAssemble.build(this, arg);
            case "sign": return ScreenSignature.build(this);
            case "offline": return ScreenOffline.build(this);
            case "invoice": return ScreenInvoice.build(this, arg);
            case "print": return ScreenPrint.build(this);
            case "dash":
            default: return ScreenDash.build(this);
        }
    }

    private boolean fullScreen(String route) { return "auth".equals(route) || "reg".equals(route) || "setup".equals(route) || "sign".equals(route); }

    // ==================== 外壳装配 ====================

    private void buildShell() {
        root.removeAllViews();
        String r = route();

        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setBackgroundColor(th.BG);
        // 允许底栏凸起圆钮向上溢出绘制，不被内容区裁剪
        col.setClipChildren(false);
        col.setClipToPadding(false);

        if (!fullScreen(r)) {
            topBar = new LinearLayout(this);
            topBar.setOrientation(LinearLayout.HORIZONTAL);
            topBar.setGravity(Gravity.CENTER_VERTICAL);
            topBar.setBackgroundColor(th.TOP);
            topBar.setPadding(k.dp(16), k.dp(11), k.dp(12), k.dp(11));
            col.addView(topBar);

            View hr = new View(this);
            hr.setBackgroundColor(th.hairline());
            col.addView(hr, new LinearLayout.LayoutParams(-1, Math.max(1, k.dp(1f))));
        }

        refresher = new SwipeRefreshLayout(this);
        refresher.setColorSchemeColors(th.ACC, th.ACC_HI);
        refresher.setProgressBackgroundColorSchemeColor(th.PANEL);
        refresher.setDistanceToTriggerSync(k.dp(78));
        refresher.setOnRefreshListener(() -> {
            if (refreshHandler != null) {
                refreshHandler.run();
                // 安全兜底：8 秒后无论如何收起指示器，避免弱网下一直转
                refresher.postDelayed(() -> { if (refresher != null) refresher.setRefreshing(false); }, 8000);
            } else {
                refresher.setRefreshing(false);
            }
        });
        col.addView(refresher, new LinearLayout.LayoutParams(-1, 0, 1f));

        if (!fullScreen(r)) {
            navBar = navBarView();
            col.addView(navBar);
        }

        root.addView(col, new ViewGroup.LayoutParams(-1, -1));
        root.addView(overlayHost, new ViewGroup.LayoutParams(-1, -1));

        if (!fullScreen(r)) refreshTopBar();
        refreshTodoBadge();
    }

    /**
     * 顶栏铃铛角标 = 待办总件数（/api/reports/todos，与网页端同源）。
     * 只在根页面拉取，避免二级页来回切换时重复请求。
     */
    private void refreshTodoBadge() {
        if (stack.size() != 1) return;
        bg(() -> {
            int n;
            try {
                n = Api.get(this, "/api/reports/todos").optInt("total", 0);
            } catch (Exception ignore) { return; }
            final int nn = n;
            ui(() -> {
                if (alertCount != nn) {
                    alertCount = nn;
                    if (topBar != null && stack.size() == 1) refreshTopBar();
                }
            });
        });
    }

    /** 顶栏：根页面 = 账套选择器 + 预警 + 换肤；二级页 = 返回 + 标题 */
    private void refreshTopBar() {
        if (topBar == null) return;
        topBar.removeAllViews();
        String r = route();

        if (stack.size() > 1) {
            IconView backIc = new IconView(this, Ico.CHEV_L, th.TXT, k.dp(20), 1.15f);
            FrameLayout backBtn = new FrameLayout(this);
            backBtn.setBackground(k.round(R_PILL_DP, Color.TRANSPARENT));
            FrameLayout.LayoutParams bp = new FrameLayout.LayoutParams(k.dp(20), k.dp(20));
            bp.gravity = Gravity.CENTER;
            backBtn.addView(backIc, bp);
            LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(k.dp(38), k.dp(38));
            blp.rightMargin = k.dp(6);
            k.tap(backBtn, R_PILL_DP, this::back);
            topBar.addView(backBtn, blp);

            LinearLayout mid = k.col();
            mid.addView(k.strong(titleOf(r), Kit.T_H2, th.TXT));
            TextView sb = k.txt(subtitleOf(r), Kit.T_MICRO, th.DIM);
            sb.setPadding(0, k.dp(2), 0, 0);
            mid.addView(sb);
            topBar.addView(mid, new LinearLayout.LayoutParams(0, -2, 1f));
            return;
        }

        // —— 账套选择器 ——
        LinearLayout left = k.row();
        left.setPadding(0, k.dp(2), 0, k.dp(2));
        View mark = mark(28);
        left.addView(mark, new LinearLayout.LayoutParams(k.dp(28), k.dp(28)));

        LinearLayout names = k.col();
        LinearLayout.LayoutParams np = new LinearLayout.LayoutParams(-2, -2);
        np.leftMargin = k.dp(9);
        LinearLayout r1 = k.row();
        TextView nm = k.strong(activeWsName.isEmpty() ? "我的账套" : activeWsName, Kit.T_H3, th.TXT);
        nm.setSingleLine(true);
        nm.setEllipsize(android.text.TextUtils.TruncateAt.END);
        nm.setMaxWidth(k.dp(150));
        r1.addView(nm);
        IconView cd = new IconView(this, Ico.CHEV_D, th.DIM, k.dp(13), 1.15f);
        LinearLayout.LayoutParams cdp = new LinearLayout.LayoutParams(k.dp(13), k.dp(13));
        cdp.leftMargin = k.dp(3);
        r1.addView(cd, cdp);
        names.addView(r1);
        TextView st = k.txt(statusLine(), Kit.T_MICRO, needSetup ? th.WARN : th.DIM);
        st.setPadding(0, k.dp(3), 0, 0);
        names.addView(st);
        left.addView(names, np);
        k.tap(left, 12f, this::showWorkspaceSheet);
        topBar.addView(left, new LinearLayout.LayoutParams(0, -2, 1f));

        // —— 预警铃铛 ——
        FrameLayout bellBox = new FrameLayout(this);
        IconView bell = new IconView(this, Ico.BELL, th.SUB, k.dp(21), 1.05f);
        FrameLayout.LayoutParams blp = new FrameLayout.LayoutParams(k.dp(21), k.dp(21));
        blp.gravity = Gravity.CENTER;
        bellBox.addView(bell, blp);
        if (alertCount > 0) {
            TextView dot = k.strong(alertCount > 99 ? "99+" : String.valueOf(alertCount), 9.5f, 0xFFFFFFFF);
            dot.setGravity(Gravity.CENTER);
            dot.setBackground(k.solid(th.DANGER, R_PILL_DP));
            dot.setPadding(k.dp(4.5f), k.dp(1f), k.dp(4.5f), k.dp(1f));
            FrameLayout.LayoutParams dp2 = new FrameLayout.LayoutParams(-2, -2);
            dp2.gravity = Gravity.TOP | Gravity.END;
            dot.setLayoutParams(dp2);
            bellBox.addView(dot);
        }
        FrameLayout.LayoutParams bwp = new FrameLayout.LayoutParams(k.dp(38), k.dp(38));
        k.tap(bellBox, R_PILL_DP, this::showAlertSheet);
        topBar.addView(bellBox, bwp);

        // —— 换肤 ——
        FrameLayout themeBox = new FrameLayout(this);
        IconView pal = new IconView(this, Ico.PALETTE, th.SUB, k.dp(21), 1.05f);
        FrameLayout.LayoutParams plp = new FrameLayout.LayoutParams(k.dp(21), k.dp(21));
        plp.gravity = Gravity.CENTER;
        themeBox.addView(pal, plp);
        FrameLayout.LayoutParams twp = new FrameLayout.LayoutParams(k.dp(38), k.dp(38));
        k.tap(themeBox, R_PILL_DP, this::showThemeSheet);
        topBar.addView(themeBox, twp);
    }

    private String statusLine() {
        List<String> bits = new ArrayList<>();
        if (!industry.isEmpty()) bits.add(industry);
        if (needSetup) bits.add("未开账");
        if (!activeRole.isEmpty()) bits.add(roleLabel(activeRole));
        String email = userEmail.isEmpty() ? "已登录" : userEmail;
        bits.add(email.length() > 18 ? email.substring(0, 17) + "…" : email);
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < bits.size(); i++) { if (i > 0) sb.append(" · "); sb.append(bits.get(i)); }
        return sb.toString();
    }

    public static String roleLabel(String r) {
        if ("owner".equals(r)) return "所有者";
        if ("admin".equals(r)) return "管理员";
        if ("staff".equals(r)) return "员工";
        if ("viewer".equals(r)) return "只读";
        return r == null ? "" : r;
    }

    private String titleOf(String route) {
        switch (route) {
            case "inventory": return "库存管理";
            case "purchase": return "采购进货";
            case "reorder": return "智能补货";
            case "crm": return "客户关系";
            case "machines": return "整机档案";
            case "reports": return "报表分析";
            case "finance": return "财务管理";
            case "fpq": return "在线收款";
            case "invoice": return "发票核销";
            case "products": return "货品";
            case "members": return "会员营销";
            case "promotions": return "促销活动";
            case "approvals": return "单据审批";
            case "commission": return "业绩提成";
            case "customerprices": return "客户专属价";
            case "rfm": return "RFM 客户分层";
            case "order": return "开单";
            case "aiorder": return "AI 一句话开单";
            case "service": return "工单";
            case "mine": return "我的";
            // v3.102：三处老屏漏登记 titleOf，顶栏一直显示「工作台」（不报错、但导航语义是错的）
            case "scanner": return "EDA51 扫码设置";
            case "serial": return "序列号追溯";
            case "returns": return "退货办理";
            case "assemble": return "组装拆卸";
            case "setup": return "开账引导";
            case "sign": return "手写签字";
            case "offline": return "离线单据";
            case "print": return "打印中心";
            default: return "工作台";
        }
    }

    private String subtitleOf(String route) {
        if ("service".equals(route) && routeArg() instanceof Integer) {
            int screen = (Integer) routeArg();
            if (screen == 1) return "工单详情";
            if (screen == 2) return "新建报修";
        }
        return activeWsName.isEmpty() ? "" : activeWsName;
    }

    // ==================== 悬浮底部导航 ====================

    private static final float R_PILL_DP = 999f;

    /** 模块 → 导航项映射；账套未启用的模块自动隐藏（与网页端功能模块开关一致） */
    private String[] navTabIds() {
        List<String> ids = new ArrayList<>();
        ids.add("dash");
        ids.add("products");
        ids.add("order");
        if (moduleOn("service")) ids.add("service");
        ids.add("mine");
        return ids.toArray(new String[0]);
    }

    private String navLabel(String id) {
        switch (id) {
            case "products": return "货品";
            case "order": return "开单";
            case "salesquote": return "销售报价";
            case "service": return "工单";
            case "mine": return "我的";
            default: return "工作台";
        }
    }

    private String navIcon(String id) {
        switch (id) {
            case "products": return Ico.BOX;
            case "order": return Ico.CART;
            case "salesquote": return Ico.RECEIPT;
            case "service": return Ico.JOB;
            case "mine": return Ico.USER;
            default: return Ico.DASH;
        }
    }

    private LinearLayout navBarView() {
        String[] ids = navTabIds();
        String cur = route();
        LinearLayout wrap = k.col();
        View hr = new View(this);
        hr.setBackgroundColor(th.hairline());
        wrap.addView(hr, new LinearLayout.LayoutParams(-1, Math.max(1, k.dp(1f))));

        // 标准 56dp 底部导航：5 Tab 等宽，图标在上、文字在下、固定 4dp gap，无凸起
        // 每个 item 内容(图标+文字)整体垂直居中于底栏、水平居中，保证图标与文字同一垂线
        LinearLayout bar = k.row();
        bar.setBackgroundColor(th.TOP);
        int barH = k.dp(56);
        bar.setLayoutParams(new LinearLayout.LayoutParams(-1, barH));

        for (int i = 0; i < ids.length; i++) {
            String id = ids[i];
            boolean sel = id.equals(cur);
            FrameLayout item = new FrameLayout(this);
            LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(0, barH, 1f);
            item.setLayoutParams(ilp);

            // 选中态：柔和主色胶囊（36dp 高、水平 8dp 边距，居中不凸起），深浅色主题自适应
            View pill = new View(this);
            android.graphics.drawable.GradientDrawable pillBg = new android.graphics.drawable.GradientDrawable();
            pillBg.setShape(android.graphics.drawable.GradientDrawable.RECTANGLE);
            pillBg.setCornerRadius(k.dp(18));
            pillBg.setColor(sel ? th.accSoft() : 0x00000000);
            pill.setBackground(pillBg);
            FrameLayout.LayoutParams plp = new FrameLayout.LayoutParams(-1, k.dp(36));
            plp.leftMargin = k.dp(8);
            plp.rightMargin = k.dp(8);
            plp.gravity = Gravity.CENTER;
            item.addView(pill, plp);

            // 内容列：图标 24dp + 固定 4dp gap + 文字 11sp，整体垂直居中、水平居中
            LinearLayout content = k.col();
            content.setGravity(Gravity.CENTER_HORIZONTAL);
            FrameLayout.LayoutParams clp = new FrameLayout.LayoutParams(-2, -2);
            clp.gravity = Gravity.CENTER;
            item.addView(content, clp);

            IconView ic = new IconView(this, navIcon(id), sel ? th.ACC : th.SUB, k.dp(24),
                    "order".equals(id) ? 1.3f : 1.1f);
            content.addView(ic, new LinearLayout.LayoutParams(k.dp(24), k.dp(24)));

            TextView tv = new TextView(this);
            tv.setText(navLabel(id));
            tv.setTextSize(11f); // sp，随系统字体缩放
            tv.setTextColor(sel ? th.ACC : th.SUB);
            tv.setGravity(Gravity.CENTER);
            tv.setIncludeFontPadding(false);
            tv.setSingleLine(true);
            LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(-2, -2);
            tlp.topMargin = k.dp(4); // 图标-文字固定 4dp gap
            content.addView(tv, tlp);

            k.tap(item, 18f, () -> nav(id));
            bar.addView(item, ilp);
        }

        wrap.addView(bar);
        wrap.setBackgroundColor(th.TOP);
        return wrap;
    }

    /** 将自绘 IconView 渲染为 BitmapDrawable，供官方菜单项使用 */
    private android.graphics.drawable.Drawable iconDrawable(String name, int color, int px) {
        IconView iv = new IconView(this, name, color, px, 1f);
        iv.measure(View.MeasureSpec.makeMeasureSpec(px, View.MeasureSpec.EXACTLY),
                  View.MeasureSpec.makeMeasureSpec(px, View.MeasureSpec.EXACTLY));
        iv.layout(0, 0, px, px);
        android.graphics.Bitmap bm = android.graphics.Bitmap.createBitmap(px, px, android.graphics.Bitmap.Config.ARGB_8888);
        android.graphics.Canvas cv = new android.graphics.Canvas(bm);
        iv.draw(cv);
        return new android.graphics.drawable.BitmapDrawable(getResources(), bm);
    }

    // ==================== 浮层 / 底部抽屉 ====================

    /** 通用底部抽屉：标题 + 内容（内容自带滚动）。onScan 非空时，硬件扫码键在浮层内直接作用于该浮层 */
    public void showSheet(String title, String subtitle, View content) {
        showSheet(title, subtitle, content, null);
    }

    /**
     * v3.104 信用额度超限弹窗（销售出库 / 采购入库撞额度时）。
     * 后端 confirm 返回 {error:'credit_exceeded', party_name, limit, due, order_total, after}，
     * onForce 由调用方提供（带 force=true 重确认，后端记审计）。取消则关闭浮层、不动单据。
     */
    public void showCreditExceeded(JSONObject body, Runnable onForce) {
        if (body == null) body = new JSONObject();
        double limit = body.optDouble("limit", 0);
        double due = body.optDouble("due", 0);
        double orderTotal = body.optDouble("order_total", 0);
        double after = body.optDouble("after", 0);
        double over = Math.max(0, after - limit);
        String name = body.optString("party_name", "");
        LinearLayout c = k.col();
        LinearLayout card = k.card();
        card.setBackground(k.round(Kit.R_CARD, XTheme.alpha(th.DANGER, th.light ? 0.12f : 0.20f)));
        card.setPadding(k.dp(14), k.dp(12), k.dp(14), k.dp(12));
        card.addView(k.txt((name.isEmpty() ? "往来单位" : name) + " 信用额度 ¥" + k.money(limit), Kit.T_BODY, th.TXT));
        card.addView(k.gap(6));
        card.addView(k.txt("已占用（未结）¥" + k.money(due) + " ＋ 本单 ¥" + k.money(orderTotal), Kit.T_SM, th.SUB));
        card.addView(k.gap(6));
        card.addView(k.txt("超限合计 ¥" + k.money(after) + "（超出 ¥" + k.money(over) + "）", Kit.T_BODY, th.DANGER));
        c.addView(card, k.full(12));
        c.addView(k.txt("强制通过将在操作日志中记录「信用超限强制通过」审计标记，便于后续对账核查。", Kit.T_MICRO, th.DIM), k.full(10));
        c.addView(k.primaryBtn("强制通过（记录审计）", () -> { hideSheet(); if (onForce != null) onForce.run(); }), k.fullTop(8));
        c.addView(k.textBtn("取消", th.DIM, this::hideSheet), k.fullTop(8));
        showSheet("信用额度超限", null, c);
    }

    public void showSheet(String title, String subtitle, View content, Consumer<String> onScan) {
        sheetOpen = true;
        sheetScanConsumer = onScan;   // 可能为 null → 浮层内不接管，硬件键回退到页面级 scanConsumer
        overlayHost.removeAllViews();
        overlayHost.setVisibility(View.VISIBLE);

        View scrim = new View(this);
        scrim.setBackgroundColor(th.SCRIM);
        scrim.setOnClickListener(v -> hideSheet());
        overlayHost.addView(scrim, new ViewGroup.LayoutParams(-1, -1));

        LinearLayout sheet = k.col();
        sheet.setBackground(k.roundTop(K_HERO_DP, th.PANEL));
        sheet.setPadding(0, k.dp(8), 0, k.dp(10));

        View handle = new View(this);
        handle.setBackground(k.round(R_PILL_DP, XTheme.alpha(th.DIM, 0.45f)));
        LinearLayout.LayoutParams hp = new LinearLayout.LayoutParams(k.dp(38), k.dp(4));
        hp.gravity = Gravity.CENTER_HORIZONTAL;
        hp.bottomMargin = k.dp(10);
        sheet.addView(handle, hp);

        LinearLayout head = k.row();
        head.setPadding(k.dp(18), 0, k.dp(12), 0);
        LinearLayout tl = k.col();
        tl.addView(k.strong(title, Kit.T_H2, th.TXT));
        if (subtitle != null && !subtitle.isEmpty()) {
            TextView s = k.txt(subtitle, Kit.T_MICRO, th.DIM);
            s.setPadding(0, k.dp(3), 0, 0);
            tl.addView(s);
        }
        head.addView(tl, new LinearLayout.LayoutParams(0, -2, 1f));
        FrameLayout closeBox = new FrameLayout(this);
        IconView ci = new IconView(this, Ico.CLOSE, th.SUB, k.dp(18), 1.15f);
        FrameLayout.LayoutParams cip = new FrameLayout.LayoutParams(k.dp(18), k.dp(18));
        cip.gravity = Gravity.CENTER;
        closeBox.addView(ci, cip);
        FrameLayout.LayoutParams cwp = new FrameLayout.LayoutParams(k.dp(34), k.dp(34));
        k.tap(closeBox, R_PILL_DP, this::hideSheet);
        head.addView(closeBox, cwp);
        sheet.addView(head);

        View hd = new View(this);
        hd.setBackgroundColor(th.hairline());
        LinearLayout.LayoutParams hdp = new LinearLayout.LayoutParams(-1, Math.max(1, k.dp(1f)));
        hdp.topMargin = k.dp(10);
        sheet.addView(hd, hdp);

        ScrollView sc = new ScrollView(this);
        sc.setVerticalScrollBarEnabled(false);
        sc.setClipToPadding(false);
        content.setPadding(k.dp(18), k.dp(12), k.dp(18), k.dp(24));
        sc.addView(content, new ViewGroup.LayoutParams(-1, -2));
        sheet.addView(sc, new LinearLayout.LayoutParams(-1, 0, 1f));

        FrameLayout.LayoutParams sp = new FrameLayout.LayoutParams(-1, -2);
        sp.gravity = Gravity.BOTTOM;
        overlayHost.addView(sheet, sp);

        sheet.setTranslationY(k.dp(420));
        sheet.animate().translationY(0f).setDuration(240).setInterpolator(new DecelerateInterpolator()).start();
    }

    private static final float K_HERO_DP = 26f;

    public void clearSheetScanConsumer() { sheetScanConsumer = null; }

    public void hideSheet() {
        sheetOpen = false;
        clearSheetScanConsumer();   // 关闭浮层时恢复硬件键到页面级消费者
        if (overlayHost.getChildCount() == 0) { overlayHost.setVisibility(View.GONE); return; }
        View sheet = overlayHost.getChildAt(overlayHost.getChildCount() - 1);
        sheet.animate().translationY(k.dp(460)).setDuration(180).withEndAction(() -> {
            overlayHost.removeAllViews();
            overlayHost.setVisibility(View.GONE);
        }).start();
    }

    public void refreshSheet() { if (sheetOpen) { /* 由调用方重建 */ } }

    // ==================== 通用实体选择器（仓库 / 客户 / 整机，多页复用） ====================

    public interface IdPick { void onPick(long id, String name); }

    public void showWarehousePicker() {
        pickEntity("选择出库仓库", "/api/warehouses", "name", "location",
            draft.whId, false, null, (id, name) -> {
                draft.whId = id; draft.whName = name; render();
            });
    }

    public void showCustomerPicker() {
        pickEntity("选择客户", "/api/customers", "name", "phone",
            draft.custId, true, "散客 / 不记名", (id, name) -> {
                draft.custId = id; draft.custName = name; loadCustomerPrices(id);
            });
    }

    /**
     * v3.111 选客户 → 拉「客户档案档价 + 客户专属价」→ 只对仍是自动价的行回填。
     * 顺序与 Web onPartyChange 一致：档价先入 map，专属价后写覆盖；后端 createSale 不套客户价，
     * 端上不带价就会按默认售价开出错价单。任一请求失败都不阻断开单（回落默认售价）。
     * 切回散客/换客户先把自动价行恢复默认售价，绝不把上一个客户的价带进下一单。
     */
    private void loadCustomerPrices(final long cid) {
        final long seq = ++priceSeq;
        draft.custPrice.clear();
        draft.custPriceFor = 0;
        applyCustomerPriceMap();
        render();
        if (cid <= 0) return;
        bg(() -> {
            final Map<Long, Double> m = new HashMap<>();
            try {
                JSONObject c = Api.get(MainActivity.this, "/api/customers/" + cid);
                JSONObject pm = c == null ? null : c.optJSONObject("prices");
                JSONObject mp = pm == null ? null : pm.optJSONObject("map");
                if (mp != null) {
                    Iterator<String> it = mp.keys();
                    while (it.hasNext()) {
                        String key = it.next();
                        try { m.put(Long.valueOf(key), mp.optDouble(key)); }
                        catch (NumberFormatException ignore) { }
                    }
                }
            } catch (Exception ignore) { /* 档价失败不阻断专属价 */ }
            try {
                JSONObject cp = Api.get(MainActivity.this, "/api/customer-prices/by-customer?customer_id=" + cid);
                JSONArray rows = cp == null ? null : cp.optJSONArray("rows");
                for (int i = 0; rows != null && i < rows.length(); i++) {
                    JSONObject o = rows.optJSONObject(i);
                    if (o != null) m.put(o.optLong("product_id"), o.optDouble("price"));
                }
            } catch (Exception ignore) { /* 专属价失败保留档价；两者皆失败则回落默认售价 */ }
            ui(() -> {
                if (seq != priceSeq || draft.custId != cid) return; // 客户已再次切换，丢弃过期回包
                draft.custPrice.clear();
                draft.custPrice.putAll(m);
                draft.custPriceFor = cid;
                applyCustomerPriceMap();
                render();
                if (!m.isEmpty()) toast("已按客户价目带出 " + m.size() + " 项价格");
            });
        });
    }

    /**
     * 把当前价目套到明细：只动「自动带出价」的行（auto_price != false），手动改价一律保留
     * —— 与 Web「仅替换价格仍等于默认售价的行」同义。def_price 是商品默认售价，切回散客据此恢复。
     */
    public void applyCustomerPriceMap() {
        for (JSONObject ln : draft.lines) {
            if (!ln.optBoolean("auto_price", true)) continue;
            final double def = ln.optDouble("def_price", ln.optDouble("price", 0));
            final Double cp = draft.custPrice.get(ln.optLong("id"));
            final boolean has = cp != null && cp > 0;
            double p = def;
            if (has) p = cp;
            try {
                ln.put("price", p);
                ln.put("cprice", has);
            } catch (Exception ignore) { }
        }
    }

    /**
     * 通用选择器：一次拉列表 → 底部抽屉展示 → 回调选中 id/名称。
     * @param allowNone 是否允许"不选择"（客户可为散客）
     */
    public void pickEntity(final String title, final String url, final String nameKey,
                           final String subKey, final long currentId, final boolean allowNone,
                           final String noneLabel, final IdPick cb) {
        final MainActivity me = this;
        final LinearLayout c = k.col();
        c.addView(k.txt("加载中…", Kit.T_SM, th.DIM));
        showSheet(title, null, c);
        bg(() -> {
            JSONArray rows = null;
            String err = null;
            try {
                rows = Api.get(this, url).optJSONArray("rows");
                // v1.15.0 离线开单：成功拉取即覆盖缓存（带时间戳），供断网时回退选仓/选客户
                if (rows != null) OfflineDb.get(this).cachePut("ent:" + url, rows.toString());
            } catch (Exception e) { err = e.getMessage(); }
            if (err != null) {
                // v1.15.0 离线回退：网络失败时读取本地缓存，保证断网仍可开单选仓/选客户
                String cached = OfflineDb.get(this).cacheGet("ent:" + url);
                if (cached != null && !cached.isEmpty()) {
                    try { rows = new JSONArray(cached); err = null; } catch (Exception ignore) { }
                }
            }
            final JSONArray rs = rows;
            final String ee = err;
            ui(() -> {
                LinearLayout c2 = k.col();
                if (ee != null) {
                    c2.addView(k.txt(ee, Kit.T_SM, th.DANGER));
                    c2.addView(k.ghostBtn("重试", () -> pickEntity(title, url, nameKey, subKey, currentId, allowNone, noneLabel, cb)), k.fullTop(12));
                    if (sheetOpen) showSheet(title, null, c2);
                    return;
                }
                if (rs != null && ee == null && !Api.isOnline(me)) {
                    c2.addView(k.txt("离线模式：已加载本地缓存", Kit.T_MICRO, th.WARN), k.fullTop(4));
                }
                if (allowNone) {
                    LinearLayout r = k.row();
                    r.setPadding(k.dp(2), k.dp(12), k.dp(2), k.dp(12));
                    r.addView(IconView.badge(this, Ico.USER, th.DIM, XTheme.alpha(th.DIM, 0.14f), 34, 0.52f),
                        new LinearLayout.LayoutParams(k.dp(34), k.dp(34)));
                    LinearLayout mid = k.col();
                    LinearLayout.LayoutParams mp = new LinearLayout.LayoutParams(0, -2, 1f);
                    mp.leftMargin = k.dp(11);
                    mid.addView(k.strong(noneLabel, Kit.T_BODY, th.TXT));
                    mid.addView(k.txt("不记名，不影响库存与结算", Kit.T_MICRO, th.DIM));
                    r.addView(mid, mp);
                    if (currentId == 0) r.addView(k.tag("当前", th.OK));
                    k.tap(r, Kit.R_CTRL, () -> { hideSheet(); cb.onPick(0, ""); });
                    c2.addView(r);
                    c2.addView(k.divider());
                }
                if (rs == null || rs.length() == 0) {
                    c2.addView(k.emptyState(Ico.WAREHOUSE, "暂无数据",
                        "请先到网页端建立" + title.replace("选择", "") + "档案。", null, null));
                } else {
                    for (int i = 0; i < rs.length(); i++) {
                        final JSONObject o = rs.optJSONObject(i);
                        if (o == null) continue;
                        final long id = o.optLong("id");
                        final String nm = o.optString(nameKey, "—");
                        String sub = o.optString(subKey, "");
                        LinearLayout r = k.row();
                        r.setPadding(k.dp(2), k.dp(12), k.dp(2), k.dp(12));
                        r.addView(IconView.badge(this, Ico.WAREHOUSE, th.ACC, th.accSoft(), 34, 0.52f),
                            new LinearLayout.LayoutParams(k.dp(34), k.dp(34)));
                        LinearLayout mid = k.col();
                        LinearLayout.LayoutParams mp = new LinearLayout.LayoutParams(0, -2, 1f);
                        mp.leftMargin = k.dp(11);
                        mid.addView(k.strong(nm, Kit.T_BODY, th.TXT));
                        String[] parts = new String[0];
                        List<String> bits = new ArrayList<>();
                        if (sub != null && !sub.isEmpty() && !"null".equals(sub)) bits.add(sub);
                        String kind = o.optString("kind", "");
                        if (!kind.isEmpty()) bits.add(kindLabel(kind));
                        String code = o.optString("code", "");
                        if (!code.isEmpty()) bits.add("编号 " + code);
                        StringBuilder sb = new StringBuilder();
                        for (int j = 0; j < bits.size(); j++) { if (j > 0) sb.append(" · "); sb.append(bits.get(j)); }
                        mid.addView(k.txt(sb.length() == 0 ? "—" : sb.toString(), Kit.T_MICRO, th.DIM));
                        r.addView(mid, mp);
                        if (id == currentId) r.addView(k.tag("当前", th.OK));
                        k.tap(r, Kit.R_CTRL, () -> { hideSheet(); cb.onPick(id, nm); });
                        c2.addView(r);
                        c2.addView(k.divider());
                    }
                }
                if (sheetOpen) showSheet(title, rs == null ? null : ("共 " + rs.length() + " 条"), c2);
            });
        });
    }

    private static String kindLabel(String kind) {
        if ("hub".equals(kind)) return "中心库";
        if ("station".equals(kind)) return "服务站";
        if ("store".equals(kind)) return "门店";
        return kind;
    }

    // ==================== 账套切换 ====================

    public void showWorkspaceSheet() {
        LinearLayout c = k.col();
        c.addView(k.txt("当前：" + (activeWsName.isEmpty() ? "—" : activeWsName)
            + (needSetup ? "（未开账）" : ""), Kit.T_SM, th.SUB), k.full(6));
        if (wsCache.isEmpty()) {
            c.addView(k.txt("暂无其他账套", Kit.T_SM, th.DIM), k.full(6));
        }
        for (JSONObject w : wsCache) {
            final long id = w.optLong("id");
            String nm = w.optString("name");
            String rl = roleLabel(w.optString("role", ""));
            boolean ini = "initial".equals(w.optString("status"));
            boolean cur = id == activeWsId;
            LinearLayout row = k.row();
            row.setPadding(k.dp(2), k.dp(11), k.dp(2), k.dp(11));
            LinearLayout mid = k.col();
            mid.addView(k.strong(nm, Kit.T_BODY, th.TXT));
            mid.addView(k.txt((rl.isEmpty() ? "" : rl + " · ") + (ini ? "未开账" : "经营中"), Kit.T_MICRO, th.DIM));
            row.addView(mid, new LinearLayout.LayoutParams(0, -2, 1f));
            if (cur) row.addView(k.tag("当前", th.OK));
            if (!cur) k.tap(row, 12f, () -> switchWorkspace(id, nm, w.optString("role", ""), ini));
            c.addView(row, k.full(0));
            c.addView(k.divider());
        }
        c.addView(k.ghostBtn("＋ 新建账套", this::createWorkspace), k.fullTop(14));
        showSheet("切换账套", "不同账套数据完全隔离", c);
    }

    private void switchWorkspace(long id, String name, String role, boolean initial) {
        hideSheet();
        bg(() -> {
            try {
                JSONObject b = new JSONObject();
                b.put("workspace_id", id);
                Api.post(this, "/api/workspaces/switch", b);
                ui(() -> {
                    activeWsId = id; activeWsName = name; activeRole = role; needSetup = initial;
                    Api.saveWorkspace(this, id, name, role, initial);
                    alertCount = 0;
                    if (initial) { nav("setup"); }
                    else { loadMe(); toast("已切换到「" + name + "」"); }
                });
            } catch (Exception e) { ui(() -> toastErr(e)); }
        });
    }

    public void createWorkspace() {
        hideSheet();
        android.widget.EditText nm = k.field("如：分公司 / 新门店");
        LinearLayout c = k.col();
        c.addView(k.txt("账套名称", Kit.T_SM, th.SUB), k.full(6));
        c.addView(nm, k.full(14));
        c.addView(k.primaryBtn("创建账套", () -> {
            String name = nm.getText().toString().trim();
            if (name.isEmpty()) { toast("请输入账套名称"); return; }
            hideSheet();
            bg(() -> {
                try {
                    JSONObject b = new JSONObject();
                    b.put("name", name);
                    b.put("type", "company");
                    Api.post(this, "/api/workspaces", b);
                    ui(() -> { toast("账套已创建"); loadMe(); });
                } catch (Exception e) { ui(() -> toastErr(e)); }
            });
        }));
        showSheet("新建账套", "开账后可再补充行业与期初", c);
    }

    // ==================== 主题抽屉 ====================

    public void showThemeSheet() {
        LinearLayout c = k.col();
        c.addView(k.txt("主题在手机与网页之间自动同步，换一处两边都变。", Kit.T_MICRO, th.DIM), k.full(12));
        String cur = themePref();
        for (int i = 0; i < XTheme.IDS.length; i++) {
            final String id = XTheme.IDS[i];
            final String name = XTheme.NAMES[i];
            final String kind = XTheme.KINDS[i];
            boolean sel = id.equals(cur);
            LinearLayout row = k.row();
            row.setPadding(k.dp(2), k.dp(11), k.dp(2), k.dp(11));

            // 主题预览色卡：三色叠放，直观展示该主题主色与底色
            FrameLayout swatch = new FrameLayout(this);
            int[] pal = XTheme.swatchOf(id, this);
            swatch.setBackground(k.round(9, pal[0]));
            View accent = new View(this);
            accent.setBackground(k.round(3, pal[1]));
            FrameLayout.LayoutParams ap = new FrameLayout.LayoutParams(k.dp(12), k.dp(12));
            ap.gravity = Gravity.BOTTOM | Gravity.END;
            ap.bottomMargin = k.dp(4); ap.rightMargin = k.dp(4);
            swatch.addView(accent, ap);
            LinearLayout.LayoutParams swp = new LinearLayout.LayoutParams(k.dp(34), k.dp(34));
            swp.rightMargin = k.dp(12);
            row.addView(swatch, swp);

            LinearLayout mid = k.col();
            mid.addView(k.strong(name, Kit.T_BODY, th.TXT));
            String sub = "auto".equals(id)
                ? kind + "（当前" + (XTheme.isDarkId(this, "auto") ? "深色" : "浅色") + "）"
                : kind + "体系";
            mid.addView(k.txt(sub, Kit.T_MICRO, th.DIM));
            row.addView(mid, new LinearLayout.LayoutParams(0, -2, 1f));
            if (sel) {
                IconView ck = new IconView(this, Ico.CHECK_C, th.ACC, k.dp(20), 1.1f);
                row.addView(ck, new LinearLayout.LayoutParams(k.dp(20), k.dp(20)));
            } else {
                k.tap(row, 12f, () -> { hideSheet(); setTheme(id); toast("已切换：" + name); });
            }
            c.addView(row, k.full(0));
            c.addView(k.divider());
        }
        showSheet("外观主题", th.subtitle(), c);
    }

    // ==================== 待办中心（v3.27：与网页端同源 /api/reports/todos） ====================

    /** 待办项 page 字段（网页端口径）→ 手机端路由（二级页 push，自带返回） */
    private void openTodo(String page) {
        if (page == null) { push("dash", null); return; }
        switch (page) {
            case "batches": push("inventory", "batches"); break;
            case "stocktakes": push("inventory", "stocktake"); break;
            case "transfer": push("inventory", "transfer"); break;
            case "inventory": push("inventory", "inventory"); break;
            case "sale": push("order", null); break;
            case "purchase": push("purchase", null); break;
            case "reorder": push("reorder", null); break;
            case "returns": push("returns", null); break;
            case "assemble": push("assemble", null); break;
            case "crm": push("crm", null); break;
            case "machines": push("machines", null); break;
            case "reports": push("reports", null); break;
            case "finance": push("finance", "aging"); break;
            case "fpq": push("fpq", null); break;
            case "service": push("service", null); break;
            default: push("dash", null); break;
        }
    }

    /** 模块关闭时拦截跳转，避免进入空页面（与网页端 pageEnabled 同语义） */
    private boolean todoAllowed(String page) {
        if (page == null) return true;
        switch (page) {
            case "batches": case "stocktakes": case "transfer": case "inventory":
            case "assemble":
                return moduleOn("inventory");
            case "purchase": return moduleOn("purchase");
            case "reorder": return moduleOn("purchase");
            case "sale": return moduleOn("sale");
            case "crm": return moduleOn("crm");
            case "machines": return moduleOn("machines");
            case "reports": return moduleOn("reports");
            case "finance": return moduleOn("finance");
            case "fpq": return moduleOn("finance");
            case "invoice": return moduleOn("finance");
            case "service": return moduleOn("service");
            default: return true;
        }
    }

    public void showAlertSheet() {
        LinearLayout c = k.col();
        c.addView(k.txt("正在汇总待办…", Kit.T_SM, th.DIM));
        showSheet("今日待办", activeWsName, c);
        bg(() -> {
            JSONObject o = null;
            try { o = Api.get(this, "/api/reports/todos"); } catch (Exception ignore) { }
            final JSONObject oo = o;
            ui(() -> {
                LinearLayout c2 = k.col();
                if (oo == null) {
                    alertCount = 0;
                    if (topBar != null && stack.size() == 1) refreshTopBar();
                    c2.addView(k.txt("待办加载失败", Kit.T_SM, th.DANGER));
                    c2.addView(k.ghostBtn("重试", this::showAlertSheet), k.fullTop(12));
                    if (sheetOpen) showSheet("今日待办", null, c2);
                    return;
                }
                JSONArray items = oo.optJSONArray("items");
                int total = oo.optInt("total", 0);
                int kinds = oo.optInt("kinds", 0);
                double amount = oo.optDouble("amount", 0);
                alertCount = total;
                if (topBar != null && stack.size() == 1) refreshTopBar();

                if (items == null || items.length() == 0) {
                    c2.addView(k.emptyState(Ico.CHECK_C, "今日无待办",
                        "库存、单据、批次、客户跟进都处于正常状态。", null, null));
                } else {
                    c2.addView(k.txt(Mob.dash(oo.optString("day", "")) + " · " + kinds + " 类 " + total + " 件"
                        + (amount > 0 ? " · 涉款 " + k.money(amount) : ""), Kit.T_MICRO, th.DIM), k.full(12));
                    LinearLayout card = k.card();
                    for (int i = 0; i < items.length(); i++) {
                        final JSONObject it = items.optJSONObject(i);
                        if (it == null) continue;
                        if (i > 0) card.addView(k.divider());
                        String lv = it.optString("level", "info");
                        int color = "danger".equals(lv) ? th.DANGER : ("warn".equals(lv) ? th.WARN : th.BLUE);
                        String icon = "danger".equals(lv) ? Ico.ALERT : ("warn".equals(lv) ? Ico.CLOCK : Ico.INFO);
                        double amt = it.optDouble("amount", 0);
                        final String pg = it.optString("page", "dash");
                        boolean allowed = todoAllowed(pg);
                        String sub = Mob.dash(it.optString("hint", ""))
                            + (amt > 0 ? " · 涉款 " + k.money(amt) : "")
                            + (allowed ? "" : "（该模块已关闭）");
                        LinearLayout row = k.listRow(icon, allowed ? color : th.DIM,
                            it.optString("label", "待办"), sub,
                            "×" + it.optInt("count", 0), null);
                        k.tap(row, Kit.R_CTRL, () -> {
                            hideSheet();
                            if (!allowed) { toast("「" + labelOfModule(pg) + "」模块已在功能模块中关闭"); return; }
                            // 「低库存商品」待办的意图是补货而非查看库存（其后端 hint 本就写「建议补货」）→ 直达智能补货屏
                            if ("low_stock".equals(it.optString("key"))) { push("reorder", null); return; }
                            openTodo(pg);
                        });
                        card.addView(row);
                    }
                    c2.addView(card, k.full(12));
                    c2.addView(k.txt("点击任一项直达对应页面处理，口径与网页端完全一致。", Kit.T_MICRO, th.DIM));
                }
                if (sheetOpen) showSheet("今日待办", total > 0 ? ("共 " + total + " 件待处理") : "全部已处理", c2);
            });
        });
    }

    private static String labelOfModule(String page) {
        if (page == null) return "该";
        switch (page) {
            case "batches": case "stocktakes": case "transfer": case "inventory": return "库存管理";
            case "purchase": return "采购进货";
            case "reorder": return "智能补货";
            case "crm": return "客户关系";
            case "machines": return "整机档案";
            case "reports": return "报表分析";
            case "finance": return "财务管理";
            case "fpq": return "在线收款";
            case "invoice": return "发票核销";
            case "service": return "售后工单";
            case "returns": return "退货办理";
            case "assemble": return "组装拆卸";
            default: return "该";
        }
    }

    // ==================== 品牌标记 ====================

    /** 商务线条 Logo（代码绘制：暗底圆角 + 红描边菱形 + 白色递增结存折线） */
    public View mark(final int dpSize) {
        final int box = k.dp(dpSize);
        final boolean lightBg = th.light;
        return new View(this) {
            @Override protected void onDraw(android.graphics.Canvas c) {
                float s = Math.min(getWidth(), getHeight());
                android.graphics.Paint bg = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
                bg.setColor(lightBg ? XTheme.mix(th.ACC, 0xFF000000, 0.86f) : 0xFF0A0B0E);
                android.graphics.RectF b = new android.graphics.RectF(0, 0, s, s);
                float r = s * 0.28f;
                c.drawRoundRect(b, r, r, bg);

                float cx = s / 2f, cy = s / 2f, d = s * 0.30f;
                android.graphics.Paint line = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
                line.setStyle(android.graphics.Paint.Style.STROKE);
                line.setStrokeWidth(Math.max(1f, s * 0.075f));
                line.setStrokeCap(android.graphics.Paint.Cap.ROUND);
                line.setStrokeJoin(android.graphics.Paint.Join.ROUND);
                line.setColor(th.ACC);
                android.graphics.Path dia = new android.graphics.Path();
                dia.moveTo(cx, cy - d); dia.lineTo(cx + d, cy); dia.lineTo(cx, cy + d); dia.lineTo(cx - d, cy);
                dia.close();
                c.drawPath(dia, line);

                android.graphics.Paint w = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
                w.setStyle(android.graphics.Paint.Style.STROKE);
                w.setStrokeWidth(Math.max(1f, s * 0.078f));
                w.setStrokeCap(android.graphics.Paint.Cap.ROUND);
                w.setStrokeJoin(android.graphics.Paint.Join.ROUND);
                w.setColor(0xFFFFFFFF);
                // 递增结存台阶（进 → 销 → 存）
                float x0 = cx - d * 0.58f, x2 = cx + d * 0.10f, x3 = cx + d * 0.58f;
                float yB = cy + d * 0.30f, yT = cy - d * 0.26f;
                android.graphics.Path st = new android.graphics.Path();
                st.moveTo(x0, yB);
                st.lineTo(x0 + (x2 - x0) * 0.45f, yB);
                st.lineTo(x0 + (x2 - x0) * 0.45f, cy + d * 0.02f);
                st.lineTo(x2, cy + d * 0.02f);
                st.lineTo(x2, yT);
                st.lineTo(x3, yT);
                c.drawPath(st, w);
            }
        };
    }

    public FrameLayout overlay() { return overlayHost; }

    /** 供页面在构建期间写入顶栏右侧自定义动作 */
    public void setHeaderExtra(View v) {
        if (topBar == null) return;
        // 二级页的可选动作插在标题右侧
        if (stack.size() > 1) topBar.addView(v);
    }
}
