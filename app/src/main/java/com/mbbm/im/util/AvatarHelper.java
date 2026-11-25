package com.mbbm.im.util;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Typeface;
import android.graphics.drawable.BitmapDrawable;

/** 零二进制资源：按 PIN/昵称生成彩色圆头像 + 首字母（与 MBBM 家族风格一致）。 */
public class AvatarHelper {

    /** 由 PIN 稳定推导一个柔和高饱和色（与集群 colorForPin 同算法）。 */
    public static int colorForPin(String pin) {
        if (pin == null) pin = "?";
        int h = 0;
        for (int i = 0; i < pin.length(); i++) h = (h * 31 + pin.charAt(i)) % 360;
        return Color.HSVToColor(new float[]{h, 0.55f, 0.82f});
    }

    public static int colorFromString(String s) {
        if (s == null || s.isEmpty()) return 0xFF444444;
        try {
            if (s.startsWith("#")) return Color.parseColor(s);
        } catch (Exception ignored) {
        }
        return colorForPin(s);
    }

    public static BitmapDrawable avatar(Context ctx, String name, int color) {
        int size = 128;
        Bitmap b = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
        Canvas c = new Canvas(b);
        float cx = size / 2f, cy = size / 2f;
        float r = size / 2f - 3f;
        // 圆形底色
        Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
        fill.setColor(color);
        c.drawCircle(cx, cy, r, fill);
        // 细描边环（白，提升质感与边界）
        Paint ring = new Paint(Paint.ANTI_ALIAS_FLAG);
        ring.setStyle(Paint.Style.STROKE);
        ring.setColor(0xB3FFFFFF);
        ring.setStrokeWidth(3f);
        c.drawCircle(cx, cy, r, ring);
        // 首字母
        String ini = (name != null && !name.isEmpty()) ? name.substring(0, 1).toUpperCase() : "?";
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        p.setColor(Color.WHITE);
        p.setTextSize(size * 0.40f);
        p.setTextAlign(Paint.Align.CENTER);
        p.setTypeface(Typeface.DEFAULT_BOLD);
        float y = cy - (p.ascent() + p.descent()) / 2f;
        c.drawText(ini, cx, y, p);
        return new BitmapDrawable(ctx.getResources(), b);
    }

    public static BitmapDrawable avatar(Context ctx, String name, String colorOrPin) {
        return avatar(ctx, name, colorFromString(colorOrPin));
    }
}
