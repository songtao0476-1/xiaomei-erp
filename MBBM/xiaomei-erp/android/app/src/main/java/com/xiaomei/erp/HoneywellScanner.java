package com.xiaomei.erp;

import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.annotation.SuppressLint;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;

import java.lang.reflect.InvocationHandler;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.List;

/**
 * 霍尼韦尔 EDA51 硬件扫码管理器（双引擎，自动降级）
 *
 * 设计目标：让小莓ERP 安卓端在 EDA51 工业手持终端上「默认调用硬件扫描引擎」——
 * 按设备自带扫描键即解码，无需外接扫码枪、无需摄像头预览。
 *
 * 两条官方路径并存（互不冲突，靠同码去重防止双发）：
 *   ① Honeywell AIDC SDK（com.honeywell.aidc.AidcManager / BarcodeReader）
 *      —— 真 SDK，需将 Honeywell SDK 的 AAR 放进 app/libs/ 并在 build.gradle 加
 *         implementation files('libs/honeywell-aidc.aar')。本类用【反射】调用，
 *         编译期不依赖 AAR：app/libs 没有 AAR 时 Class.forName 直接失败 → 自动走 ②，
 *         现有构建零破坏。首长日后把 AAR 放进去即自动启用真 SDK，无需改业务代码。
 *   ② Data Intent 兜底（零 AAR）
 *      —— EDA51 出厂预装扫描服务，在「Honeywell 设置 → Scanning → Internal Scanner →
 *         Default profile → Data Processing Settings → Data Intent」勾选并配置
 *         Action / Extra Key 后，扫码结果通过系统广播发到 App。本类已监听一组
 *         常见 Action 与 Extra Key（覆盖不同固件 / 配置），设备侧任配其一即可。
 *
 * 接入（业务侧）：
 *   MainActivity 在生命周期里 init / onResume / onPause / onDestroy 串联本类；
 *   当前前台屏通过 MainActivity.setScanConsumer(code -> ...) 注册自己的处理逻辑。
 *
 * 反双重触发：EDA51 若「Wedge 未关 + Data Intent 已开」，同一扫可能既敲进 EditText
 *   又走广播，故 dispatch 做 400ms 同码去重；claim 成功（SDK 模式）后扫描键归 SDK，
 *   Wedge 自动失效，自然只剩单路。
 */
public class HoneywellScanner {

    /** 扫码结果回调 */
    public interface OnBarcode {
        void onBarcode(String code);
    }

    // 仅持有 ApplicationContext（见 init），进程级单例可安全静态引用，不会泄漏 Activity
    @SuppressLint("StaticFieldLeak")
    private static HoneywellScanner inst;
    public static synchronized HoneywellScanner get() {
        if (inst == null) inst = new HoneywellScanner();
        return inst;
    }

    private Context ctx;
    private OnBarcode cb;
    private final Handler ui = new Handler(Looper.getMainLooper());

    private boolean sdkMode = false;        // 真 SDK 是否真正 claim 成功并投递解码（≠ 仅发起绑定）
    private boolean dataIntentMode = false; // 是否注册了 Data Intent 接收器

    // —— Data Intent 统计（供「EDA51 扫码」设置页自检 / 排障）——
    private int diCount = 0;                // 累计收到的广播解码次数
    private long lastDiTs = 0;             // 末次收到广播的时间戳（ms）

    // —— AidcManager 反射句柄（无 AAR 时恒为 null）——
    private Object aidcManager;   // com.honeywell.aidc.AidcManager
    private Object barcodeReader; // com.honeywell.aidc.BarcodeReader
    private boolean claimed = false;

    // —— Data Intent 兜底 ——
    private BroadcastReceiver diReceiver;
    // 常见 Action 候选（按命中概率排序）：覆盖 EDA51 / Dolphin / 通用 Honeywell 固件
    //   ① com.honeywell.decode.intent.action.BARCODE_DATA —— Honeywell 通用 Data Intent 默认（用户在
    //      设备「Honeywell 设置 → Internal Scanner → Data Processing → Data Intent」勾选后常用此 Action）
    //   ② <包名>.honeywell.barcode.DATA —— Honeywell Data Collection 服务按宿主包名派生的标准 Action
    //   ③ 其它历史/自定义 Action（含本 App 自留 com.xiaomei.erp.scan，便于联调）
    private static final String[] DI_ACTIONS = new String[]{
        "com.honeywell.decode.intent.action.BARCODE_DATA",
        "<PKG>.honeywell.barcode.DATA",
        "com.honeywell.barcode.intent.action.BARCODE_DATA",
        "com.honeywell.android.intent.action.BARCODE_DATA",
        "com.honeywell.scan.broadcast",
        "com.honeywell.ssp.action",
        "com.honeywell.scantointent.intent.action",
        "com.xiaomei.erp.scan"
    };
    // Extra Key 候选（按命中概率排序）：取第一个非空字符串
    private static final String[] DI_EXTRA_KEYS = new String[]{
        "com.honeywell.decode.intent.extra.BARCODE_STRING",
        "com.honeywell.decode.intent.extra.BARCODE_DATA",
        "com.honeywell.decode.intent.extra.SCAN_DATA",
        "data",
        "com.honeywell.android.intent.extra.BARCODE_STRING",
        "com.honeywell.android.intent.extra.BARCODE_DATA",
        "scan_result",
        "barcode_string",
        "barcode"
    };

    // —— 同码去重（防 Wedge+Intent 双发）——
    private long lastTs = 0;
    private String lastCode = "";

    public void init(Activity a, OnBarcode callback) {
        // 仅保留 ApplicationContext：静态单例若持有 Activity 会导致整个 Activity 无法被回收（内存泄漏）
        this.ctx = a.getApplicationContext();
        this.cb = callback;
        // ① 真 SDK（反射，无 AAR 时静默失败）→ ② Data Intent（兜底，零依赖）
        tryInitAidc();
        tryInitDataIntent(a);
    }

    public boolean isAvailable() { return sdkMode || dataIntentMode; }

    /**
     * 静态探测：Honeywell AIDC 真 SDK（com.honeywell.aidc.*）是否在 classpath 上。
     * 即：app/libs/ 下是否已放入 honeywell-aidc.aar 并经 build.gradle 引入。
     * 不改任何运行态，仅供「EDA51 扫码」设置页展示「真引擎就绪 / 仅 Data Intent」。
     */
    public static boolean isAidcSdkPresent() {
        try {
            Class.forName("com.honeywell.aidc.AidcManager");
            return true;
        } catch (Throwable t) {
            return false;
        }
    }

    /** 返回当前生效模式，便于界面提示与排障 */
    public String mode() {
        if (sdkMode && dataIntentMode) return "aidc+data-intent";
        if (sdkMode) return "aidc";
        if (dataIntentMode) return "data-intent";
        return "none";
    }

    // ============================================================
    // 统计 / 诊断（供「EDA51 扫码」设置页）
    // ============================================================
    public int getDiCount() { return diCount; }

    /** 距末次收到 Data Intent 广播的秒数；从未收到返回 -1 */
    public long getLastDiAgoSec() {
        if (lastDiTs == 0) return -1;
        return (System.currentTimeMillis() - lastDiTs) / 1000;
    }

    /** 本 App 期望的 Data Intent 配置（与 tryInitDataIntent 注册的动作/键一致），便于排障对照 */
    public String[] expectedDiActions(Context a) {
        if (a == null) return DI_ACTIONS;
        String[] out = new String[DI_ACTIONS.length];
        for (int i = 0; i < DI_ACTIONS.length; i++) {
            out[i] = "<PKG>.honeywell.barcode.DATA".equals(DI_ACTIONS[i])
                ? a.getPackageName() + ".honeywell.barcode.DATA" : DI_ACTIONS[i];
        }
        return out;
    }

    public String expectedDiExtra() { return DI_EXTRA_KEYS[0]; }

    /**
     * 一键自动配置 EDA51 的 Data Intent（免焦点高级模式）。
     * 发送 Honeywell 解码服务公认的「设置默认 Intent」广播，把设备解码结果定向到本 App 的
     * 标准 Action / ExtraKey。若固件不支持该广播则为空操作（不抛异常），此时请改用设备手动配置。
     * 返回 true 表示广播已发出（不代表设备一定生效）。
     */
    public boolean configureDataIntent(Context a) {
        if (a == null) return false;
        try {
            String action = "com.honeywell.decode.intent.action.BARCODE_DATA";
            String extra  = "com.honeywell.decode.intent.extra.BARCODE_STRING";
            // ① 通用「设置默认 Intent」广播（多固件通用写法）
            Intent set = new Intent("com.honeywell.decode.intent.action.SET_DEFAULT_INTENT");
            set.putExtra("com.honeywell.decode.intent.extra.SEND_DECODE_BROADCAST", true);
            set.putExtra("com.honeywell.decode.intent.extra.INTENT_ACTION", action);
            set.putExtra("com.honeywell.decode.intent.extra.INTENT_BARCODE_STRING_TAG", extra);
            set.putExtra("com.honeywell.decode.intent.extra.INTENT_BARCODE_DATA_TAG",
                "com.honeywell.decode.intent.extra.BARCODE_DATA");
            a.sendBroadcast(set);
            // ② 包名派生 Action 也一并配置（Data Collection 服务）
            Intent set2 = new Intent("com.honeywell.decode.intent.action.SET_DEFAULT_INTENT");
            set2.putExtra("com.honeywell.decode.intent.extra.SEND_DECODE_BROADCAST", true);
            set2.putExtra("com.honeywell.decode.intent.extra.INTENT_ACTION",
                a.getPackageName() + ".honeywell.barcode.DATA");
            set2.putExtra("com.honeywell.decode.intent.extra.INTENT_BARCODE_STRING_TAG", extra);
            a.sendBroadcast(set2);
            return true;
        } catch (Exception ignore) {
            return false;
        }
    }

    // ============================================================
    // ① AidcManager 反射接入（需 com.honeywell.aidc.* AAR）
    // ============================================================
    private void tryInitAidc() {
        try {
            final Class<?> aidcMgrCls = Class.forName("com.honeywell.aidc.AidcManager");
            final Class<?> createdCbCls = Class.forName("com.honeywell.aidc.AidcManager$CreatedCallback");
            final Class<?> readerCls = Class.forName("com.honeywell.aidc.BarcodeReader");
            final Class<?> listenerCls = Class.forName("com.honeywell.aidc.BarcodeReader$BarcodeListener");

            // 监听实现：onBarcodeRead(BarcodeReadEvent) → event.getBarcodeData()
            final InvocationHandler listenerH = (proxy, method, args) -> {
                if ("onBarcodeRead".equals(method.getName()) && args != null && args.length >= 1) {
                    Object ev = args[0];
                    try {
                        Method getData = ev.getClass().getMethod("getBarcodeData");
                        Object d = getData.invoke(ev);
                        if (d instanceof String) dispatch((String) d);
                    } catch (Exception ignore) { /* 事件结构不符则忽略 */ }
                }
                return null;
            };
            Object listener = Proxy.newProxyInstance(
                listenerCls.getClassLoader(), new Class[]{listenerCls}, listenerH);

            // 创建回调：onCreated(AidcManager) → createBarcodeReader → claim → addBarcodeListener
            final InvocationHandler createdH = (proxy, method, args) -> {
                if ("onCreated".equals(method.getName()) && args != null && args.length >= 1) {
                    try {
                        Object mgr = args[0];
                        Object r = aidcMgrCls.getMethod("createBarcodeReader").invoke(mgr);
                        readerCls.getMethod("claim").invoke(r);
                        readerCls.getMethod("addBarcodeListener", listenerCls).invoke(r, listener);
                        aidcManager = mgr;
                        barcodeReader = r;
                        claimed = true;
                        sdkMode = true; // 仅在此处（claim + 监听真正成功后）置真，避免误报 AIDC 已接入
                        configureReader(r, readerCls);
                    } catch (Exception e) {
                        claimed = false;   // claim 失败 → 真 SDK 收不到事件，靠 Data Intent 兜底
                        sdkMode = false;
                    }
                }
                return null;
            };
            Object createdCb = Proxy.newProxyInstance(
                createdCbCls.getClassLoader(), new Class[]{createdCbCls}, createdH);

            Method create = aidcMgrCls.getMethod("create", Context.class, createdCbCls);
            create.invoke(null, ctx, createdCb);
            // onCreated 异步且 claim 可能失败；真正可用于投递的 sdkMode 在 onCreated 内 claim 成功后才置 true。
        } catch (Throwable t) {
            // 无 AAR / 反射失败：静默降级，不影响 Data Intent 路径
            sdkMode = false;
        }
    }

    /**
     * claim 成功后对 BarcodeReader 做保守配置（反射，键名来自 Honeywell AIDC SDK 文档常量）。
     * 目标：确保 EDA51 硬件扫描键生效、扫码灯/瞄准可见。任一属性设置失败均被忽略，
     * 绝不因配置异常而阻断解码——默认值在 EDA51 上本身即可工作。
     */
    private void configureReader(Object reader, Class<?> readerCls) {
        // 触发模式：2 = AUTO_CONTROL（硬件键 + 瞄准协同），对应 SDK 常量 TRIGGER_CONTROL_MODE_AUTO。
        // 默认即为 ENABLED(1)，这里显式置 AUTO 以覆盖个别固件把默认改成了 DISABLED(0) 的情况。
        guardedSetProperty(reader, readerCls, "trigger.control_mode", 2);
        // 解码后软提示音
        guardedSetProperty(reader, readerCls, "decode.audio_feedback", true);
    }

    private void guardedSetProperty(Object reader, Class<?> readerCls, String key, Object value) {
        try {
            readerCls.getMethod("setProperty", String.class, Object.class).invoke(reader, key, value);
        } catch (Exception ignore) { /* 属性不支持则忽略 */ }
    }

    // ============================================================
    // ② Data Intent 兜底（零 AAR，EDA51 出厂即支持）
    // ============================================================
    private boolean tryInitDataIntent(Context a) {
        diReceiver = new BroadcastReceiver() {
            @Override public void onReceive(Context c, Intent i) {
                String code = pickExtra(i);
                if (code != null && !code.isEmpty()) {
                    diCount++;
                    lastDiTs = System.currentTimeMillis();
                    dispatch(code);
                }
            }
        };
        IntentFilter f = new IntentFilter();
        for (String act : DI_ACTIONS) {
            // <PKG>.honeywell.barcode.DATA 按宿主包名派生，覆盖 Honeywell Data Collection 服务
            if ("<PKG>.honeywell.barcode.DATA".equals(act) && a != null) {
                f.addAction(ctx.getPackageName() + ".honeywell.barcode.DATA");
            } else {
                f.addAction(act);
            }
        }
        try {
            if (Build.VERSION.SDK_INT >= 33) {
                ctx.registerReceiver(diReceiver, f, Context.RECEIVER_EXPORTED);
            } else {
                ctx.registerReceiver(diReceiver, f);
            }
            dataIntentMode = true;
            return true;
        } catch (Exception e) {
            diReceiver = null;
            return false;
        }
    }

    private String pickExtra(Intent i) {
        if (i == null) return null;
        for (String k : DI_EXTRA_KEYS) {
            String v = i.getStringExtra(k);
            if (v != null && !v.isEmpty()) return v.trim();
        }
        // 兜底：遍历所有 extra，取第一个非空字符串
        android.os.Bundle b = i.getExtras();
        if (b != null) {
            for (String k : b.keySet()) {
                Object o = b.get(k);
                if (o instanceof String && !((String) o).isEmpty()) return ((String) o).trim();
            }
        }
        return null;
    }

    // ============================================================
    // 生命周期串联（由 MainActivity 调用）
    // ============================================================
    public void onResume() {
        if (sdkMode && barcodeReader != null && !claimed) {
            try { barcodeReader.getClass().getMethod("claim").invoke(barcodeReader); claimed = true; }
            catch (Exception ignore) { }
        }
    }

    public void onPause() {
        if (sdkMode && barcodeReader != null) {
            try { barcodeReader.getClass().getMethod("release").invoke(barcodeReader); claimed = false; }
            catch (Exception ignore) { }
        }
    }

    public void onDestroy() {
        try { if (barcodeReader != null) barcodeReader.getClass().getMethod("close").invoke(barcodeReader); }
        catch (Exception ignore) { }
        try { if (aidcManager != null) aidcManager.getClass().getMethod("close").invoke(aidcManager); }
        catch (Exception ignore) { }
        if (diReceiver != null && ctx != null) {
            try { ctx.unregisterReceiver(diReceiver); } catch (Exception ignore) { }
        }
        diReceiver = null;
        barcodeReader = null;
        aidcManager = null;
        claimed = false;
        sdkMode = false;
        dataIntentMode = false;
    }

    // ============================================================
    // 结果分发（主线程 + 同码去重）
    // ============================================================
    private void dispatch(final String code) {
        long now = System.currentTimeMillis();
        if (code.equals(lastCode) && now - lastTs < 400) return; // 去重
        lastTs = now;
        lastCode = code;
        final String c = code;
        ui.post(() -> { if (cb != null) cb.onBarcode(c); });
    }
}
