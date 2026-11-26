package com.mbbm.im.view;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.util.AttributeSet;
import android.view.View;

/**
 * 防泄露水印层：斜向平铺半透明「PIN + 日期」文字。
 *
 * <p>叠加在聊天内容之上，任何截屏 / 录屏都会带上水印，可溯源泄露者。
 * 本 View 不可点击、不消费触摸事件，触摸会穿透到下层。</p>
 */
public class WatermarkView extends View {

    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private String text = "MBBM";
    /** 倾斜角度（度）。 */
    private static final float ANGLE = -24f;
    /** 水印透明度（0-255），足够可辨认又不干扰阅读。 */
    private static final int ALPHA = 26;

    public WatermarkView(Context c) {
        super(c);
        init();
    }

    public WatermarkView(Context c, AttributeSet a) {
        super(c, a);
        init();
    }

    public WatermarkView(Context c, AttributeSet a, int s) {
        super(c, a, s);
        init();
    }

    private void init() {
        paint.setColor(Color.WHITE);
        paint.setAlpha(ALPHA);
        paint.setTextSize(sp(11f));
        paint.setStyle(Paint.Style.FILL);
        setClickable(false);
        setFocusable(false);
        setLayerType(LAYER_TYPE_HARDWARE, null);
    }

    /** 设置水印内容（通常为「PIN · yyyy-MM-dd」）。 */
    public void setWatermark(String t) {
        this.text = (t == null || t.isEmpty()) ? "MBBM" : t;
        invalidate();
    }

    private float sp(float v) {
        return v * getResources().getDisplayMetrics().scaledDensity;
    }

    private float dp(float v) {
        return v * getResources().getDisplayMetrics().density;
    }

    @Override
    public boolean onTouchEvent(android.view.MotionEvent event) {
        return false; // 触摸穿透，不影响下层交互
    }

    @Override
    protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        int w = getWidth();
        int h = getHeight();
        if (w == 0 || h == 0) return;

        float textW = paint.measureText(text);
        float stepX = textW + dp(56f);
        float stepY = dp(72f);

        canvas.save();
        canvas.rotate(ANGLE, w / 2f, h / 2f);
        // 旋转后需扩大绘制范围，避免四角出现空白
        float pad = Math.max(w, h) * 0.6f;
        int row = 0;
        for (float y = -pad; y < h + pad; y += stepY) {
            // 奇偶行错位，形成交错网格，更难被裁掉
            float offset = (row % 2 == 0) ? 0f : stepX / 2f;
            for (float x = -pad + offset; x < w + pad; x += stepX) {
                canvas.drawText(text, x, y, paint);
            }
            row++;
        }
        canvas.restore();
    }
}
