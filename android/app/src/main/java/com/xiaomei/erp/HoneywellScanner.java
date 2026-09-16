package com.xiaomei.erp;

import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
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

    private static HoneywellScanner inst;
    public static synchronized HoneywellScanner get() {
        if (inst == null) inst = new HoneywellScanner();
        return inst;
    }

    private Activity ctx;
    private OnBarcode cb;
    private final Handler ui = new Handler(Looper.getMainLooper());

    private boolean sdkMode = false;        // 是否成功发起 AidcManager（真 SDK 路径）
    private boolean dataIntentMode = false; // 是否注册了 Data Intent 接收器

    // —— AidcManager 反射句柄（无 AAR 时恒为 null）——
    private Object aidcManager;   // com.honeywell.aidc.AidcManager
    private Object barcodeReader; // com.honeywell.aidc.BarcodeReader
    private boolean claimed = false;

    // —— Data Intent 兜底 ——
    private BroadcastReceiver diReceiver;
    // 常见 Action 候选：覆盖 EDA51 不同固件 / 用户自定义配置
    private static final String[] DI_ACTIONS = new String[]{
        "com.honeywell.scan.broadcast",
        "com.honeywell.android.intent.action.BARCODE_DATA",
        "com.honeywell.ssp.action",
        "com.honeywell.scantointent.intent.action",
        "com.xiaomei.erp.scan"
    };
    // Extra Key 候选：取第一个非空字符串
    private static final String[] DI_EXTRA_KEYS = new String[]{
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
        this.ctx = a;
        this.cb = callback;
        // ① 真 SDK（反射，无 AAR 时静默失败）→ ② Data Intent（兜底，零依赖）
        tryInitAidc();
        tryInitDataIntent(a);
    }

    public boolean isAvailable() { return sdkMode || dataIntentMode; }

    /** 返回当前生效模式，便于界面提示与排障 */
    public String mode() {
        if (sdkMode && dataIntentMode) return "aidc+data-intent";
        if (sdkMode) return "aidc";
        if (dataIntentMode) return "data-intent";
        return "none";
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
                    } catch (Exception e) {
                        claimed = false; // claim 失败 → 真 SDK 收不到事件，靠 Data Intent 兜底
                    }
                }
                return null;
            };
            Object createdCb = Proxy.newProxyInstance(
                createdCbCls.getClassLoader(), new Class[]{createdCbCls}, createdH);

            Method create = aidcMgrCls.getMethod("create", Context.class, createdCbCls);
            create.invoke(null, ctx, createdCb);
            sdkMode = true; // 已成功发起（onCreated 异步绑定服务；失败也有 Data Intent 兜底）
        } catch (Throwable t) {
            // 无 AAR / 反射失败：静默降级，不影响 Data Intent 路径
            sdkMode = false;
        }
    }

    // ============================================================
    // ② Data Intent 兜底（零 AAR，EDA51 出厂即支持）
    // ============================================================
    private boolean tryInitDataIntent(Context a) {
        diReceiver = new BroadcastReceiver() {
            @Override public void onReceive(Context c, Intent i) {
                String code = pickExtra(i);
                if (code != null && !code.isEmpty()) dispatch(code);
            }
        };
        IntentFilter f = new IntentFilter();
        for (String act : DI_ACTIONS) f.addAction(act);
        try {
            if (Build.VERSION.SDK_INT >= 33) {
                a.registerReceiver(diReceiver, f, Context.RECEIVER_EXPORTED);
            } else {
                a.registerReceiver(diReceiver, f);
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
