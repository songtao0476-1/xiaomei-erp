package com.xiaomei.erp;

import android.Manifest;
import android.app.Activity;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothSocket;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.annotation.SuppressLint;
import android.os.Build;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/**
 * 小莓ERP —— 打印中心（v1.15.0）
 *
 * · 蓝牙打印机扫描 / 配对设备列表 / 连接管理（Android 12+ 运行时 BLUETOOTH_SCAN/CONNECT）
 * · 打印：单据（销售/采购）、条码标签（Code128）、物料卡
 * · 协议：EscPos 指令生成（文本子集 + 位图光栅）
 * · 无实体打印机时提供「模拟打印」——生成指令字节流 hex 保存到中间产物目录供验证
 * · 打印历史（本地 SQLite）
 */
public final class ScreenPrint {

    private static final UUID SPP_UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");

    public static View build(final MainActivity h) {
        final XTheme th = h.th; final Kit k = h.k;
        final OfflineDb db = OfflineDb.get(h);

        final LinearLayout col = k.page();
        col.setPadding(k.dp(16), k.dp(12), k.dp(16), k.dp(14));

        // ==================== 蓝牙状态 + 权限 ====================
        final TextView stateTv = k.txt("蓝牙状态检测中…", Kit.T_SM, th.SUB);
        col.addView(stateTv, k.full(4));

        LinearLayout devCard = k.card();
        final LinearLayout devList = k.col();
        devCard.addView(devList);
        col.addView(devCard, k.full(12));

        // ==================== 打印入口 ====================
        col.addView(k.sectionHeader("打印", "选择打印内容", null));
        LinearLayout card = k.card();
        card.setPadding(k.dp(8), k.dp(6), k.dp(8), k.dp(6));
        card.addView(k.listRow(Ico.RECEIPT, th.ACC, "打印销售单", "单据头 + 明细 + 合计 + 签字区", null,
            () -> printSales(h, db)));
        card.addView(k.divider());
        card.addView(k.listRow(Ico.SCAN, th.BLUE, "打印条码标签", "商品条码(Code128) + 名称 + 价格", null,
            () -> printLabel(h, db)));
        card.addView(k.divider());
        card.addView(k.listRow(Ico.BOX, th.GREEN, "打印物料卡", "物料名称 / 编码 / 规格 / 售价", null,
            () -> printMaterial(h, db)));
        card.addView(k.divider());
        card.addView(k.listRow(Ico.CHECK, th.WARN, "模拟打印（验证指令流）",
            "无打印机时生成 ESC/POS 字节流 hex 文件", null,
            () -> simulatePrint(h, db)));
        col.addView(card, k.full(12));

        // ==================== 打印历史 ====================
        col.addView(k.sectionHeader("打印历史", "最近 100 条", null));
        LinearLayout hisCard = k.card();
        final LinearLayout hisList = k.col();
        hisCard.addView(hisList);
        col.addView(hisCard, k.full(12));

        h.setRefresh(() -> { renderDevices(h, db, stateTv, devList, devCard, hisList); h.doneRefresh(); });
        h.bg(() -> {
            ensurePermissions(h);
            h.ui(() -> renderDevices(h, db, stateTv, devList, devCard, hisList));
        });
        return k.scroll(col);
    }

    // ==================== 权限 ====================

    private static void ensurePermissions(Activity act) {
        List<String> need = new ArrayList<>();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            if (act.checkSelfPermission(Manifest.permission.BLUETOOTH_SCAN) != PackageManager.PERMISSION_GRANTED)
                need.add(Manifest.permission.BLUETOOTH_SCAN);
            if (act.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED)
                need.add(Manifest.permission.BLUETOOTH_CONNECT);
        } else {
            if (act.checkSelfPermission(Manifest.permission.BLUETOOTH) != PackageManager.PERMISSION_GRANTED)
                need.add(Manifest.permission.BLUETOOTH);
            if (act.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED)
                need.add(Manifest.permission.ACCESS_FINE_LOCATION);
        }
        if (!need.isEmpty()) {
            act.requestPermissions(need.toArray(new String[0]), 7701);
        }
    }

    /** 是否已具备蓝牙连接/读取权限（API31+ 为 BLUETOOTH_CONNECT，旧版为 BLUETOOTH） */
    private static boolean hasConnect(Context c) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S)
            return c.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED;
        return c.checkSelfPermission(Manifest.permission.BLUETOOTH) == PackageManager.PERMISSION_GRANTED;
    }

    /** 是否已具备蓝牙扫描权限（API31+ 为 BLUETOOTH_SCAN，旧版为 BLUETOOTH） */
    private static boolean hasScan(Context c) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S)
            return c.checkSelfPermission(Manifest.permission.BLUETOOTH_SCAN) == PackageManager.PERMISSION_GRANTED;
        return c.checkSelfPermission(Manifest.permission.BLUETOOTH) == PackageManager.PERMISSION_GRANTED;
    }

    // ==================== 设备列表 ====================

    @SuppressLint("MissingPermission")
    private static void renderDevices(final MainActivity h, final OfflineDb db,
                                      final TextView stateTv, final LinearLayout devList,
                                      final LinearLayout devCard, final LinearLayout hisList) {
        final XTheme th = h.th; final Kit k = h.k;
        BluetoothAdapter ba = bluetooth(h);
        if (ba == null) {
            stateTv.setText("本机不支持蓝牙，无法连接打印机");
            stateTv.setTextColor(th.DANGER);
            devList.removeAllViews();
            devList.addView(k.emptyState(Ico.ALERT, "无蓝牙", "本设备没有蓝牙适配器，请在设置中开启或更换设备。", null, null));
            renderHistory(h, db, hisList);
            return;
        }
        if (!ba.isEnabled()) {
            stateTv.setText("蓝牙未开启：请在系统设置中开启蓝牙");
            stateTv.setTextColor(th.WARN);
            devList.removeAllViews();
            devList.addView(k.emptyState(Ico.ALERT, "蓝牙未开启", "开启蓝牙后即可扫描打印机。", null, null));
            renderHistory(h, db, hisList);
            return;
        }
        stateTv.setText("蓝牙已开启 · 扫描配对中…");
        stateTv.setTextColor(th.OK);
        devList.removeAllViews();

        // Android 12+：getBondedDevices 需要 BLUETOOTH_CONNECT 运行时权限；未授予则请求并提示，避免 SecurityException
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !hasConnect(h)) {
            ensurePermissions(h);
            stateTv.setText("蓝牙权限未授予：请在弹窗中允许「附近设备」以列出打印机");
            stateTv.setTextColor(th.WARN);
            devList.removeAllViews();
            devList.addView(k.emptyState(Ico.ALERT, "需蓝牙权限", "授予后下拉刷新即可列出已配对打印机。", null, null));
            renderHistory(h, db, hisList);
            return;
        }

        Set<BluetoothDevice> bonded = ba.getBondedDevices();
        List<BluetoothDevice> devs = new ArrayList<>();
        if (bonded != null) devs.addAll(bonded);
        if (devs.isEmpty()) {
            devList.addView(k.txt("未找到已配对设备，点击下方按钮扫描附近打印机", Kit.T_CAP, th.DIM), k.full(6));
        }
        for (final BluetoothDevice d : devs) {
            devList.addView(k.listRow(Ico.TRUCK, th.BLUE, d.getName() == null ? "未知设备" : d.getName(),
                d.getAddress() + (bonded != null && bonded.contains(d) ? " · 已配对" : ""), null,
                () -> connectAndPrint(h, db, d, "测试连接（打印初始化+文本）", EscPos.testBytes(d.getName()))));
            devList.addView(k.divider());
        }
        devList.addView(k.ghostBtn("扫描附近蓝牙打印机", () -> startScan(h, db, stateTv, devList, devCard, hisList)), k.full(6));

        renderHistory(h, db, hisList);
    }

    private static BluetoothAdapter bluetooth(Context c) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                BluetoothManager bm = (BluetoothManager) c.getSystemService(Context.BLUETOOTH_SERVICE);
                return bm == null ? null : bm.getAdapter();
            }
            return BluetoothAdapter.getDefaultAdapter();
        } catch (Exception e) { return null; }
    }

    @SuppressLint("MissingPermission")
    private static void startScan(final MainActivity h, final OfflineDb db,
                                  final TextView stateTv, final LinearLayout devList,
                                  final LinearLayout devCard, final LinearLayout hisList) {
        BluetoothAdapter ba = bluetooth(h);
        if (ba == null || !ba.isEnabled()) { h.toast("蓝牙未开启"); return; }
        // Android 12+：startDiscovery 需要 BLUETOOTH_SCAN 运行时权限
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !hasScan(h)) {
            ensurePermissions(h);
            h.toast("需要蓝牙扫描权限，请在弹窗中允许");
            return;
        }
        stateTv.setText("正在扫描附近蓝牙设备…");
        h.toast("开始扫描（结果出现在列表中）");
        try {
            // 动态注册发现广播：新设备自动追加到列表
            BroadcastReceiver recv = new BroadcastReceiver() {
                @Override public void onReceive(Context c, Intent it) {
                    if (BluetoothDevice.ACTION_FOUND.equals(it.getAction())) {
                        BluetoothDevice d = it.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE);
                        if (d != null) {
                            h.ui(() -> {
                                devList.removeAllViews();
                                renderDevices(h, db, stateTv, devList, devCard, hisList);
                                stateTv.setText("扫描中…发现 " + d.getName() + "（" + d.getAddress() + "）");
                            });
                        }
                    }
                }
            };
            h.registerReceiver(recv, new IntentFilter(BluetoothDevice.ACTION_FOUND));
            ba.startDiscovery();
        } catch (Exception e) {
            h.toast("扫描失败：" + e.getMessage());
        }
    }

    // ==================== 打印 ====================

    /** 打印销售单：优先用最近离线单，否则用当前草稿 */
    private static void printSales(final MainActivity h, final OfflineDb db) {
        final XTheme th = h.th; final Kit k = h.k;
        List<JSONObject> orders = db.allOrders();
        if (!orders.isEmpty()) {
            JSONObject o = orders.get(0);
            JSONObject payload = o.optJSONObject("payload");
            EscPos.JSONDoc doc = new EscPos.JSONDoc();
            doc.merchant = Api.wsName(h);
            doc.typeName = "销售单";
            doc.orderNo = o.optString("order_no");
            doc.date = o.optString("created_at");
            doc.partner = payload == null ? "" : payload.optString("customer_name", "");
            doc.total = payload == null ? "" : payload.optString("total", "");
            doc.note = payload == null ? "" : payload.optString("note", "");
            doc.signBmp = signBmp(h);
            List<String[]> rows = new ArrayList<>();
            if (payload != null) {
                JSONArray items = payload.optJSONArray("items_summary");
                if (items != null) {
                    for (int i = 0; i < items.length(); i++) {
                        JSONObject it = items.optJSONObject(i);
                        if (it == null) continue;
                        rows.add(new String[]{it.optString("name"), it.optString("qty") + " × " + it.optString("price") + " = " + it.optString("sub")});
                    }
                }
            }
            if (rows.isEmpty()) rows.add(new String[]{"（无明细）", ""});
            sendPrint(h, db, "单据", o.optString("order_no"), EscPos.docPrint(doc, rows));
            return;
        }
        // 无离线单：用当前草稿
        EscPos.JSONDoc doc = new EscPos.JSONDoc();
        doc.merchant = Api.wsName(h);
        doc.typeName = "销售单";
        doc.orderNo = "DRAFT-" + System.currentTimeMillis() % 100000;
        doc.date = k.todayLabel();
        doc.partner = h.draft.custName;
        doc.signBmp = signBmp(h);
        double total = 0;
        List<String[]> rows = new ArrayList<>();
        for (JSONObject ln : h.draft.lines) {
            double p = ln.optDouble("price", 0);
            int q = ln.optInt("qty", 1);
            total += p * q;
            rows.add(new String[]{ln.optString("name"), q + " × " + k.money(p) + " = " + k.money(p * q)});
        }
        doc.total = "合计 " + k.money(total);
        if (h.draft.lines.isEmpty()) rows.add(new String[]{"（草稿无明细）", ""});
        sendPrint(h, db, "单据", "草稿单", EscPos.docPrint(doc, rows));
    }

    /** 打印条码标签：从缓存商品选一个（默认第一个） */
    private static void printLabel(final MainActivity h, final OfflineDb db) {
        JSONObject p = firstCachedProduct(h);
        if (p == null) { h.toast("暂无商品缓存，请先联网加载一次货品档案"); return; }
        String name = p.optString("name", "—");
        String code = p.optString("barcode", p.optString("code", ""));
        String price = h.k.money(p.optDouble("sale_price", p.optDouble("price", 0)));
        byte[] data = EscPos.labelPrint(name, code, price);
        sendPrint(h, db, "标签", name, data);
    }

    /** 打印物料卡：缓存商品明细 */
    private static void printMaterial(final MainActivity h, final OfflineDb db) {
        JSONObject p = firstCachedProduct(h);
        if (p == null) { h.toast("暂无商品缓存，请先联网加载一次货品档案"); return; }
        EscPos.JSONDoc doc = new EscPos.JSONDoc();
        doc.merchant = p.optString("name", "—");
        doc.orderNo = p.optString("barcode", p.optString("code", ""));
        doc.date = p.optString("spec", p.optString("model", ""));
        doc.total = h.k.money(p.optDouble("sale_price", p.optDouble("price", 0)));
        List<String[]> rows = new ArrayList<>();
        rows.add(new String[]{"编码", p.optString("code", "—")});
        rows.add(new String[]{"条码", p.optString("barcode", "—")});
        rows.add(new String[]{"单位", p.optString("unit", "—")});
        rows.add(new String[]{"库存", String.valueOf(p.optInt("total_qty", 0))});
        sendPrint(h, db, "物料卡", doc.merchant, EscPos.materialCardPrint(doc, rows));
    }

    /** 模拟打印：无实体打印机时生成指令字节流 hex 文件（写入中间产物目录） */
    private static void simulatePrint(final MainActivity h, final OfflineDb db) {
        final XTheme th = h.th; final Kit k = h.k;
        EscPos.JSONDoc doc = new EscPos.JSONDoc();
        doc.merchant = Api.wsName(h);
        doc.typeName = "销售单（模拟）";
        doc.orderNo = "SIM-" + System.currentTimeMillis() % 100000;
        doc.date = k.todayLabel();
        doc.total = "合计 ¥0.00";
        doc.signBmp = signBmp(h);
        List<String[]> rows = new ArrayList<>();
        rows.add(new String[]{"模拟商品A", "1 × ¥10.00 = ¥10.00"});
        rows.add(new String[]{"模拟商品B", "2 × ¥5.00 = ¥10.00"});
        byte[] docData = EscPos.docPrint(doc, rows);
        byte[] labelData = EscPos.labelPrint("模拟标签商品", "6901234567890", "¥ 9.90");
        byte[] cardData = EscPos.materialCardPrint(doc, rows);
        byte[] testData = EscPos.testBytes("小莓ERP 打印验证");

        StringBuilder sb = new StringBuilder();
        sb.append("== 小莓ERP ESC/POS 指令流验证（v1.15.0）==\n\n");
        sb.append("[1] 单据打印字节数: ").append(docData.length).append("\n");
        sb.append(EscPos.hexDump(docData)).append("\n\n");
        sb.append("[2] 条码标签字节数: ").append(labelData.length).append("\n");
        sb.append(EscPos.hexDump(labelData)).append("\n\n");
        sb.append("[3] 物料卡字节数: ").append(cardData.length).append("\n");
        sb.append(EscPos.hexDump(cardData)).append("\n\n");
        sb.append("[4] 测试文本字节数: ").append(testData.length).append("\n");
        sb.append(EscPos.hexDump(testData)).append("\n");

        try {
            File dir = new File(h.getExternalFilesDir(null), "print_sim");
            if (dir == null) dir = new File(h.getFilesDir(), "print_sim");
            if (!dir.exists()) dir.mkdirs();
            File f = new File(dir, "escpos_verify.txt");
            FileOutputStream fos = new FileOutputStream(f);
            fos.write(sb.toString().getBytes("UTF-8"));
            fos.flush(); fos.close();
            db.addPrint("SIM", "模拟", "指令流验证", docData.length + labelData.length + cardData.length + testData.length, "sim-ok");
            h.toast("✓ 模拟打印完成，指令流已保存");
            h.bg(() -> { h.ui(() -> h.render()); });
        } catch (Exception e) {
            h.toast("保存失败：" + e.getMessage());
        }
    }

    /** 发送打印：有设备走蓝牙 socket；无设备回退模拟（生成 hex 文件） */
    @SuppressLint("MissingPermission")
    private static void sendPrint(final MainActivity h, final OfflineDb db,
                                  final String docType, final String title, final byte[] data) {
        BluetoothAdapter ba = bluetooth(h);
        BluetoothDevice target = null;
        if (ba != null && ba.isEnabled() && hasConnect(h)) {
            Set<BluetoothDevice> bonded = ba.getBondedDevices();
            if (bonded != null && !bonded.isEmpty()) {
                target = bonded.iterator().next();
            }
        }
        if (target == null) {
            h.toast("未连接打印机，已改为模拟打印（生成指令流文件）");
            simulatePrint(h, db);
            return;
        }
        connectAndPrint(h, db, target, title, data);
    }

    /** 连接并写入指令流 */
    @SuppressLint("MissingPermission")
    private static void connectAndPrint(final MainActivity h, final OfflineDb db,
                                        final BluetoothDevice dev, final String title, final byte[] data) {
        h.bg(() -> {
            // Android 12+：读取设备名/地址与建立 RFCOMM 连接均需 BLUETOOTH_CONNECT 运行时权限；
            // 必须在读取设备信息「之前」就完成权限校验，否则 getAddress()/getName() 会抛 SecurityException 崩溃
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
                    && h.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED) {
                h.ui(() -> h.toast("缺少 BLUETOOTH_CONNECT 权限，无法打印"));
                return;
            }
            final String name = dev.getName() == null ? dev.getAddress() : dev.getName();
            BluetoothSocket sock = null;
            try {
                sock = dev.createRfcommSocketToServiceRecord(SPP_UUID);
                sock.connect();
                OutputStream os = sock.getOutputStream();
                os.write(data);
                os.flush();
                db.addPrint(name, "蓝牙", title, data.length, "ok");
                h.ui(() -> h.toast("✓ 已发送到 " + name + "（" + data.length + " 字节）"));
            } catch (Exception e) {
                final String errMsg = e.getMessage();
                db.addPrint(name, "蓝牙", title, data.length, "fail:" + errMsg);
                h.ui(() -> h.toast("打印失败：" + (errMsg == null ? "未知错误" : errMsg)));
            } finally {
                try { if (sock != null) sock.close(); } catch (Exception ignore) { }
            }
        });
    }

    // ==================== 数据辅助 ====================

    private static JSONObject firstCachedProduct(Context c) {
        String s = OfflineDb.get(c).cacheGet("products");
        if (s == null) return null;
        try {
            JSONArray rows = new JSONArray(s);
            if (rows.length() > 0) return rows.optJSONObject(0);
            return null;
        } catch (Exception e) { return null; }
    }

    /** 读取最近保存的签字图（私有目录 signatures/ 下最新 PNG） */
    private static Bitmap signBmp(Context c) {
        try {
            File dir = new File(c.getFilesDir(), "signatures");
            if (!dir.exists()) return null;
            File[] fs = dir.listFiles();
            if (fs == null || fs.length == 0) return null;
            File newest = null;
            long t = -1;
            for (File f : fs) {
                if (f.isFile() && f.getName().endsWith(".png") && f.lastModified() > t) {
                    t = f.lastModified(); newest = f;
                }
            }
            if (newest == null) return null;
            return android.graphics.BitmapFactory.decodeFile(newest.getAbsolutePath());
        } catch (Exception e) { return null; }
    }

    private static void renderHistory(final MainActivity h, final OfflineDb db, final LinearLayout hisList) {
        final XTheme th = h.th; final Kit k = h.k;
        hisList.removeAllViews();
        List<JSONObject> list = db.printHistory();
        if (list.isEmpty()) {
            hisList.addView(k.txt("暂无打印记录", Kit.T_CAP, th.DIM), k.full(6));
            return;
        }
        for (JSONObject o : list) {
            String status = o.optString("status");
            int color = status.startsWith("ok") || status.startsWith("sim") ? th.OK : th.DANGER;
            hisList.addView(k.listRow(Ico.RECEIPT, color, o.optString("title"),
                o.optString("doc_type") + " · " + o.optInt("bytes") + "B · " + o.optString("created_at"),
                status.startsWith("ok") || status.startsWith("sim") ? "✓" : "✕", null));
            hisList.addView(k.divider());
        }
    }
}
