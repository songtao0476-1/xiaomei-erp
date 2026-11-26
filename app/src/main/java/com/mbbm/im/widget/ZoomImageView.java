package com.mbbm.im.widget;

import android.content.Context;
import android.graphics.Matrix;
import android.graphics.drawable.Drawable;
import android.util.AttributeSet;
import android.view.GestureDetector;
import android.view.MotionEvent;
import android.view.ScaleGestureDetector;

import androidx.appcompat.widget.AppCompatImageView;

import com.mbbm.im.activity.ZoomGestureLogic;

/**
 * 全屏看图控件（v1.35.0 升级）：
 * - 双指缩放 [1x, 5x]：缩放围绕两指焦点，焦点处的图像点保持不动；
 * - 双击：常态放大 2.5x（以双击点为焦点），放大态双击还原；
 * - 放大后单指拖动查看，边界钳制（内容不超视口时不可拖，杜绝拖出空白）；
 * - 全部手势数学收敛到 ZoomGestureLogic（零 Android 依赖），生产与单测同一实现。
 */
public class ZoomImageView extends AppCompatImageView {
    private ScaleGestureDetector scaleDetector;
    private GestureDetector gestureDetector;
    private final Matrix matrix = new Matrix();

    private float scale = 1f;
    private float panX, panY;        // 缩放后像素平移（左上角基线）
    private int vw = 1, vh = 1;      // 视口尺寸
    private int cw = 1, ch = 1;      // 内容（原始图）尺寸
    private static final float MIN = 1f, MAX = 5f, ZOOM_IN = 2.5f;

    public ZoomImageView(Context c) { super(c); init(c); }
    public ZoomImageView(Context c, AttributeSet a) { super(c, a); init(c); }
    public ZoomImageView(Context c, AttributeSet a, int d) { super(c, a, d); init(c); }

    private void init(Context c) {
        setScaleType(ScaleType.MATRIX);
        scaleDetector = new ScaleGestureDetector(c, new ScaleGestureDetector.SimpleOnScaleGestureListener() {
            @Override
            public boolean onScaleBegin(ScaleGestureDetector d) {
                return true;
            }

            @Override
            public boolean onScale(ScaleGestureDetector d) {
                float next = ZoomGestureLogic.clampScale(scale, d.getScaleFactor(), MIN, MAX);
                // 保持两指焦点下的内容点不动（缩放级联修正平移）
                panX = ZoomGestureLogic.keepFocusPan(panX, d.getFocusX(), scale, next);
                panY = ZoomGestureLogic.keepFocusPan(panY, d.getFocusY(), scale, next);
                scale = next;
                clampPans();
                apply();
                return true;
            }
        });
        gestureDetector = new GestureDetector(c, new GestureDetector.SimpleOnGestureListener() {
            @Override
            public boolean onDown(MotionEvent e) {
                return true;
            }

            @Override
            public boolean onScroll(MotionEvent e1, MotionEvent e2, float dx, float dy) {
                // 单指拖动：位移反向叠加到平移，越界钳制防拖出空白
                panX = ZoomGestureLogic.applyScroll(panX, dx, maxPanX());
                panY = ZoomGestureLogic.applyScroll(panY, dy, maxPanY());
                apply();
                return true;
            }

            @Override
            public boolean onDoubleTap(MotionEvent e) {
                float target = ZoomGestureLogic.doubleTapTarget(scale, ZOOM_IN);
                if (target <= 1f) {
                    scale = 1f;
                    panX = 0f;
                    panY = 0f;
                } else {
                    float old = scale;
                    panX = ZoomGestureLogic.keepFocusPan(panX, e.getX(), old, target);
                    panY = ZoomGestureLogic.keepFocusPan(panY, e.getY(), old, target);
                    scale = target;
                }
                clampPans();
                apply();
                return true;
            }
        });
        gestureDetector.setIsLongpressEnabled(false);
    }

    private float maxPanX() {
        return ZoomGestureLogic.maxPan(cw, vw, scale);
    }

    private float maxPanY() {
        return ZoomGestureLogic.maxPan(ch, vh, scale);
    }

    private void clampPans() {
        panX = ZoomGestureLogic.clampPan(panX, maxPanX());
        panY = ZoomGestureLogic.clampPan(panY, maxPanY());
    }

    private void apply() {
        matrix.reset();
        matrix.postScale(scale, scale);
        matrix.postTranslate(panX, panY);
        setImageMatrix(matrix);
    }

    @Override
    protected void onSizeChanged(int w, int h, int ow, int oh) {
        super.onSizeChanged(w, h, ow, oh);
        vw = Math.max(1, w);
        vh = Math.max(1, h);
        clampPans();
        apply();
    }

    @Override
    public void setImageDrawable(Drawable d) {
        super.setImageDrawable(d);
        if (d != null) {
            cw = Math.max(1, d.getIntrinsicWidth());
            ch = Math.max(1, d.getIntrinsicHeight());
            scale = 1f;
            panX = 0f;
            panY = 0f;
            apply();
        }
    }

    @Override
    public boolean onTouchEvent(MotionEvent e) {
        scaleDetector.onTouchEvent(e);
        gestureDetector.onTouchEvent(e);
        return true;
    }
}
