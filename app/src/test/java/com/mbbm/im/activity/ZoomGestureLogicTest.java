package com.mbbm.im.activity;

import org.junit.Test;

import static org.junit.Assert.assertEquals;

/**
 * ZoomGestureLogic（看图器手势纯数学）单测（v1.35.0）。
 * 覆盖：缩放钳制上下界 / 双击目标切换 / 平移边界（内容不超视口=不可拖）/
 * 平移钳制与拖动累加 / 保持焦点缩放（焦点处图像点不动）。
 */
public class ZoomGestureLogicTest {

    private static final float MIN = 1f, MAX = 5f;
    private static final float ZOOM_IN = 2.5f;

    private static void assertClose(float exp, float act) {
        assertEquals(exp, act, 1e-4f);
    }

    // ---------------- 缩放钳制 ----------------

    @Test
    public void clampScale_normal_upper_lower() {
        assertClose(2.0f, ZoomGestureLogic.clampScale(1f, 2f, MIN, MAX));   // 常规放大
        assertClose(1.0f, ZoomGestureLogic.clampScale(1f, 0.5f, MIN, MAX)); // 缩小触底钳回到最小 1
        assertClose(5.0f, ZoomGestureLogic.clampScale(4f, 2f, MIN, MAX));   // 撞上限
        assertClose(3.0f, ZoomGestureLogic.clampScale(5f, 0.6f, MIN, MAX)); // 从上限回落
    }

    // ---------------- 双击目标 ----------------

    @Test
    public void doubleTap_toggle_in_out() {
        assertClose(ZOOM_IN, ZoomGestureLogic.doubleTapTarget(1f, ZOOM_IN));   // 常态 → 放大
        assertClose(1f, ZoomGestureLogic.doubleTapTarget(ZOOM_IN, ZOOM_IN));   // 放大 → 还原
        assertClose(1f, ZoomGestureLogic.doubleTapTarget(5f, ZOOM_IN));        // 最大缩放也双击还原
    }

    // ---------------- 平移边界 ----------------

    @Test
    public void maxPan_zero_when_content_fits() {
        assertEquals(0f, ZoomGestureLogic.maxPan(300f, 400f, 1f), 0f);   // 内容小于视口
        assertEquals(0f, ZoomGestureLogic.maxPan(400f, 400f, 1f), 0f);   // 恰好相等
        assertEquals(0f, ZoomGestureLogic.maxPan(200f, 400f, 1.5f), 0f); // 放大后仍小于视口（200*1.5=300<400）
    }

    @Test
    public void maxPan_half_overshoot_when_larger() {
        // 内容 300x，视口 400，scale 2 -> 缩放后 600，超出 200，两侧各 100
        assertClose(100f, ZoomGestureLogic.maxPan(300f, 400f, 2f));
        // 内容 500x，视口 400，scale 1 -> 缩放后 500，超出 100，两侧各 50
        assertClose(50f, ZoomGestureLogic.maxPan(500f, 400f, 1f));
    }

    // ---------------- 平移钳制 / 拖动 ----------------

    @Test
    public void clampPan_center_and_bounds() {
        assertEquals(0f, ZoomGestureLogic.clampPan(0f, 0f), 0f);
        assertEquals(0f, ZoomGestureLogic.clampPan(30f, 0f), 0f);   // 无拖动空间强制居中
        assertEquals(-50f, ZoomGestureLogic.clampPan(-90f, 50f), 0f); // 撞负向界
        assertEquals(50f, ZoomGestureLogic.clampPan(80f, 50f), 0f);    // 撞正向界
        assertClose(10f, ZoomGestureLogic.clampPan(10f, 50f));         // 界内不动
    }

    @Test
    public void applyScroll_accumulate_and_clamp_both_directions() {
        assertEquals(100f, ZoomGestureLogic.applyScroll(0f, -100f, 100f), 0f); // 右拖累计 100
        assertEquals(100f, ZoomGestureLogic.applyScroll(90f, -100f, 100f), 0f); // 越界钳到 100
        assertEquals(-100f, ZoomGestureLogic.applyScroll(0f, 100f, 100f), 0f);  // 左拖累计 -100
        assertEquals(0f, ZoomGestureLogic.applyScroll(50f, 50f, 100f), 0f);     // 拖回居中
    }

    // ---------------- 保持焦点缩放 ----------------

    @Test
    public void keepFocusPan_focus_content_point_stays() {
        // 模型：screen = scale * content + pan
        float focus = 100f, pan = 10f, old = 2f, newS = 4f;
        float pan2 = ZoomGestureLogic.keepFocusPan(pan, focus, old, newS);
        assertClose(-80f, pan2);
        // 焦点处内容点不变：content = (focus - pan)/old，缩放后 screen = newS*content + pan2
        float content = (focus - pan) / old;
        assertClose(focus, newS * content + pan2);
    }

    @Test
    public void keepFocusPan_unchanged_scale_keeps_pan() {
        assertClose(10f, ZoomGestureLogic.keepFocusPan(10f, 100f, 2.5f, 2.5f));
    }
}
