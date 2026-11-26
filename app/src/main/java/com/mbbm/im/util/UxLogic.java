package com.mbbm.im.util;

/**
 * v1.41.0 体验优化的纯 Java 公共判定：无 Android 依赖，JVM 单测直接测线上同一份实现。
 */
public final class UxLogic {
    private UxLogic() {}

    /** 导出文件名消毒：去掉路径分隔符与文件系统保留字符，空值兜底为 file。 */
    public static String safeFileName(String raw) {
        String s = (raw == null || raw.isEmpty()) ? "file" : raw;
        s = s.replaceAll("[\\\\/:*?\"<>|]", "_").trim();
        return s.isEmpty() ? "file" : s;
    }

    /** 多图下标夹逼；空数组返回 0（调用方需先判空）。 */
    public static int clampIndex(int index, int length) {
        if (length <= 0) return 0;
        return Math.max(0, Math.min(index, length - 1));
    }

    /**
     * 逐项判定当前页是否为 E2EE 图片。只要传了多图数组就进入多图模式：
     * 该项为空＝普通图（返回空串），越界也返回空串——绝不回退单图 id，否则普通图会被误当 E2EE 图。
     * 仅在无多图数组（null）时才使用单图 id。
     */
    public static String encIdAt(String[] encIds, int index, String singleEncId) {
        if (encIds != null) {
            if (index < 0 || index >= encIds.length) return "";
            String v = encIds[index];
            return (v == null) ? "" : v;
        }
        return (singleEncId == null) ? "" : singleEncId;
    }
}
