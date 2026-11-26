package com.xiaomei.erp;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.graphics.drawable.GradientDrawable;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;

/**
 * 小莓ERP · 矢量图标视图
 *
 * 不持有任何图片资源：路径来自 {@link Ico} 的代码路径表，颜色由主题实时注入。
 * 换肤时调用 {@link #setColor(int)} 即可，无需重建资源、无闪烁。
 * 同一控件亦可切到「环形进度」模式，用于加载指示与占比环。
 */
public class IconView extends View {

    private final int wantPx;
    private final Paint sp = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint fp = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint rp = new Paint(Paint.ANTI_ALIAS_FLAG);

    private String name;
    private int color;
    private float weight;
    private boolean solidOnly;
    private boolean ringMode;
    private int ringTrack;
    private float ringSweep;   // 0..360

    private Path pathStroke, pathSolid;
    private int builtAt = -1;

    public IconView(Context c, String name, int color, int px, float weight) {
        super(c);
        this.name = name;
        this.color = color;
        this.weight = weight <= 0 ? 1f : weight;
        this.wantPx = px <= 0 ? Kit.dp(c, 20) : px;
        sp.setStyle(Paint.Style.STROKE);
        sp.setStrokeCap(Paint.Cap.ROUND);
        sp.setStrokeJoin(Paint.Join.ROUND);
        fp.setStyle(Paint.Style.FILL);
        rp.setStyle(Paint.Style.STROKE);
        rp.setStrokeCap(Paint.Cap.ROUND);
    }

    public IconView(Context c, String name, int color, int px) {
        this(c, name, color, px, 1f);
    }

    public void setColor(int c) { if (c != color) { color = c; invalidate(); } }

    public int color() { return color; }

    public void setIcon(String n) {
        if (n != null && !n.equals(name)) { name = n; builtAt = -1; invalidate(); }
    }

    public IconView solidOnly(boolean v) { solidOnly = v; invalidate(); return this; }

    public void setWeight(float w) { weight = w <= 0 ? 1f : w; builtAt = -1; invalidate(); }

    /** 切到环形进度：track 为底环色，pct∈[0,1] 为高亮弧占比 */
    public void asRing(int track, float pct) {
        ringMode = true;
        ringTrack = track;
        ringSweep = Math.max(0f, Math.min(1f, pct)) * 360f;
        invalidate();
    }

    @Override protected void onMeasure(int wSpec, int hSpec) {
        setMeasuredDimension(resolveSize(wantPx, wSpec), resolveSize(wantPx, hSpec));
    }

    @Override protected void onDraw(Canvas canvas) {
        float s = Math.min(getWidth(), getHeight());
        if (s <= 0) return;

        if (ringMode) {
            float sw = Math.max(2f, s * 0.105f);
            float inset = sw / 2f;
            RectF box = new RectF(inset, inset, s - inset, s - inset);
            rp.setStrokeWidth(sw);
            rp.setColor(ringTrack);
            canvas.drawArc(box, 0, 360, false, rp);
            if (ringSweep > 0) {
                rp.setColor(color);
                canvas.drawArc(box, -90f, ringSweep, false, rp);
            }
            return;
        }

        if (name == null) return;
        if (builtAt != (int) s) {
            pathStroke = Ico.stroked(name, s);
            pathSolid = Ico.solid(name, s);
            builtAt = (int) s;
        }
        if (!solidOnly && pathStroke != null && !pathStroke.isEmpty()) {
            sp.setColor(color);
            sp.setStrokeWidth(Math.max(1f, s * (2f / 24f) * weight));
            canvas.drawPath(pathStroke, sp);
        }
        if (pathSolid != null && !pathSolid.isEmpty()) {
            fp.setColor(color);
            canvas.drawPath(pathSolid, fp);
        }
    }

    // ==================== 便捷构造 ====================

    public static IconView of(Context c, String name, int color, int dpSize) {
        return new IconView(c, name, color, Kit.dp(c, dpSize));
    }

    /** 图标 + 圆形语义底的徽标（列表行首、快捷入口常用） */
    public static FrameLayout badge(Context c, String name, int fg, int bg, int dpBox, float iconRatio) {
        int box = Kit.dp(c, dpBox);
        FrameLayout f = new FrameLayout(c);
        GradientDrawable g = new GradientDrawable();
        g.setShape(GradientDrawable.OVAL);
        g.setColor(bg);
        f.setBackground(g);
        int is = Math.round(box * (iconRatio <= 0 ? 0.54f : iconRatio));
        IconView ic = new IconView(c, name, fg, is, 1f);
        FrameLayout.LayoutParams p = new FrameLayout.LayoutParams(is, is);
        p.gravity = Gravity.CENTER;
        f.addView(ic, p);
        f.setLayoutParams(new ViewGroup.LayoutParams(box, box));
        return f;
    }
}
