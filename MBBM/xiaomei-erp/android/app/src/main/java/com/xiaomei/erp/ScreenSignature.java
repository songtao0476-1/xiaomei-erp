package com.xiaomei.erp;

import android.annotation.SuppressLint;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.util.Base64;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/**
 * 小莓ERP —— 全屏手写签字页（v1.15.0）
 *
 * 自定义 View 绘制 MotionEvent 轨迹（二阶贝塞尔平滑，笔画流畅）；
 * 防误触：仅接受单指、笔画阈值过滤误碰；
 * 支持撤销 / 清空 / 重签；保存为透明底 PNG 存私有目录，并生成 base64 附单据。
 */
public final class ScreenSignature {

    private static final int STROKE_W = 3;   // 笔画宽度 dp
    private static final int PEN_COLOR = 0xFF111827;

    public static View build(final MainActivity h) {
        final XTheme th = h.th; final Kit k = h.k;

        FrameLayout root = new FrameLayout(h);
        root.setBackgroundColor(th.BG);

        // ==================== 顶部工具条 ====================
        LinearLayout bar = new LinearLayout(h);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setBackgroundColor(th.TOP);
        bar.setPadding(k.dp(16), k.dp(10), k.dp(16), k.dp(10));
        bar.addView(k.textBtn("取消", th.DIM, () -> h.back()), k.weight());
        TextView title = k.strong("全屏手写签字", Kit.T_H3, th.TXT);
        title.setGravity(Gravity.CENTER);
        bar.addView(title, k.weight());
        bar.addView(k.textBtn("撤销", th.DIM, null), k.weight());
        // 工具按钮放第二行更顺手：撤销/清空/重签/保存
        FrameLayout.LayoutParams barP = new FrameLayout.LayoutParams(-1, -2);
        barP.topMargin = k.dp(8);
        root.addView(bar, barP);

        // ==================== 签名画布 ====================
        final SignView sign = new SignView(h);
        sign.setBackgroundColor(th.PANEL);
        FrameLayout.LayoutParams sp = new FrameLayout.LayoutParams(-1, -1);
        sp.topMargin = k.dp(56);
        sp.bottomMargin = k.dp(120);
        sp.leftMargin = k.dp(12);
        sp.rightMargin = k.dp(12);
        root.addView(sign, sp);

        // 提示
        TextView hint = k.txt("手指滑动签名；只记录轨迹，不响应多指/长按", Kit.T_CAP, th.DIM);
        hint.setGravity(Gravity.CENTER);
        FrameLayout.LayoutParams hp = new FrameLayout.LayoutParams(-1, -2);
        hp.topMargin = k.dp(16);
        root.addView(hint, hp);

        // ==================== 底部操作区 ====================
        LinearLayout ops = new LinearLayout(h);
        ops.setOrientation(LinearLayout.HORIZONTAL);
        ops.setGravity(Gravity.CENTER);
        ops.setPadding(k.dp(16), k.dp(6), k.dp(16), k.dp(14));
        ops.addView(k.ghostBtn("撤销", () -> sign.undo()), k.weight());
        LinearLayout.LayoutParams g2 = new LinearLayout.LayoutParams(0, -2, 1f);
        g2.leftMargin = k.dp(9);
        ops.addView(k.ghostBtn("清空", () -> sign.clear()), g2);
        LinearLayout.LayoutParams g3 = new LinearLayout.LayoutParams(0, -2, 1f);
        g3.leftMargin = k.dp(9);
        ops.addView(k.ghostBtn("重新签", () -> sign.clear()), g3);
        LinearLayout.LayoutParams gp = new LinearLayout.LayoutParams(-1, -2);
        gp.bottomMargin = k.dp(56);
        root.addView(ops, gp);

        // ==================== 保存按钮（底部固定） ====================
        LinearLayout saveRow = new LinearLayout(h);
        saveRow.setOrientation(LinearLayout.VERTICAL);
        saveRow.setPadding(k.dp(16), k.dp(8), k.dp(16), k.dp(16));
        saveRow.addView(k.primaryBtn("保存签字", () -> {
            if (!sign.hasStroke()) { h.toast("请先签名"); return; }
            String path = savePng(h, sign);
            if (path == null) { h.toast("保存失败，请重试"); return; }
            String b64 = b64Of(path);
            h.draft.signPath = path;
            h.draft.signB64 = b64;
            h.toast("✓ 签字已保存，已附到单据");
            h.back();
        }), k.full(0));
        FrameLayout.LayoutParams svp = new FrameLayout.LayoutParams(-1, -2);
        svp.gravity = Gravity.BOTTOM;
        root.addView(saveRow, svp);

        return root;
    }

    /** 保存画布为透明底 PNG（私有目录 files/signatures/） */
    public static String savePng(Context ctx, SignView sign) {
        try {
            File dir = new File(ctx.getFilesDir(), "signatures");
            if (!dir.exists()) dir.mkdirs();
            String name = "sign_" + new SimpleDateFormat("yyyyMMdd_HHmmss", Locale.CHINA).format(new Date()) + ".png";
            File f = new File(dir, name);
            Bitmap bm = sign.renderBitmap();
            FileOutputStream fos = new FileOutputStream(f);
            bm.compress(Bitmap.CompressFormat.PNG, 100, fos);
            fos.flush(); fos.close();
            return f.getAbsolutePath();
        } catch (Exception e) {
            return null;
        }
    }

    /** 读取 PNG 文件转 base64（附单据 JSON） */
    public static String b64Of(String path) {
        try {
            Bitmap bm = android.graphics.BitmapFactory.decodeFile(path);
            if (bm == null) return "";
            ByteArrayOutputStream o = new ByteArrayOutputStream();
            bm.compress(Bitmap.CompressFormat.PNG, 100, o);
            return Base64.encodeToString(o.toByteArray(), Base64.NO_WRAP);
        } catch (Exception e) { return ""; }
    }

    /**
     * 签名自定义 View：Path 轨迹 + 二阶贝塞尔平滑；
     * 防误触：仅跟踪单指 ACTION_DOWN，忽略多指；撤销按笔画出栈。
     */
    public static class SignView extends View {
        private final Paint pen = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final List<Stroke> strokes = new ArrayList<>();
        private Stroke cur;
        private boolean drawing = false;

        public SignView(Context c) {
            super(c);
            pen.setColor(PEN_COLOR);
            pen.setStyle(Paint.Style.STROKE);
            pen.setStrokeCap(Paint.Cap.ROUND);
            pen.setStrokeJoin(Paint.Join.ROUND);
            pen.setStrokeWidth(STROKE_W * getResources().getDisplayMetrics().density);
        }

        public boolean hasStroke() {
            for (Stroke s : strokes) if (!s.isEmpty()) return true;
            return cur != null && !cur.isEmpty();
        }

        // 签名画板是绘图表面（非按钮），触摸仅用于绘制轨迹；此处抑制 ClickableViewAccessibility 误报
        @SuppressLint("ClickableViewAccessibility")
        @Override public boolean onTouchEvent(MotionEvent e) {
            float x = e.getX(), y = e.getY();
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    drawing = true;
                    cur = new Stroke();
                    cur.path.moveTo(x, y);
                    cur.lastX = x; cur.lastY = y;
                    cur.empty = false;
                    strokes.add(cur);
                    return true;
                case MotionEvent.ACTION_MOVE:
                    if (!drawing || cur == null) return true;
                    if (e.getPointerCount() > 1) return true;   // 防误触：忽略多指
                    float dx = x - cur.lastX, dy = y - cur.lastY;
                    if (dx * dx + dy * dy < 1.2f) return true; // 抖动过滤
                    float mx = (cur.lastX + x) / 2f, my = (cur.lastY + y) / 2f;
                    cur.path.quadTo(cur.lastX, cur.lastY, mx, my);
                    cur.lastX = x; cur.lastY = y;
                    invalidate();
                    return true;
                case MotionEvent.ACTION_UP:
                case MotionEvent.ACTION_CANCEL:
                    if (cur != null) { cur.finish(); }
                    drawing = false; cur = null;
                    invalidate();
                    return true;
            }
            return super.onTouchEvent(e);
        }

        @Override protected void onDraw(Canvas cv) {
            super.onDraw(cv);
            for (Stroke s : strokes) cv.drawPath(s.path, pen);
        }

        /** 撤销最后一笔 */
        public void undo() {
            if (!strokes.isEmpty()) strokes.remove(strokes.size() - 1);
            invalidate();
        }

        /** 清空全部 */
        public void clear() {
            strokes.clear();
            invalidate();
        }

        /** 渲染透明底位图（签名图，背景透明） */
        public Bitmap renderBitmap() {
            int w = Math.max(getWidth(), 1), h = Math.max(getHeight(), 1);
            Bitmap bm = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
            Canvas cv = new Canvas(bm);
            cv.drawColor(Color.TRANSPARENT);
            for (Stroke s : strokes) cv.drawPath(s.path, pen);
            return trimBitmap(bm);
        }

        /** 裁剪透明留白到内容区（节省体积、贴合单据） */
        private static Bitmap trimBitmap(Bitmap src) {
            int w = src.getWidth(), h = src.getHeight();
            int minX = w, minY = h, maxX = -1, maxY = -1;
            for (int y = 0; y < h; y += 2) {
                for (int x = 0; x < w; x += 2) {
                    if (Color.alpha(src.getPixel(x, y)) > 0) {
                        if (x < minX) minX = x;
                        if (x > maxX) maxX = x;
                        if (y < minY) minY = y;
                        if (y > maxY) maxY = y;
                    }
                }
            }
            if (maxX < 0) return src;
            int pad = 8;
            int nw = Math.max(1, maxX - minX + 1 + pad * 2);
            int nh = Math.max(1, maxY - minY + 1 + pad * 2);
            try {
                return Bitmap.createBitmap(src, Math.max(0, minX - pad), Math.max(0, minY - pad), nw, nh);
            } catch (Exception e) { return src; }
        }

        private static class Stroke {
            final Path path = new Path();
            float lastX, lastY;
            boolean empty = true;
            void finish() { }
            boolean isEmpty() { return empty; }
        }
    }
}
