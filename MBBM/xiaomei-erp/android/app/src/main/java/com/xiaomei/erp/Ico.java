package com.xiaomei.erp;

import android.graphics.Path;

import java.util.HashMap;
import java.util.Map;

/**
 * 小莓ERP · 图标库（纯代码，零二进制资源）
 *
 * 全部图标在 24×24 设计栅格上手写路径，运行时按主题色着色与缩放 —— 不引入任何 png/webp/svg 资源，
 * 任意主题、任意 DPI 下都保持锐利，且换肤即换色。
 *
 * 指令（均为绝对坐标）：
 *   M x y        起笔
 *   L x y        直线
 *   H x / V y    水平 / 垂直直线
 *   C x1 y1 x2 y2 x y   三次贝塞尔
 *   Q x1 y1 x y         二次贝塞尔
 *   Z            闭合
 *   O cx cy r    描边圆
 *   R x y w h r  描边圆角矩形
 *   D cx cy r    实心圆点（用于图标中的强调节点）
 */
public final class Ico {

    public static final String DASH = "dash", BOX = "box", CART = "cart", JOB = "job", USER = "user";
    public static final String SEARCH = "search", PLUS = "plus", MINUS = "minus", CLOSE = "close";
    public static final String CHEV_L = "chevL", CHEV_R = "chevR", CHEV_D = "chevD", CHEV_U = "chevU";
    public static final String BELL = "bell", SCAN = "scan", CHART = "chart", BARS = "bars";
    public static final String WALLET = "wallet", ALERT = "alert", CHECK = "check", CHECK_C = "checkCircle";
    public static final String CLOCK = "clock", REFRESH = "refresh", SLIDERS = "sliders", PALETTE = "palette";
    public static final String LOGOUT = "logout", WAREHOUSE = "warehouse", BUILDING = "building", TAG = "tag";
    public static final String LAYERS = "layers", USERS = "users", RECEIPT = "receipt", TREND_UP = "trendUp";
    public static final String TREND_DOWN = "trendDown", CALENDAR = "calendar", MORE = "more", EDIT = "edit";
    public static final String TRASH = "trash", FILTER = "filter", LOCK = "lock", MAIL = "mail";
    public static final String OUT_LINK = "outLink", DOWNLOAD = "download", SUN = "sun", INFO = "info";
    public static final String HOME = "home", SPARKLES = "sparkles", TRUCK = "truck", SWAP = "swap";
    public static final String DOT = "dot", ARROW_UP = "arrowUp", ARROW_DOWN = "arrowDown";
    public static final String RETURN = "return";

    private static final Map<String, String[]> T = new HashMap<>();
    private static final Map<String, String[]> SOLID = new HashMap<>();

    private static void p(String name, String... segs) { T.put(name, segs); }
    private static void s(String name, String... segs) { SOLID.put(name, segs); }

    static {
        // ===== 主导航 =====
        p(DASH, "R 3 3 7.4 7.4 2.2", "R 13.6 3 7.4 7.4 2.2", "R 3 13.6 7.4 7.4 2.2", "R 13.6 13.6 7.4 7.4 2.2");

        p(BOX,
            "M12 2.9 L20.6 7.4 L20.6 16.6 L12 21.1 L3.4 16.6 L3.4 7.4 Z",
            "M3.4 7.4 L12 11.9 L20.6 7.4",
            "M12 11.9 L12 21.1");

        p(CART,
            "M2.8 3.8 H5.3 L7.6 15.3 H18.7 L20.7 7.4 H6.3",
            "O 9.3 18.9 1.7",
            "O 17.1 18.9 1.7");

        p(JOB,
            "R 4.4 4.4 15.2 16.8 2.4",
            "M8.6 4.4 V2.6 H15.4 V4.4",
            "M8.4 11.4 L10.9 13.9 L15.8 9");

        p(USER,
            "O 12 8.1 3.7",
            "M4.9 20.6 C4.9 16.7 8.1 14.7 12 14.7 C15.9 14.7 19.1 16.7 19.1 20.6");

        // ===== 基础 =====
        p(SEARCH, "O 10.6 10.6 6.4", "M15.4 15.4 L20.6 20.6");
        p(PLUS, "M12 5 V19", "M5 12 H19");
        p(MINUS, "M5 12 H19");
        p(CLOSE, "M6.2 6.2 L17.8 17.8", "M17.8 6.2 L6.2 17.8");
        p(CHEV_L, "M14.6 5.4 L8 12 L14.6 18.6");
        p(CHEV_R, "M9.4 5.4 L16 12 L9.4 18.6");
        p(CHEV_D, "M5.4 9.4 L12 16 L18.6 9.4");
        p(CHEV_U, "M5.4 14.6 L12 8 L18.6 14.6");
        p(DOT, "O 12 12 3.2");
        p(ARROW_UP, "M12 20 V4.6", "M6.4 10.2 L12 4.6 L17.6 10.2");
        p(ARROW_DOWN, "M12 4 V19.4", "M6.4 13.8 L12 19.4 L17.6 13.8");

        p(BELL,
            "M6.2 15.7 V9.8 C6.2 6.4 8.8 3.8 12 3.8 C15.2 3.8 17.8 6.4 17.8 9.8 V15.7",
            "M4.4 15.7 H19.6",
            "M9.7 19 C10.2 20.2 11 20.9 12 20.9 C13 20.9 13.8 20.2 14.3 19");

        p(SCAN,
            "M3.7 8.3 V6.1 C3.7 4.8 4.8 3.7 6.1 3.7 H8.3",
            "M15.7 3.7 H17.9 C19.2 3.7 20.3 4.8 20.3 6.1 V8.3",
            "M20.3 15.7 V17.9 C20.3 19.2 19.2 20.3 17.9 20.3 H15.7",
            "M8.3 20.3 H6.1 C4.8 20.3 3.7 19.2 3.7 17.9 V15.7",
            "M3.7 12 H20.3");

        p(CHART,
            "M3.6 3.6 V20.4 H20.4",
            "M7 16.6 L11.1 11.6 L14.5 14.5 L20.2 6.6");

        p(BARS,
            "M3.4 20.4 H20.6",
            "M6.2 20.4 V14.2", "M10.8 20.4 V8.6", "M15.4 20.4 V11.6", "M20 20.4 V4.8");

        p(WALLET,
            "R 3.1 5.7 17.8 12.8 2.6",
            "M3.1 10.1 H20.9",
            "O 16.5 13.4 1.35");

        p(ALERT,
            "M12 3.6 L21.4 20.2 H2.6 Z",
            "M12 9.8 V14.4",
            "D 12 17.4 1.05");

        p(CHECK, "M5 12.4 L10 17.4 L19 6.8");
        p(CHECK_C, "O 12 12 8.7", "M8 12.3 L10.9 15.2 L16.2 9.1");
        p(CLOCK, "O 12 12 8.7", "M12 7 V12.4 L15.9 14.7");

        p(REFRESH,
            "M20.2 5.2 V10 H15.4",
            "M3.8 18.8 V14 H8.6",
            "M19.4 14.2 C18.1 17.2 15.3 19.2 12.2 19.2 C9.6 19.2 7.3 18 5.9 16.1",
            "M4.6 9.8 C5.9 6.8 8.7 4.8 11.8 4.8 C14.4 4.8 16.7 6 18.1 7.9");

        p(SLIDERS,
            "M4 6.6 H20", "D 9.4 6.6 2.1",
            "M4 12 H20", "D 15.2 12 2.1",
            "M4 17.4 H20", "D 11.2 17.4 2.1");

        p(PALETTE,
            "M12 3.6 C7.4 3.6 3.8 7.2 3.8 11.8 C3.8 16.4 7.4 20 12 20 C13.1 20 13.7 19.3 13.7 18.5 " +
            "C13.7 18.1 13.5 17.8 13.3 17.5 C13.1 17.2 12.9 16.9 12.9 16.5 C12.9 15.7 13.6 15 14.4 15 " +
            "H16.5 C18.6 15 20.2 13.3 20.2 11.2 C20.2 6.9 16.6 3.6 12 3.6 Z",
            "D 8.1 9.2 1.25", "D 11.7 7.4 1.25", "D 15.2 9.1 1.25", "D 7.4 13.3 1.25");

        p(LOGOUT,
            "M14.4 4.4 H17.2 C18.7 4.4 19.9 5.6 19.9 7.1 V16.9 C19.9 18.4 18.7 19.6 17.2 19.6 H14.4",
            "M9.8 8.2 L5.8 12.1 L9.8 16",
            "M5.8 12.1 H15.6");

        p(WAREHOUSE,
            "M3.4 20 V9.5 L12 3.8 L20.6 9.5 V20",
            "M2.4 20 H21.6",
            "M8.7 20 V13.6 H15.3 V20");

        p(BUILDING,
            "R 4.7 3.6 14.6 17 1.9",
            "M8.7 7.9 H10.5", "M13.5 7.9 H15.3",
            "M8.7 11.9 H10.5", "M13.5 11.9 H15.3",
            "M10.2 20.6 V16.7 H13.8 V20.6");

        p(TAG,
            "M12.1 3.6 H20.4 V11.9 L11.5 20.8 L3.2 12.5 Z",
            "O 17.1 6.9 1.3");

        p(LAYERS,
            "M12 3.5 L20.7 8 L12 12.5 L3.3 8 Z",
            "M3.3 12 L12 16.5 L20.7 12",
            "M3.3 16 L12 20.5 L20.7 16");

        p(USERS,
            "O 9.3 8.3 3.5",
            "M2.9 20.2 C2.9 16.9 5.8 14.9 9.3 14.9 C12.8 14.9 15.7 16.9 15.7 20.2",
            "M16.2 5.2 C17.9 5.6 19.1 7.1 19.1 8.9 C19.1 10.7 17.9 12.2 16.2 12.6",
            "M17.3 15.4 C19.4 16 21.1 17.7 21.1 20.2");

        p(RECEIPT,
            "R 5.6 2.8 12.8 18.4 2.1",
            "M9.1 7.9 H14.9", "M9.1 11.9 H14.9", "M9.1 15.9 H12.5");

        p(TREND_UP,
            "M3.7 16.9 L9.8 10.8 L13.8 14.8 L20.5 8.1",
            "M15.2 8.1 H20.5 V13.4");

        p(TREND_DOWN,
            "M3.7 7.1 L9.8 13.2 L13.8 9.2 L20.5 15.9",
            "M15.2 15.9 H20.5 V10.6");

        p(CALENDAR,
            "R 3.6 4.9 16.8 15.9 2.2",
            "M3.6 9.9 H20.4",
            "M8.2 3 V6.7", "M15.8 3 V6.7");

        s(MORE, "D 12 5.2 1.6", "D 12 12 1.6", "D 12 18.8 1.6");

        p(EDIT,
            "M4.4 19.6 V15.5 L15.5 4.4 L19.6 8.5 L8.5 19.6 Z",
            "M13.5 6.4 L17.6 10.5");

        p(TRASH,
            "M4.4 6.6 H19.6",
            "M9.4 6.6 V4.7 C9.4 4.1 9.9 3.6 10.5 3.6 H13.5 C14.1 3.6 14.6 4.1 14.6 4.7 V6.6",
            "M6.5 6.6 L7.5 19.3 C7.6 20.3 8.4 21 9.4 21 H14.6 C15.6 21 16.4 20.3 16.5 19.3 L17.5 6.6");

        p(FILTER, "M3.8 5.4 H20.2 L14 12.6 V19.9 L10 17.5 V12.6 Z");

        p(LOCK,
            "R 4.9 10.3 14.2 9.9 2.2",
            "M8.3 10.3 V7.6 C8.3 5.5 9.9 3.8 12 3.8 C14.1 3.8 15.7 5.5 15.7 7.6 V10.3",
            "D 12 15.2 1.35");

        p(MAIL,
            "R 3.2 5.4 17.6 13.2 2.4",
            "M3.7 7 L12 13.2 L20.3 7");

        p(OUT_LINK, "M7 17 L17 7", "M9.4 7 H17 V14.6");

        p(DOWNLOAD,
            "M12 3.6 V15.4",
            "M7.4 10.8 L12 15.4 L16.6 10.8",
            "M4.2 19.6 H19.8");

        p(SUN,
            "O 12 12 4.2",
            "M12 2.6 V4.7", "M12 19.3 V21.4", "M2.6 12 H4.7", "M19.3 12 H21.4",
            "M5.5 5.5 L7 7", "M17 17 L18.5 18.5", "M18.5 5.5 L17 7", "M7 17 L5.5 18.5");

        p(INFO, "O 12 12 8.7", "M12 10.9 V16.6", "D 12 7.8 1.15");

        p(HOME,
            "M3.6 10.6 L12 3.8 L20.4 10.6",
            "M5.5 9.3 V20 H18.5 V9.3");

        p(SPARKLES,
            "M11.4 3.8 L13 8.6 L17.8 10.2 L13 11.8 L11.4 16.6 L9.8 11.8 L5 10.2 L9.8 8.6 Z",
            "D 18.6 4.4 1.15", "D 5.4 17.6 1.15");

        p(TRUCK,
            "R 2.6 6.4 11 9.2 1.7",
            "M13.6 9.9 H17.2 L20.5 13.1 V15.6 H13.6",
            "O 6.9 17.9 2.1", "O 17.3 17.9 2.1");

        p(SWAP,
            "M3.8 8.4 H16.4", "M13.3 5.3 L16.4 8.4 L13.3 11.5",
            "M20.2 15.6 H7.6", "M10.7 12.5 L7.6 15.6 L10.7 18.7");

        // 退货：主干向右后折向下，左端带「回转」箭头 —— 单向回退语义，
        // 与 SWAP（双向互换，用于切换账套）区分开，避免同一个图标承担两种含义。
        p(RETURN,
            "M3.9 13.4 H15.1 C17.8 13.4 20.1 15.7 20.1 18.4",
            "M7.9 9.4 L3.9 13.4 L7.9 17.4");
    }

    public static boolean has(String name) { return T.containsKey(name); }

    /** 描边路径（已按 size 归一化到 0..size 的方框） */
    public static Path stroked(String name, float size) {
        return build(T.get(name), size);
    }

    /** 实心路径（圆点等） */
    public static Path solid(String name, float size) {
        return build(SOLID.get(name), size);
    }

    /**
     * 单条路径字符串 → Path（完整迷你路径解析器）
     *
     * ⚠ 历史 bug（v1.7.0 修复）：旧实现只取每段的**第一个命令字母**，于是
     * "M2.8 3.8 H5.3 L7.6 15.3 H18.7 …" 这类标准的「一段多命令」写法，
     * 除起笔外全部被丢弃 —— 表现为购物车只剩两个轮子、货箱 / 加号 / 扫码 / 人像整枚消失。
     *
     * 现按 SVG 语义先把整段切成 (命令, 参数…) 令牌，再逐令牌执行；
     * L/H/V 附带「一次可给多组参数」的隐式重复语义。
     */
    private static Path build(String[] segs, float size) {
        Path path = new Path();
        if (segs == null) return path;
        final float sc = size / 24f;
        float cx = 0, cy = 0;          // 当前笔点（未缩放坐标）
        float sx = 0, sy = 0;          // 当前子路径起点

        for (String seg : segs) {
            if (seg == null) continue;
            // ---------- ① 分词：把整段切成「命令 + 参数列表」 ----------
            java.util.List<Character> cmds = new java.util.ArrayList<>();
            java.util.List<float[]> args = new java.util.ArrayList<>();
            char cur = 0;
            java.util.List<Float> acc = new java.util.ArrayList<>();
            int i = 0, len = seg.length();
            while (i < len) {
                char ch = seg.charAt(i);
                if (ch >= 'A' && ch <= 'Z') {
                    if (cur != 0 && !acc.isEmpty()) { cmds.add(cur); args.add(toArr(acc)); }
                    cur = ch; acc = new java.util.ArrayList<>(); i++;
                    continue;
                }
                if (ch == ' ' || ch == ',' || ch == '\t' || ch == '\n') { i++; continue; }
                int st = i;
                if (ch == '-' || ch == '+') i++;
                while (i < len) {
                    char d = seg.charAt(i);
                    if ((d >= '0' && d <= '9') || d == '.') i++; else break;
                }
                if (i == st) { i++; continue; }
                try { acc.add(Float.parseFloat(seg.substring(st, i))); } catch (Exception ignore) { }
            }
            if (cur != 0 && !acc.isEmpty()) { cmds.add(cur); args.add(toArr(acc)); }

            // ---------- ② 执行 ----------
            for (int t = 0; t < cmds.size(); t++) {
                final char c = cmds.get(t);
                final float[] a = args.get(t);
                switch (c) {
                    case 'M':
                        if (a.length >= 2) {
                            cx = a[0]; cy = a[1]; sx = cx; sy = cy;
                            path.moveTo(cx * sc, cy * sc);
                            // 后续数值对按 L 处理（SVG 语义）
                            for (int q = 2; q + 1 < a.length; q += 2) {
                                cx = a[q]; cy = a[q + 1]; path.lineTo(cx * sc, cy * sc);
                            }
                        }
                        break;
                    case 'L':
                        for (int q = 0; q + 1 < a.length; q += 2) {
                            cx = a[q]; cy = a[q + 1]; path.lineTo(cx * sc, cy * sc);
                        }
                        break;
                    case 'H':
                        for (int q = 0; q < a.length; q++) { cx = a[q]; path.lineTo(cx * sc, cy * sc); }
                        break;
                    case 'V':
                        for (int q = 0; q < a.length; q++) { cy = a[q]; path.lineTo(cx * sc, cy * sc); }
                        break;
                    case 'C':
                        for (int q = 0; q + 5 < a.length; q += 6) {
                            path.cubicTo(a[q] * sc, a[q + 1] * sc, a[q + 2] * sc, a[q + 3] * sc,
                                a[q + 4] * sc, a[q + 5] * sc);
                            cx = a[q + 4]; cy = a[q + 5];
                        }
                        break;
                    case 'Q':
                        for (int q = 0; q + 3 < a.length; q += 4) {
                            path.quadTo(a[q] * sc, a[q + 1] * sc, a[q + 2] * sc, a[q + 3] * sc);
                            cx = a[q + 2]; cy = a[q + 3];
                        }
                        break;
                    case 'Z':
                        path.close(); cx = sx; cy = sy;
                        break;
                    case 'O':
                        if (a.length >= 3) {
                            float ox = a[0] * sc, oy = a[1] * sc, r = a[2] * sc;
                            path.addOval(ox - r, oy - r, ox + r, oy + r, Path.Direction.CW);
                        }
                        break;
                    case 'R':
                        if (a.length >= 5) {
                            float x = a[0] * sc, y = a[1] * sc, w = a[2] * sc, h = a[3] * sc, r = a[4] * sc;
                            path.addRoundRect(x, y, x + w, y + h, r, r, Path.Direction.CW);
                        }
                        break;
                    case 'D':
                        if (a.length >= 3) path.addCircle(a[0] * sc, a[1] * sc, a[2] * sc, Path.Direction.CW);
                        break;
                    default:
                        break;
                }
            }
        }
        return path;
    }

    private static float[] toArr(java.util.List<Float> l) {
        float[] out = new float[l.size()];
        for (int i = 0; i < out.length; i++) out[i] = l.get(i);
        return out;
    }

    private Ico() { }
}
