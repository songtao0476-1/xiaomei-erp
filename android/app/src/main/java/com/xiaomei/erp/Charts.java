package com.xiaomei.erp;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.DashPathEffect;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.graphics.Shader;
import android.view.View;
import android.view.animation.DecelerateInterpolator;

import java.text.DecimalFormat;
import java.util.Locale;

/**
 * 小莓ERP · 自绘图表（零第三方依赖、零图片资源）
 *
 * 全部用 Canvas 直接绘制，颜色随主题实时变化。
 * 相比接入 MPAndroidChart 这类库，体积零增长、无反射开销、换肤即生效。
 */
public final class Charts {

    private Charts() { }

    // ============================================================
    //  折线趋势图（近 N 日销售额）
    // ============================================================
    public static class Trend extends View {
        private double[] vals = new double[0];
        private String[] labels = new String[0];
        private final Paint pGrid = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint pLine = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint pArea = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint pDot = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint pText = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint pAvg = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Path path = new Path();
        private final Path area = new Path();
        private XTheme th;
        private float reveal = 1f;
        private final Kit k;
        private final DecimalFormat df = new DecimalFormat("#,##0.#");

        public Trend(Context c, Kit kit, XTheme theme) {
            super(c);
            k = kit;
            th = theme;
            pLine.setStyle(Paint.Style.STROKE);
            pLine.setStrokeCap(Paint.Cap.ROUND);
            pLine.setStrokeJoin(Paint.Join.ROUND);
            pDot.setStyle(Paint.Style.FILL);
            pText.setTextAlign(Paint.Align.CENTER);
            pAvg.setStyle(Paint.Style.STROKE);
            setLayerType(LAYER_TYPE_SOFTWARE, null);
        }

        public void setTheme(XTheme t) { th = t; refresh(); }

        public void setData(double[] v, String[] lb) {
            vals = v == null ? new double[0] : v;
            labels = lb == null ? new String[0] : lb;
            refresh();
        }

        private void refresh() {
            pLine.setStrokeWidth(k.dp(2.4f));
            pLine.setColor(th.ACC);
            pDot.setColor(th.ACC);
            pText.setTextSize(Kit.sp(getContext(), 10.5f));
            pText.setColor(th.DIM);
            pAvg.setStrokeWidth(k.dp(1f));
            pAvg.setColor(XTheme.alpha(th.BLUE, 0.75f));
            pAvg.setPathEffect(new DashPathEffect(new float[]{k.dp(4), k.dp(4)}, 0));
            invalidate();
        }

        /** 播放入场生长动画 */
        public void animateIn() {
            ValueAnimator a = ValueAnimator.ofFloat(0f, 1f);
            a.setDuration(760);
            a.setInterpolator(new DecelerateInterpolator());
            a.addUpdateListener(x -> { reveal = (float) x.getAnimatedValue(); invalidate(); });
            a.start();
        }

        @Override protected void onMeasure(int ws, int hs) {
            int h = resolveSize(k.dp(168), hs);
            setMeasuredDimension(resolveSize(k.dp(320), ws), h);
        }

        @Override protected void onDraw(Canvas c) {
            int W = getWidth(), H = getHeight();
            if (W <= 0 || H <= 0) return;
            float pl = k.dp(46), pr = k.dp(10), pt = k.dp(14), pb = k.dp(22);
            float cw = W - pl - pr, ch = H - pt - pb;
            if (cw <= 0 || ch <= 0) return;

            double max = 0;
            for (double v : vals) max = Math.max(max, v);
            double nice = niceMax(max);
            if (nice <= 0) nice = 1;

            pGrid.setStrokeWidth(Math.max(1f, k.dp(1f)));
            pGrid.setColor(XTheme.alpha(th.LINE, th.light ? 0.9f : 0.75f));
            pText.setTextAlign(Paint.Align.RIGHT);
            for (int i = 0; i <= 3; i++) {
                float y = pt + ch * i / 3f;
                c.drawLine(pl, y, pl + cw, y, pGrid);
                double v = nice * (3 - i) / 3.0;
                c.drawText(df.format(v), pl - k.dp(7), y + k.dp(3.6f), pText);
            }

            if (vals.length == 0) {
                pText.setTextAlign(Paint.Align.CENTER);
                pText.setColor(th.DIM);
                c.drawText("暂无销售数据", pl + cw / 2f, pt + ch / 2f, pText);
                return;
            }

            int n = vals.length;
            float step = n == 1 ? 0 : cw / (n - 1);
            float[] px = new float[n], py = new float[n];
            for (int i = 0; i < n; i++) {
                px[i] = pl + step * i;
                py[i] = pt + ch - (float) (vals[i] / nice * ch);
            }

            // 均值虚线
            double sum = 0;
            for (double v : vals) sum += v;
            double avg = sum / n;
            if (avg > 0) {
                float ay = pt + ch - (float) (avg / nice * ch);
                c.drawLine(pl, ay, pl + cw, ay, pAvg);
            }

            // 面积渐变
            area.reset();
            area.moveTo(px[0], pt + ch);
            for (int i = 0; i < n; i++) area.lineTo(px[i], py[i]);
            area.lineTo(px[n - 1], pt + ch);
            area.close();
            pArea.setShader(new LinearGradient(0, pt, 0, pt + ch,
                XTheme.alpha(th.ACC, th.light ? 0.26f : 0.34f),
                XTheme.alpha(th.ACC, 0.01f), Shader.TileMode.CLAMP));

            // 主线
            path.reset();
            for (int i = 0; i < n; i++) {
                if (i == 0) path.moveTo(px[i], py[i]);
                else path.lineTo(px[i], py[i]);
            }

            int save = c.save();
            c.clipRect(pl - k.dp(4), 0, pl + cw * reveal + k.dp(8), H);
            c.drawPath(area, pArea);
            c.drawPath(path, pLine);

            // 数据点
            for (int i = 0; i < n; i++) {
                float r = k.dp(i == n - 1 ? 4.2f : 2.6f);
                if (i == n - 1) {
                    pDot.setColor(XTheme.alpha(th.ACC, 0.24f));
                    c.drawCircle(px[i], py[i], r + k.dp(3.4f), pDot);
                }
                pDot.setColor(i == n - 1 ? th.ACC : (th.light ? 0xFFFFFFFF : th.PANEL));
                c.drawCircle(px[i], py[i], r, pDot);
                pDot.setColor(th.ACC);
                pDot.setStyle(Paint.Style.STROKE);
                pDot.setStrokeWidth(k.dp(1.8f));
                c.drawCircle(px[i], py[i], r, pDot);
                pDot.setStyle(Paint.Style.FILL);
            }

            // 末点数值气泡
            if (n > 0) {
                pText.setTextAlign(Paint.Align.RIGHT);
                pText.setColor(th.ACC);
                pText.setFakeBoldText(true);
                float tx = Math.min(px[n - 1], pl + cw);
                c.drawText(k.shortMoney(vals[n - 1]), tx, py[n - 1] - k.dp(9), pText);
                pText.setFakeBoldText(false);
            }
            c.restore();

            // X 轴标签（稀疏显示）
            pText.setTextAlign(Paint.Align.CENTER);
            pText.setColor(th.DIM);
            int every = Math.max(1, (int) Math.ceil(n / 6.0));
            for (int i = 0; i < n; i++) {
                if (i % every == 0 || i == n - 1) {
                    String lb = i < labels.length ? labels[i] : "";
                    c.drawText(lb, px[i], H - k.dp(6), pText);
                }
            }
        }

        private double niceMax(double v) {
            if (v <= 0) return 0;
            double exp = Math.pow(10, Math.floor(Math.log10(v)));
            double f = v / exp;
            double nf = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
            return nf * exp;
        }
    }

    // ============================================================
    //  环形占比图（应收/应付构成、库存健康度）
    // ============================================================
    public static class Donut extends View {
        private double[] vals = new double[0];
        private int[] colors = new int[0];
        private String centerTop = "", centerBottom = "";
        private final Paint pArc = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint pText = new Paint(Paint.ANTI_ALIAS_FLAG);
        private XTheme th;
        private final Kit k;
        private float reveal = 1f;

        public Donut(Context c, Kit kit, XTheme theme) {
            super(c);
            k = kit;
            th = theme;
            pArc.setStyle(Paint.Style.STROKE);
            pArc.setStrokeCap(Paint.Cap.ROUND);
            pText.setTextAlign(Paint.Align.CENTER);
            setLayerType(LAYER_TYPE_SOFTWARE, null);
        }

        public void setTheme(XTheme t) { th = t; refresh(); }

        public void setData(double[] v, int[] cs, String top, String bottom) {
            vals = v == null ? new double[0] : v;
            colors = cs == null ? new int[0] : cs;
            centerTop = top == null ? "" : top;
            centerBottom = bottom == null ? "" : bottom;
            refresh();
        }

        private void refresh() {
            pArc.setStrokeWidth(k.dp(13));
            pText.setColor(th.DIM);
            invalidate();
        }

        public void animateIn() {
            ValueAnimator a = ValueAnimator.ofFloat(0f, 1f);
            a.setDuration(720);
            a.setInterpolator(new DecelerateInterpolator());
            a.addUpdateListener(x -> { reveal = (float) x.getAnimatedValue(); invalidate(); });
            a.start();
        }

        @Override protected void onMeasure(int ws, int hs) {
            int s = resolveSize(k.dp(150), ws);
            setMeasuredDimension(s, resolveSize(k.dp(150), hs));
        }

        @Override protected void onDraw(Canvas c) {
            int W = getWidth(), H = getHeight();
            float s = Math.min(W, H);
            if (s <= 0) return;
            float inset = k.dp(11);
            RectF box = new RectF(inset, inset, s - inset, s - inset);

            pArc.setColor(XTheme.alpha(th.LINE2, th.light ? 0.5f : 0.42f));
            c.drawArc(box, 0, 360, false, pArc);

            double total = 0;
            for (double v : vals) total += v;
            if (total > 0) {
                float start = -90f;
                for (int i = 0; i < vals.length; i++) {
                    float sweep = (float) (vals[i] / total) * 360f * reveal;
                    pArc.setColor(i < colors.length ? colors[i] : th.ACC);
                    // 相邻扇区间留 2° 视觉缝隙，边界更清晰
                    float draw = Math.max(0f, sweep - 2.2f);
                    c.drawArc(box, start, draw, false, pArc);
                    start += sweep;
                }
            }

            pText.setTextAlign(Paint.Align.CENTER);
            pText.setColor(th.TXT);
            pText.setTextSize(Kit.sp(getContext(), 17f));
            pText.setFakeBoldText(true);
            c.drawText(centerTop, s / 2f, s / 2f + k.dp(2), pText);
            pText.setFakeBoldText(false);
            pText.setTextSize(Kit.sp(getContext(), 10.5f));
            pText.setColor(th.DIM);
            c.drawText(centerBottom, s / 2f, s / 2f + k.dp(18), pText);
        }
    }

    // ============================================================
    //  迷你走势线（指标卡内嵌，无坐标轴）
    // ============================================================
    public static class Spark extends View {
        private double[] vals = new double[0];
        private final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        private XTheme th;
        private final Kit k;
        private final Path path = new Path();

        public Spark(Context c, Kit kit, XTheme theme) {
            super(c);
            k = kit;
            th = theme;
            p.setStyle(Paint.Style.STROKE);
            p.setStrokeCap(Paint.Cap.ROUND);
            p.setStrokeJoin(Paint.Join.ROUND);
            setLayerType(LAYER_TYPE_SOFTWARE, null);
        }

        public void setData(double[] v) { vals = v == null ? new double[0] : v; invalidate(); }
        public void setTheme(XTheme t) { th = t; invalidate(); }

        @Override protected void onMeasure(int ws, int hs) {
            setMeasuredDimension(resolveSize(k.dp(60), ws), resolveSize(k.dp(24), hs));
        }

        @Override protected void onDraw(Canvas c) {
            int W = getWidth(), H = getHeight();
            if (W <= 0 || H <= 0 || vals.length < 2) return;
            double max = 0, min = Double.MAX_VALUE;
            for (double v : vals) { max = Math.max(max, v); min = Math.min(min, v); }
            double span = Math.max(1e-6, max - min);
            p.setStrokeWidth(k.dp(1.8f));
            p.setColor(th.ACC);
            path.reset();
            int n = vals.length;
            for (int i = 0; i < n; i++) {
                float x = W * i / (float) (n - 1);
                float y = (float) (H - (vals[i] - min) / span * H * 0.78f - H * 0.11f);
                if (i == 0) path.moveTo(x, y); else path.lineTo(x, y);
            }
            c.drawPath(path, p);
        }
    }

    /** 横向条形（Top 商品榜）：返回可直接放进容器的行 */
    public static View hBar(Kit k, XTheme th, String name, String valueText, float pct, int color) {
        android.widget.LinearLayout row = k.col();
        android.widget.LinearLayout head = k.row();
        android.widget.TextView nm = k.txt(name, Kit.T_SM, th.TXT);
        nm.setSingleLine(true);
        nm.setEllipsize(android.text.TextUtils.TruncateAt.END);
        head.addView(nm, new android.widget.LinearLayout.LayoutParams(0, -2, 1f));
        head.addView(k.num(valueText, Kit.T_SM, th.SUB, true));
        row.addView(head);
        android.widget.FrameLayout track = new android.widget.FrameLayout(k.act);
        track.setBackground(k.round(4, XTheme.alpha(th.LINE2, th.light ? 0.5f : 0.4f)));
        View fill = new View(k.act);
        fill.setBackground(k.round(4, color));
        track.addView(fill, new android.widget.FrameLayout.LayoutParams(0, -1));
        final float p = Math.max(0.02f, Math.min(1f, pct));
        android.widget.LinearLayout.LayoutParams tp =
            new android.widget.LinearLayout.LayoutParams(-1, k.dp(7));
        tp.topMargin = k.dp(6);
        row.addView(track, tp);
        track.post(() -> {
            android.view.ViewGroup.LayoutParams lp = fill.getLayoutParams();
            lp.width = Math.max(k.dp(4), Math.round(track.getWidth() * p));
            fill.setLayoutParams(lp);
        });
        return row;
    }

    /** 百分比文本 */
    public static String pct(double v) { return String.format(Locale.CHINA, "%.1f%%", v); }

    /** 安全取色板 */
    public static int pick(XTheme th, int i) {
        int[] p = {th.ACC, th.BLUE, th.GREEN, th.WARN, th.DANGER, XTheme.mix(th.ACC, th.BLUE, 0.5f)};
        return p[Math.abs(i) % p.length];
    }

    static int alpha(int c, float a) { return Color.argb(Math.round(a * 255), Color.red(c), Color.green(c), Color.blue(c)); }
}
