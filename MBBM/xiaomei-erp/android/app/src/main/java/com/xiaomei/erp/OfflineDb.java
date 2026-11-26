package com.xiaomei.erp;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/**
 * 小莓ERP —— 离线能力本地库（v1.15.0）
 *
 * 三张表：
 *   offline_orders : 离线创建的单据（断网开单落库，联网后自动/手动同步到后端）
 *   offline_cache  : 最近一次成功拉取的商品/往来单位缓存（供离线开单选品，带时间戳）
 *   print_history  : 蓝牙打印历史（单据/标签/物料卡）
 *
 * 只存 JSON 字符串，业务解析由调用方完成；单例 + 简单 CRUD，全部主线程安全（操作量小）。
 */
public class OfflineDb extends SQLiteOpenHelper {

    private static final String DB_NAME = "xiaomei_erp_offline.db";
    private static final int DB_VERSION = 1;
    private static OfflineDb inst;

    private static final SimpleDateFormat SDF =
        new SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.CHINA);

    public static synchronized OfflineDb get(Context c) {
        if (inst == null) inst = new OfflineDb(c.getApplicationContext());
        return inst;
    }

    private OfflineDb(Context c) { super(c, DB_NAME, null, DB_VERSION); }

    @Override public void onCreate(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE offline_orders (" +
            "_id INTEGER PRIMARY KEY AUTOINCREMENT," +
            "owner TEXT NOT NULL," +            // 账套名（离线单据归属提示）
            "order_no TEXT NOT NULL," +         // 本地生成单号，如 OFF-20261030-XXXX
            "order_type TEXT NOT NULL," +       // sales / purchase / receipt / payment ...
            "payload TEXT NOT NULL," +          // JSON：开单 body + 单头摘要（商户/客户/明细/合计）
            "status TEXT NOT NULL," +           // pending / synced
            "server_no TEXT DEFAULT ''," +      // 同步成功后后端返回的单号/ID
            "error TEXT DEFAULT ''," +          // 最近一次同步失败原因
            "created_at TEXT NOT NULL," +
            "synced_at TEXT DEFAULT '')");
        db.execSQL("CREATE TABLE offline_cache (" +
            "_id INTEGER PRIMARY KEY AUTOINCREMENT," +
            "ckey TEXT NOT NULL UNIQUE," +      // products / customers
            "payload TEXT NOT NULL," +
            "updated_at TEXT NOT NULL)");
        db.execSQL("CREATE TABLE print_history (" +
            "_id INTEGER PRIMARY KEY AUTOINCREMENT," +
            "device TEXT NOT NULL," +
            "doc_type TEXT NOT NULL," +
            "title TEXT NOT NULL," +
            "bytes INTEGER DEFAULT 0," +
            "status TEXT NOT NULL," +
            "created_at TEXT NOT NULL)");
        db.execSQL("CREATE INDEX idx_orders_status ON offline_orders(status)");
    }

    @Override public void onUpgrade(SQLiteDatabase db, int oldV, int newV) { }

    // ==================== 离线单据 ====================

    /** 生成本地单号：类型前缀 + 日期 + 4 位随机 */
    public static String genOrderNo(String type) {
        String p = "OFF";
        if ("purchase".equals(type)) p = "OFF-P";
        else if ("receipt".equals(type)) p = "OFF-R";
        else if ("payment".equals(type)) p = "OFF-PY";
        return p + "-" + new SimpleDateFormat("yyyyMMdd", Locale.CHINA).format(new Date())
            + "-" + String.format(Locale.CHINA, "%04d", (int) (Math.random() * 9000 + 1000));
    }

    /** 新增离线单据；payload 为业务 JSON。返回本地单号（如 OFF-20261030-1234） */
    public String insertOrder(String owner, String type, String payload) {
        SQLiteDatabase db = getWritableDatabase();
        String no = genOrderNo(type);
        ContentValues v = new ContentValues();
        v.put("owner", owner == null ? "" : owner);
        v.put("order_no", no);
        v.put("order_type", type);
        v.put("payload", payload);
        v.put("status", "pending");
        v.put("created_at", now());
        db.insert("offline_orders", null, v);
        return no;
    }

    public List<JSONObject> allOrders() {
        return queryOrders("1=1 ORDER BY _id DESC");
    }

    public List<JSONObject> pendingOrders() {
        return queryOrders("status='pending' ORDER BY _id ASC");
    }

    private List<JSONObject> queryOrders(String where) {
        List<JSONObject> out = new ArrayList<>();
        Cursor c = getReadableDatabase().rawQuery(
            "SELECT _id,owner,order_no,order_type,payload,status,server_no,error,created_at,synced_at FROM offline_orders WHERE " + where, null);
        try {
            while (c.moveToNext()) {
                JSONObject o = new JSONObject();
                try {
                    o.put("id", c.getLong(0));
                    o.put("owner", c.getString(1));
                    o.put("order_no", c.getString(2));
                    o.put("order_type", c.getString(3));
                    o.put("payload", new JSONObject(c.getString(4)));
                    o.put("status", c.getString(5));
                    o.put("server_no", c.getString(6));
                    o.put("error", c.getString(7));
                    o.put("created_at", c.getString(8));
                    o.put("synced_at", c.getString(9));
                } catch (Exception ignore) { }
                out.add(o);
            }
        } finally { c.close(); }
        return out;
    }

    /** 标记同步成功；serverNo 为后端返回单据号 */
    public void markSynced(long id, String serverNo) {
        ContentValues v = new ContentValues();
        v.put("status", "synced");
        v.put("server_no", serverNo == null ? "" : serverNo);
        v.put("synced_at", now());
        v.put("error", "");
        getWritableDatabase().update("offline_orders", v, "_id=?", new String[]{String.valueOf(id)});
    }

    public void markFailed(long id, String err) {
        ContentValues v = new ContentValues();
        v.put("error", err == null ? "同步失败" : err);
        getWritableDatabase().update("offline_orders", v, "_id=?", new String[]{String.valueOf(id)});
    }

    public void deleteOrder(long id) {
        getWritableDatabase().delete("offline_orders", "_id=?", new String[]{String.valueOf(id)});
    }

    /** 待同步数（状态栏/我的页角标用） */
    public int pendingCount() {
        Cursor c = getReadableDatabase().rawQuery("SELECT COUNT(*) FROM offline_orders WHERE status='pending'", null);
        try {
            if (c.moveToFirst()) return c.getInt(0);
            return 0;
        } finally { c.close(); }
    }

    // ==================== 离线缓存（products / 往来单位） ====================

    public void cachePut(String key, String payload) {
        ContentValues v = new ContentValues();
        v.put("ckey", key);
        v.put("payload", payload);
        v.put("updated_at", now());
        SQLiteDatabase db = getWritableDatabase();
        db.delete("offline_cache", "ckey=?", new String[]{key});
        db.insert("offline_cache", null, v);
    }

    public String cacheGet(String key) {
        Cursor c = getReadableDatabase().rawQuery(
            "SELECT payload,updated_at FROM offline_cache WHERE ckey=?", new String[]{key});
        try {
            if (c.moveToFirst()) return c.getString(0);
            return null;
        } finally { c.close(); }
    }

    /** 缓存时间戳（展示"最近一次拉取"） */
    public String cacheTime(String key) {
        Cursor c = getReadableDatabase().rawQuery(
            "SELECT updated_at FROM offline_cache WHERE ckey=?", new String[]{key});
        try {
            if (c.moveToFirst()) return c.getString(0);
            return "";
        } finally { c.close(); }
    }

    // ==================== 打印历史 ====================

    public void addPrint(String device, String docType, String title, int bytes, String status) {
        ContentValues v = new ContentValues();
        v.put("device", device);
        v.put("doc_type", docType);
        v.put("title", title);
        v.put("bytes", bytes);
        v.put("status", status);
        v.put("created_at", now());
        getWritableDatabase().insert("print_history", null, v);
    }

    public List<JSONObject> printHistory() {
        List<JSONObject> out = new ArrayList<>();
        Cursor c = getReadableDatabase().rawQuery(
            "SELECT _id,device,doc_type,title,bytes,status,created_at FROM print_history ORDER BY _id DESC LIMIT 100", null);
        try {
            while (c.moveToNext()) {
                JSONObject o = new JSONObject();
                try {
                    o.put("id", c.getLong(0));
                    o.put("device", c.getString(1));
                    o.put("doc_type", c.getString(2));
                    o.put("title", c.getString(3));
                    o.put("bytes", c.getInt(4));
                    o.put("status", c.getString(5));
                    o.put("created_at", c.getString(6));
                } catch (Exception ignore) { }
                out.add(o);
            }
        } finally { c.close(); }
        return out;
    }

    public void clearPrintHistory() {
        getWritableDatabase().delete("print_history", null, null);
    }

    private static String now() {
        return SDF.format(new Date());
    }
}
