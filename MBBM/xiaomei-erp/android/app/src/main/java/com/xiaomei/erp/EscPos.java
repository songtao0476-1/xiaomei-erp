package com.xiaomei.erp;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;

/**
 * 小莓ERP —— 蓝牙打印 ESC/POS 指令生成器（v1.15.0）
 *
 * 覆盖子集：
 *   · 文本指令：初始化(1B 40)、对齐(1B 61 n)、加粗(1B 45 n)、字高(1B 21 n)、换行、走纸(1A 64 n)、切纸(1D 56 n)
 *   · 条码：Code128（GS k 73 长度 数据）
 *   · 位图光栅：GS v 0 m xL xH yL yH 数据（灰度转 1bit 逐行，支持签字图 / LOGO）
 *
 * 所有方法返回 byte[]，可直接写 BluetoothSocket OutputStream；
 * 无实体打印机时可用 hexDump() 验证指令字节流。
 */
public final class EscPos {

    private static final byte ESC = 0x1B, GS = 0x1D;

    private EscPos() { }

    // ==================== 基础指令 ====================

    /** 初始化打印机 */
    public static byte[] init() { return new byte[]{ESC, 0x40}; }

    /** 对齐：0=左 1=中 2=右 */
    public static byte[] align(int n) { return new byte[]{ESC, 0x61, (byte) n}; }

    /** 加粗：0=关 1=开 */
    public static byte[] emph(boolean on) { return new byte[]{ESC, 0x45, (byte) (on ? 1 : 0)}; }

    /** 字高放大：n 的高 3 位为高度倍数（0=1x,16=2x,32=3x,48=4x） */
    public static byte[] size(int height) {
        int v = 0;
        if (height >= 4) v = 0x30;
        else if (height >= 3) v = 0x20;
        else if (height >= 2) v = 0x10;
        return new byte[]{ESC, 0x21, (byte) v};
    }

    /** 换行 n 次 */
    public static byte[] feed(int n) { return new byte[]{0x1A, 0x64, (byte) n}; }

    /** 切纸：0=全切 1=半切 */
    public static byte[] cut(int n) { return new byte[]{GS, 0x56, (byte) n}; }

    /** 文本（UTF-8） */
    public static byte[] text(String s) {
        if (s == null) s = "";
        byte[] u = s.getBytes(StandardCharsets.UTF_8);
        byte[] out = new byte[u.length + 1];
        System.arraycopy(u, 0, out, 0, u.length);
        out[u.length] = '\n';
        return out;
    }

    /** 文本行（对齐+加粗+字号 组合快捷） */
    public static byte[] line(String s, int align, boolean bold, int height) {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        w(b, align(align));
        w(b, emph(bold));
        w(b, size(height));
        w(b, text(s));
        w(b, emph(false));
        w(b, size(1));
        return b.toByteArray();
    }


    // ==================== 内部辅助：ByteArrayOutputStream.write(byte[]) 继承自 OutputStream 声明 throws IOException ====================

    private static void w(ByteArrayOutputStream b, byte[] data) {
        try { b.write(data); } catch (java.io.IOException ignore) { }
    }

    private static void w(ByteArrayOutputStream b, int v) {
        b.write(v);
    }

    /** Code128 条码（GS k 73 len data）；data 为可打印 ASCII */
    public static byte[] barcode128(String data) {
        if (data == null || data.isEmpty()) return new byte[0];
        byte[] d = data.getBytes(StandardCharsets.US_ASCII);
        if (d.length > 60) { // 超出截断，避免非法
            byte[] t = new byte[60];
            System.arraycopy(d, 0, t, 0, 60);
            d = t;
        }
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        w(b, GS); w(b, 0x6B); w(b, 73); w(b, (byte) d.length);
        b.write(d, 0, d.length);
        w(b, feed(1));
        return b.toByteArray();
    }

    // ==================== 位图光栅（灰度转 1bit） ====================

    /**
     * 位图光栅打印：GS v 0 m xL xH yL yH data
     * bitmap 按灰度阈值 128 转 1bit（黑点=1 打印），宽度按 8 对齐补 0，逐行输出。
     */
    public static byte[] raster(Bitmap src) {
        if (src == null) return new byte[0];
        int w = src.getWidth(), h = src.getHeight();
        int bw = (w + 7) / 8 * 8;
        int bytesW = bw / 8;
        byte[] data = new byte[bytesW * h];
        for (int y = 0; y < h; y++) {
            for (int x = 0; x < w; x++) {
                int px = src.getPixel(x, y);
                int lum = (Color.red(px) * 299 + Color.green(px) * 587 + Color.blue(px) * 114) / 1000;
                if (lum < 128) {
                    int idx = y * bytesW + (x / 8);
                    data[idx] |= (byte) (0x80 >> (x % 8));
                }
            }
        }
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        w(b, GS); w(b, 0x76); w(b, 0x30); w(b, 0); // raster bit image, normal
        w(b, bytesW & 0xFF); w(b, (bytesW >> 8) & 0xFF);
        w(b, h & 0xFF); w(b, (h >> 8) & 0xFF);
        b.write(data, 0, data.length);
        return b.toByteArray();
    }

    /** 把字符串直接按像素画到透明 Bitmap 上（LOGO/签名转位图用） */
    public static Bitmap textBitmap(String s, int w, int h, int textSize, int color) {
        Bitmap bm = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
        Canvas cv = new Canvas(bm);
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        p.setColor(color);
        p.setTextSize(textSize);
        p.setFakeBoldText(true);
        android.graphics.Rect r = new android.graphics.Rect();
        p.getTextBounds(s, 0, s.length(), r);
        float x = (w - p.measureText(s)) / 2f;
        float y = (h - r.height()) / 2f - r.top;
        cv.drawText(s, x, y, p);
        return bm;
    }

    // ==================== 业务模板 ====================

    /** 单据打印（销售/采购通用）：商户信息 / 单号 / 日期 / 明细表格 / 合计 / 签字区 */
    public static byte[] docPrint(JSONDoc doc, List<String[]> rows) {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        w(b, init());
        w(b, line(doc.merchant, 1, true, 2));
        w(b, line("=== " + doc.typeName + " ===", 1, true, 1));
        w(b, line("单号：" + doc.orderNo, 0, false, 1));
        w(b, line("日期：" + doc.date, 0, false, 1));
        if (doc.partner != null && !doc.partner.isEmpty()) w(b, line("往来单位：" + doc.partner, 0, false, 1));
        w(b, line("--------------------------------", 0, false, 1));
        for (String[] r : rows) {
            if (r == null || r.length == 0) continue;
            w(b, line(r[0], 0, false, 1));
            if (r.length > 1) w(b, line(r[1], 0, false, 1));
        }
        w(b, line("--------------------------------", 0, false, 1));
        if (doc.total != null) w(b, line(doc.total, 0, true, 2));
        if (doc.note != null && !doc.note.isEmpty()) w(b, line("备注：" + doc.note, 0, false, 1));
        w(b, feed(2));
        if (doc.signBmp != null) {
            w(b, line("客户签字：", 0, false, 1));
            w(b, raster(doc.signBmp));
        } else {
            w(b, line("客户签字：____________", 0, false, 1));
        }
        w(b, feed(3));
        w(b, cut(0));
        return b.toByteArray();
    }

    /** 条码标签打印：商品条码 + 名称 + 价格 */
    public static byte[] labelPrint(String name, String code, String price) {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        w(b, init());
        w(b, line(name == null ? "" : name, 1, true, 1));
        if (code != null && !code.isEmpty()) w(b, barcode128(code));
        w(b, line(price == null ? "" : ("￥ " + price), 1, false, 2));
        w(b, feed(2));
        w(b, cut(0));
        return b.toByteArray();
    }

    /** 物料卡打印：物料信息卡片 */
    public static byte[] materialCardPrint(JSONDoc doc, List<String[]> rows) {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        w(b, init());
        w(b, line("【物料卡】", 1, true, 1));
        w(b, line("物料名称：" + (doc.merchant == null ? "" : doc.merchant), 0, false, 1));
        if (doc.orderNo != null) w(b, line("条码/编码：" + doc.orderNo, 0, false, 1));
        if (doc.date != null) w(b, line("规格：" + doc.date, 0, false, 1));
        w(b, line("--------------------------------", 0, false, 1));
        for (String[] r : rows) {
            if (r == null || r.length == 0) continue;
            w(b, line((r.length > 1 ? r[0] + "：" + r[1] : r[0]), 0, false, 1));
        }
        if (doc.total != null) w(b, line("参考售价：" + doc.total, 0, true, 1));
        w(b, feed(2));
        w(b, cut(0));
        return b.toByteArray();
    }

    /** 十六进制转储（无实体打印机时验证指令流） */
    public static String hexDump(byte[] data) {
        if (data == null) return "";
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < data.length; i++) {
            if (i > 0 && i % 32 == 0) sb.append('\n');
            sb.append(String.format(java.util.Locale.CHINA, "%02X ", data[i] & 0xFF));
        }
        return sb.toString();
    }

    /** 简单结构：单据数据载体 */
    public static class JSONDoc {
        public String merchant = "", typeName = "", orderNo = "", date = "", partner = "";
        public String total = "", note = "";
        public Bitmap signBmp;
    }

    /** 连接测试字节流：初始化 + 品牌行 + 走纸 + 切纸（用于验证连接） */
    public static byte[] testBytes(String name) {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        w(b, init());
        w(b, line(name == null || name.isEmpty() ? "小莓ERP 打印测试" : name, 1, true, 2));
        w(b, line("连接成功 · ESC/POS OK", 0, false, 1));
        w(b, feed(2));
        w(b, cut(0));
        return b.toByteArray();
    }
}
