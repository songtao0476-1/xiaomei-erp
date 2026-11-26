package com.mbbm.im.activity;

/**
 * 看图器翻页纯逻辑（v1.32.0 新增，零 Android 依赖，供 JVM 单测直接覆盖）：
 * 相邻预加载候选索引计算（index±1，越界裁剪到 [0, len-1]）。
 */
public final class PagerLogic {
    private PagerLogic() {
    }

    /**
     * 返回需要后台预加载的相邻索引（升序、不含自身）。
     *
     * @param index 当前展示下标
     * @param len   总张数
     * @return 候选索引数组；单图（len<=1）或（len>1 但 index 非法）时为空数组
     */
    public static int[] prefetchIndexes(int index, int len) {
        if (len <= 1 || index < 0 || index >= len) return new int[0];
        int[] r = new int[Math.min(2, len)];
        int n = 0;
        if (index - 1 >= 0) r[n++] = index - 1;
        if (index + 1 < len) r[n++] = index + 1;
        if (n == r.length) return r;
        int[] t = new int[n];
        System.arraycopy(r, 0, t, 0, n);
        return t;
    }
}
