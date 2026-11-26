package com.mbbm.im.core;

/**
 * 截图水印可见性策略（纯逻辑，可 JUnit 单测）。
 * 常驻极淡水印(反泄密：任何截图都含账号痕迹)；截图事件触发时拉高可见度作反馈。
 */
public final class WatermarkHelper {
    public static final float BASE_ALPHA = 0.05f;
    public static final float FLASH_ALPHA = 0.5f;

    private WatermarkHelper() {
    }

    /** 返回水印应设的 alpha：截图闪烁=true 时高亮，否则常驻淡隐。 */
    public static float alphaForState(boolean screenshotFlash) {
        return screenshotFlash ? FLASH_ALPHA : BASE_ALPHA;
    }
}
