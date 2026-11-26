package com.mbbm.im.activity;

/**
 * 看图器缩放 / 平移纯手势数学（v1.35.0 新增，零 Android 依赖，供 JVM 单测直接覆盖）。
 *
 * 视图模型：屏幕坐标 = scale * 内容坐标 + pan（左上角基线，pan 为缩放后像素偏移）。
 * 覆盖：缩放钳制 / 保持焦点缩放 / 双击目标 / 平移边界（防拉出空白）与拖动钳制。
 */
public final class ZoomGestureLogic {

    private ZoomGestureLogic() {
    }

    /** 缩放钳制：cur 乘以 factor 后收敛到 [min, max]。 */
    public static float clampScale(float cur, float factor, float min, float max) {
        float next = cur * factor;
        if (next < min) return min;
        if (next > max) return max;
        return next;
    }

    /**
     * 双击目标缩放：放大态（>1）双击还原 1，常态双击放大到 zoomIn。
     */
    public static float doubleTapTarget(float cur, float zoomIn) {
        return cur > 1f ? 1f : zoomIn;
    }

    /**
     * 该轴最大可平移量：内容(缩放后)比视口大才允许平移，超出的部分可向两侧各偏移一半；
     * 内容不超视口则返回 0（无拖动空间，保持居中/贴合，不拉出空白）。
     *
     * @param contentAxis 内容原始边长（宽或高）
     * @param viewAxis    视口边长（宽或高）
     * @param scale       当前缩放
     */
    public static float maxPan(float contentAxis, float viewAxis, float scale) {
        float scaled = contentAxis * scale;
        if (scaled <= viewAxis) return 0f;
        return (scaled - viewAxis) / 2f;
    }

    /** 平移钳制到 [-maxPan, maxPan]；maxPan<=0（无拖动空间）时强制居中 0。 */
    public static float clampPan(float pan, float maxPan) {
        if (maxPan <= 0f) return 0f;
        if (pan < -maxPan) return -maxPan;
        if (pan > maxPan) return maxPan;
        return pan;
    }

    /**
     * 拖动累加并钳制：手势位移 dist（dx/dy）使 pan 反向减少。
     */
    public static float applyScroll(float pan, float dist, float maxPan) {
        return clampPan(pan - dist, maxPan);
    }

    /**
     * 保持焦点缩放：两指围绕焦点缩放时，缩放前后焦点处的图像点位置不变。
     * pan' = focus - (newScale/oldScale) * (focus - pan)
     */
    public static float keepFocusPan(float pan, float focus, float oldScale, float newScale) {
        float ratio = newScale / oldScale;
        return focus - ratio * (focus - pan);
    }
}
