package com.xiaomei.erp;

import android.view.Gravity;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 移动端业务屏公用工具集（v3.27 新增：库存 / 采购 / 客户 / 整机 / 报表 / 财务 六大屏共用）
 *
 * 只做「取数兜底 + 状态语义 + 版式小件」三件事，避免六个屏各写一套格式化与配色，
 * 也保证同一状态在六个屏里颜色一致（网页端状态色同样取自这里映射的语义）。
 */
final class Mob {

    private Mob() { }

    // ==================== 状态语义 ====================

    /** 业务单据状态（销售 / 采购 / 调拨） */
    static int docColor(XTheme th, String s) {
        if (s == null) return th.SUB;
        switch (s) {
            case "draft": return th.WARN;
            case "confirmed": return th.OK;
            case "cancelled": return th.DIM;
            default: return th.SUB;
        }
    }

    static String docText(String s) {
        if (s == null) return "—";
        switch (s) {
            case "draft": return "待确认";
            case "confirmed": return "已确认";
            case "cancelled": return "已取消";
            default: return s;
        }
    }

    /** 盘点单状态 */
    static int takeColor(XTheme th, String s) {
        if (s == null) return th.SUB;
        switch (s) {
            case "counting": return th.WARN;
            case "reviewing": return th.BLUE;
            case "completed": return th.OK;
            case "cancelled": return th.DIM;
            default: return th.SUB;
        }
    }

    static String takeText(String s) {
        if (s == null) return "—";
        switch (s) {
            case "counting": return "盘点中";
            case "reviewing": return "待复核";
            case "completed": return "已完成";
            case "cancelled": return "已取消";
            default: return s;
        }
    }

    /** 工单状态（与 store.js SERVICE_STATUS_LABEL 保持一致） */
    static String svcText(String s) {
        if (s == null) return "—";
        switch (s) {
            case "open": return "待修";
            case "progress": return "维修中";
            case "settle": return "待结算";
            case "done": return "已完工";
            case "cancelled": return "已取消";
            default: return s;
        }
    }

    /** 整机状态（与 store.js MACHINE_STATUS_LABEL 一致） */
    static String macText(String s) {
        if (s == null) return "—";
        switch (s) {
            case "instock": return "在库";
            case "sold": return "已售";
            case "warranty": return "保修";
            case "retired": return "报废";
            default: return s;
        }
    }

    static int macColor(XTheme th, String s) {
        if (s == null) return th.SUB;
        switch (s) {
            case "instock": return th.OK;
            case "sold": return th.BLUE;
            case "warranty": return th.WARN;
            case "retired": return th.DIM;
            default: return th.SUB;
        }
    }

    /** 批次效期状态（与 store.js BATCH_STATUS_LABEL 一致） */
    static int batchColor(XTheme th, String key) {
        if (key == null) return th.SUB;
        switch (key) {
            case "expired": return th.DANGER;
            case "d7": return th.DANGER;
            case "d30": return th.WARN;
            case "d90": return th.BLUE;
            case "ok": return th.OK;
            default: return th.DIM;
        }
    }

    /** 客户等级色 */
    static int levelColor(XTheme th, String lv) {
        if (lv == null) return th.SUB;
        switch (lv) {
            case "A": return th.ACC;
            case "B": return th.BLUE;
            case "C": return th.AMBER;
            default: return th.DIM;
        }
    }

    /** 应收账龄色（越久越红） */
    static int ageColor(XTheme th, double days) {
        if (days < 30) return th.OK;
        if (days < 60) return th.BLUE;
        if (days < 90) return th.AMBER;
        return th.DANGER;
    }

    // —— CRM 文案与网页端保持完全一致（网页端 CRM_LEVEL / CRM_KIND / CRM_STAGE_DEF） ——

    static String crmLevel(String lv) {
        if (lv == null) return "B·优质";
        switch (lv) {
            case "A": return "A·重点";
            case "C": return "C·普通";
            case "D": return "D·潜力";
            default: return "B·优质";
        }
    }

    static String crmKind(String kd) {
        if (kd == null) return "其他";
        switch (kd) {
            case "call": return "电话";
            case "visit": return "拜访";
            case "wechat": return "微信";
            case "after_sale": return "售后";
            default: return "其他";
        }
    }

    static String crmKindIcon(String kd) {
        if (kd == null) return "MORE";
        switch (kd) {
            case "call": return Ico.BELL;
            case "visit": return Ico.HOME;
            case "wechat": return Ico.MAIL;
            case "after_sale": return Ico.TRUCK;
            default: return Ico.EDIT;
        }
    }

    static String crmStage(String st) {
        if (st == null) return "—";
        switch (st) {
            case "qualify": return "初步接洽";
            case "analyze": return "需求确认";
            case "quote": return "方案报价";
            case "negotiate": return "商务谈判";
            case "won": return "已赢单";
            case "lost": return "已输单";
            default: return st;
        }
    }

    static String leadStatus(String st) {
        if (st == null) return "—";
        switch (st) {
            case "new": return "新线索";
            case "contacting": return "跟进中";
            case "converted": return "已转化";
            case "discarded": return "已放弃";
            default: return st;
        }
    }

    // ==================== 取值兜底 ====================

    static String dash(String s) {
        return (s == null || s.isEmpty() || "null".equals(s)) ? "—" : s;
    }

    /** 取第一个非空串（用于「机型名 优先，否则机型类别」这类兜底） */
    static String firstNonEmpty(String a, String b) {
        if (a != null && !a.isEmpty() && !"null".equals(a)) return a;
        if (b != null && !b.isEmpty() && !"null".equals(b)) return b;
        return "";
    }

    static double num(JSONObject o, String key) {
        return o == null ? 0 : o.optDouble(key, 0);
    }

    static int intg(JSONObject o, String key) {
        return o == null ? 0 : o.optInt(key, 0);
    }

    static String str(JSONObject o, String key) {
        return o == null ? "" : o.optString(key, "");
    }

    static JSONArray arr(JSONObject o, String key) {
        if (o == null) return new JSONArray();
        JSONArray a = o.optJSONArray(key);
        return a == null ? new JSONArray() : a;
    }

    static JSONObject obj(JSONObject o, String key) {
        if (o == null) return new JSONObject();
        JSONObject x = o.optJSONObject(key);
        return x == null ? new JSONObject() : x;
    }

    // ==================== 版式小件 ====================

    /** 三等分指标行（label 上、值中、脚注下），用于卡片内的横向数据带 */
    static LinearLayout triple(Kit k, XTheme th, String[][] cells) {
        LinearLayout r = k.row();
        for (int i = 0; i < cells.length; i++) {
            LinearLayout c = k.col();
            c.setGravity(Gravity.CENTER);
            c.addView(k.txt(cells[i][0], Kit.T_MICRO, th.DIM));
            TextView v = k.num(cells[i][1], Kit.T_H3, th.TXT, true);
            v.setPadding(0, k.dp(5), 0, 0);
            c.addView(v);
            if (cells[i].length > 2 && !cells[i][2].isEmpty()) {
                c.addView(k.txt(cells[i][2], Kit.T_MICRO, th.SUB), k.fullTop(3));
            }
            LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(0, -2, 1f);
            if (i > 0) cp.leftMargin = k.dp(6);
            r.addView(c, cp);
        }
        return r;
    }

    /** 单个指标块（左标签 + 右数值），用于卡片的紧凑行 */
    static LinearLayout metric(Kit k, XTheme th, String label, String value, int valueColor) {
        LinearLayout r = k.row();
        r.setGravity(Gravity.CENTER_VERTICAL);
        r.addView(k.txt(label, Kit.T_CAP, th.SUB), new LinearLayout.LayoutParams(0, -2, 1f));
        r.addView(k.num(value, Kit.T_BODY, valueColor, true));
        return r;
    }

    /** 列表底部：加载更多 / 已到底 / 空 */
    static LinearLayout footer(Kit k, XTheme th, boolean loading, boolean noMore, int loaded, final Runnable more) {
        LinearLayout f = k.col();
        f.setGravity(Gravity.CENTER);
        f.setPadding(0, k.dp(14), 0, k.dp(14));
        if (loading) {
            f.addView(k.txt("加载中…", Kit.T_CAP, th.DIM));
        } else if (noMore) {
            // 0 条时不再补「暂无数据」——页面自身已渲染带图标与引导语的空态，
            // 这里再补一句会出现「空态 + 暂无数据」双层叠加（v1.8.0 实机验收发现）。
            if (loaded > 0) f.addView(k.txt("已显示全部 " + loaded + " 条", Kit.T_CAP, th.DIM));
        } else {
            TextView b = k.ghostBtn("加载更多", more);
            b.setGravity(Gravity.CENTER);
            f.addView(b);
        }
        return f;
    }

    /** 带底色的小标签（状态 / 等级） */
    static TextView pill(Kit k, XTheme th, String label, int color) {
        TextView t = k.strong(label, Kit.T_MICRO, color);
        t.setBackground(k.softBlock(color, Kit.R_PILL));
        t.setPadding(k.dp(8), k.dp(3), k.dp(8), k.dp(3));
        return t;
    }

    /** 大字指标的 mini 块（左标签右值，等宽） */
    static LinearLayout mini(Kit k, XTheme th, String label, String value, int color, boolean withGap) {
        LinearLayout c = k.col();
        c.addView(k.txt(label, Kit.T_MICRO, th.DIM));
        TextView v = k.num(value, Kit.T_H3, color, true);
        v.setPadding(0, k.dp(4), 0, 0);
        c.addView(v);
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, -2, 1f);
        if (withGap) p.leftMargin = k.dp(10);
        c.setLayoutParams(p);
        return c;
    }

    /** 简单信息行：key 左、value 右 */
    static LinearLayout line(Kit k, XTheme th, String key, String value, int valueColor) {
        LinearLayout r = k.row();
        r.setGravity(Gravity.CENTER_VERTICAL);
        r.setPadding(0, k.dp(7), 0, k.dp(7));
        TextView kk = k.txt(key, Kit.T_CAP, th.SUB);
        r.addView(kk, new LinearLayout.LayoutParams(0, -2, 1f));
        TextView vv = k.strong(dash(value), Kit.T_CAP, valueColor);
        vv.setGravity(Gravity.RIGHT);
        r.addView(vv);
        return r;
    }
}
