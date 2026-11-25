package com.mbbm.im.util;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.drawable.ColorDrawable;
import android.os.Handler;
import android.os.Looper;
import android.widget.ImageView;

import com.mbbm.im.R;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * 统一图片加载引擎（零第三方依赖，v1.30.0 起；v1.31.0 修复）：
 * - 三级缓存：内存 LruCache(按字节) + 磁盘缓存 + 网络。
 * - 省内存：先整块落磁盘一次，再用 inSampleSize 按目标尺寸采样解码，避免 decodeStream 全尺寸 OOM。
 * - 并发控制：单例有界线程池 + 同 URL in-flight 共享去重（ImageLoadDedup，仅首请求下载并广播
 *   给全部等待者）+ ImageView 回收/复用安全回设（tag 与展示图 URL 强一致）。
 * - 语义透明：原样请求给定 URL（不增删鉴权头），与旧裸加载一致，仅补缓存与降采样。
 *
 * 用法：ImageLoader.get().load(context, url, imageView, maxW, maxH);
 */
public final class ImageLoader {
    private static ImageLoader inst;

    private final Handler ui = new Handler(Looper.getMainLooper());
    private final android.util.LruCache<String, Bitmap> mem;
    private final ExecutorService pool = Executors.newFixedThreadPool(3);
    private final ImageLoadDedup<Bitmap> dedup = new ImageLoadDedup<>(); // v1.31.0 in-flight 共享去重
    private File diskDir;
    private final AtomicInteger seq = new AtomicInteger(0);

    private static final int MEM_BYTES = 32 * 1024 * 1024; // 32MB 内存图池
    /** 单边解码上限，防超大图（v1.32.0 起 public，供看图器保存降采样对齐同一口径）。 */
    public static final int MAX_DIM = 2560;
    private static final String UA =
            "Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 (KHTML, like Gecko) MBBM-Im/1.32 Mobile";

    public interface BitmapCallback {
        void onResult(Bitmap bmp);
        void onError(Exception e);
    }

    private ImageLoader() {
        mem = new android.util.LruCache<String, Bitmap>(MEM_BYTES) {
            @Override
            protected int sizeOf(String key, Bitmap value) {
                return value == null ? 0 : value.getByteCount();
            }
        };
    }

    public static synchronized ImageLoader get() {
        if (inst == null) inst = new ImageLoader();
        return inst;
    }

    private void ensureDisk(Context ctx) {
        if (diskDir != null) return;
        try {
            File base = ctx.getExternalCacheDir();
            if (base == null) base = ctx.getCacheDir();
            diskDir = new File(base, "mbbm_img");
            if (!diskDir.exists()) diskDir.mkdirs();
        } catch (Throwable t) {
            diskDir = new File(ctx.getCacheDir(), "mbbm_img");
        }
    }

    /** URL -> 磁盘缓存文件名（sha1 摘要 + 扩展名白名单，控制脏字符与总量）。同包单测直接引用。 */
    static String diskName(String url) {
        String ext = ".img";
        int q = url.indexOf('?');
        String p = q >= 0 ? url.substring(0, q) : url;
        int dot = p.lastIndexOf('.');
        if (dot >= 0) {
            String e = p.substring(dot).toLowerCase();
            if (e.matches("\\.(jpg|jpeg|png|gif|webp|bmp|avif)")) ext = ".jpg".equals(e) ? ".jpeg" : e;
        }
        return sha1(url) + ext;
    }

    private static String sha1(String s) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-1");
            byte[] d = md.digest(s.getBytes("UTF-8"));
            StringBuilder sb = new StringBuilder();
            for (byte b : d) sb.append(String.format("%02x", b));
            return sb.toString();
        } catch (Exception e) {
            return String.valueOf(s.hashCode());
        }
    }

    /** 带浏览器 UA 的原始下载，落盘并返回文件。 */
    private File download(String url) throws Exception {
        File f = new File(diskDir, diskName(url));
        if (f.exists() && f.length() > 0) return f;
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setRequestMethod("GET");
        c.setConnectTimeout(15000);
        c.setReadTimeout(20000);
        c.setRequestProperty("User-Agent", UA);
        c.setRequestProperty("Accept", "image/*,*/*;q=0.8");
        int code = c.getResponseCode();
        if (code < 200 || code >= 300) {
            c.disconnect();
            throw new java.io.IOException("http " + code);
        }
        File tmp = new File(diskDir, diskName(url) + "." + seq.incrementAndGet() + ".tmp");
        try (InputStream is = c.getInputStream(); FileOutputStream os = new FileOutputStream(tmp)) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = is.read(buf)) != -1) os.write(buf, 0, n);
        } finally {
            c.disconnect();
        }
        if (!tmp.renameTo(f)) {
            if (f.exists() && f.length() > 0) { tmp.delete(); }
            else { f = tmp; }
        }
        return f;
    }

    /** 按目标尺寸用 inSampleSize 解码文件，避免全尺寸进内存。 */
    private Bitmap decodeSampled(File f, int reqW, int reqH) {
        if (reqW <= 0) reqW = MAX_DIM;
        if (reqH <= 0) reqH = MAX_DIM;
        BitmapFactory.Options o = new BitmapFactory.Options();
        o.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(f.getAbsolutePath(), o);
        int w = o.outWidth, h = o.outHeight;
        if (w <= 0 || h <= 0) return BitmapFactory.decodeFile(f.getAbsolutePath());
        // v1.32.0：收敛到共享纯逻辑 inSampleSizeFor（请求侧 + MAX_DIM 兜底两个阶段），
        // 与看图器「保存防 OOM」共用同一采样口径，保证行为一致且可单测。
        int maxSide = Math.max(reqW, reqH);
        int sample = inSampleSizeFor(w, h, maxSide);
        if (Math.max(w, h) / sample > MAX_DIM) sample = inSampleSizeFor(w, h, MAX_DIM);
        BitmapFactory.Options d = new BitmapFactory.Options();
        d.inSampleSize = sample;
        return BitmapFactory.decodeFile(f.getAbsolutePath(), d);
    }

    /**
     * v1.39.0 接收端 E2EE 文件：字节来源回调（后台线程调用，返回内存明文字节）。
     * 由 Adapter 注入，内部从 ChatRepository.openFileBytes 取解密结果——零明文落盘。
     */
    public interface BytesSupplier {
        byte[] get() throws Exception;
    }

    /** v1.39.0：从内存字节降采样解码（零落盘），与 decodeSampled(File) 共用采样口径。 */
    private Bitmap decodeBytes(byte[] data, int reqW, int reqH) {
        if (data == null || data.length == 0) return null;
        if (reqW <= 0) reqW = MAX_DIM;
        if (reqH <= 0) reqH = MAX_DIM;
        BitmapFactory.Options o = new BitmapFactory.Options();
        o.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(data, 0, data.length, o);
        int w = o.outWidth, h = o.outHeight;
        if (w <= 0 || h <= 0) return BitmapFactory.decodeByteArray(data, 0, data.length);
        int maxSide = Math.max(reqW, reqH);
        int sample = inSampleSizeFor(w, h, maxSide);
        if (Math.max(w, h) / sample > MAX_DIM) sample = inSampleSizeFor(w, h, MAX_DIM);
        BitmapFactory.Options d = new BitmapFactory.Options();
        d.inSampleSize = sample;
        return BitmapFactory.decodeByteArray(data, 0, data.length, d);
    }

    /**
     * v1.39.0：E2EE 图片专用加载——数据源是调用方提供的解密字节，不落磁盘缓存（零明文落盘）。
     * cacheKey 用 message id（同一条消息只解码一次入内存池）；其余线程/去重/tag 防错位与 load() 一致。
     */
    public void loadBytes(Context ctx, final ImageView iv, final String cacheKey,
                          final BytesSupplier supplier, final int maxW, final int maxH) {
        if (iv == null || supplier == null) return;
        final String key = "enc:" + cacheKey;
        Bitmap memBmp = mem.get(key);
        if (memBmp != null && !memBmp.isRecycled()) {
            iv.setTag(R.id.tag_image_url, key);
            iv.setImageBitmap(memBmp);
            return;
        }
        iv.setTag(R.id.tag_image_url, key);
        iv.setImageDrawable(new ColorDrawable(0xFF23262D));
        pool.execute(() -> {
            try {
                byte[] plain = supplier.get();
                Bitmap bmp = decodeBytes(plain, maxW, maxH);
                if (bmp == null) throw new java.io.IOException("decode fail");
                mem.put(key, bmp);
                final Bitmap fb = bmp;
                ui.post(() -> {
                    Object cur = iv.getTag(R.id.tag_image_url);
                    if (key.equals(cur)) iv.setImageBitmap(fb);
                });
            } catch (final Exception e) {
                ui.post(() -> {
                    Object cur = iv.getTag(R.id.tag_image_url);
                    if (key.equals(cur)) iv.setImageDrawable(new ColorDrawable(0xFF23262D));
                });
            }
        });
    }

    /**
     * 计算将 (w, h) 降采样解码到单边不超过 maxDim 所需的 inSampleSize（2 的幂，上限 32），
     * 与 decodeSampled/看图器保存共用，保证 UI 展示与落盘存档的采样口径一致。纯逻辑、可单测。
     */
    public static int inSampleSizeFor(int w, int h, int maxDim) {
        if (w <= 0 || h <= 0 || maxDim <= 0) return 1;
        int sample = 1;
        while (Math.max(w, h) / sample > maxDim && sample < 32) sample *= 2;
        return sample;
    }

    /**
     * 加载图片到 ImageView（主线程调用）。
     * @param ctx  任意 context（内部取 applicationContext 建缓存目录）
     * @param iv   目标 ImageView；后台完成时会校验它没有被复用来承载别的 url
     */
    public void load(Context ctx, final ImageView iv, final String url, final int maxW, final int maxH) {
        if (iv == null) return;
        if (url == null || url.isEmpty()) {
            iv.setImageDrawable(new ColorDrawable(0xFF23262D));
            return;
        }
        ensureDisk(ctx.getApplicationContext());
        // 1) 内存命中
        Bitmap memBmp = mem.get(url);
        if (memBmp != null && !memBmp.isRecycled()) {
            // v1.31.0 修复：必须先 setTag(R.id.tag_image_url, url) 再 setImageBitmap。
            // 旧实现内存命中直接 setImageBitmap 未更新 tag；当该 ImageView 被 RecyclerView
            // 回收复用于新 url 时，在途旧 url 的后台回调因 tag 仍等于旧 url 而误判命中，
            // 把旧图覆盖到新位置（复用错位回设）。先写 tag 使 tag 与展示图 URL 强一致。
            iv.setTag(R.id.tag_image_url, url);
            iv.setImageBitmap(memBmp);
            return;
        }
        // 占位（不闪黑） + 带 token 防复用错位
        iv.setTag(R.id.tag_image_url, url);
        iv.setImageDrawable(new ColorDrawable(0xFF23262D));
        enqueue(ctx.getApplicationContext(), url, maxW, maxH, new BitmapCallback() {
            @Override
            public void onResult(Bitmap bmp) {
                Object cur = iv.getTag(R.id.tag_image_url);
                if (url.equals(cur)) iv.setImageBitmap(bmp);
            }

            @Override
            public void onError(Exception e) {
                Object cur = iv.getTag(R.id.tag_image_url);
                if (url.equals(cur)) iv.setImageDrawable(new ColorDrawable(0xFF23262D));
            }
        });
    }

    private void enqueue(final Context ctx, final String url, final int maxW, final int maxH,
                         final BitmapCallback cb) {
        // v1.31.0 修复：真正的 in-flight 去重。
        // 旧实现只是往 inflight 写布尔标志，后续同 url 请求仍重复入池、重复提交下载，
        // 并发窗口存在竞态与多余网络请求。现改为 ImageLoadDedup 合并回调：
        // 仅 leader（首个请求）真正执行下载，其余等待者挂队列，leader 完成后统一广播，
        // 叠加磁盘/内存缓存复用，彻底消除同 URL 并发重复下载。
        ImageLoadDedup.Callback<Bitmap> wrapped = new ImageLoadDedup.Callback<Bitmap>() {
            @Override
            public void onResult(Bitmap bmp) {
                cb.onResult(bmp);
            }

            @Override
            public void onError(Exception e) {
                cb.onError(e);
            }
        };
        boolean leader = dedup.register(url, wrapped);
        if (!leader) return; // 已有同 url 在途，等它完成后由广播回拨本回调
        pool.execute(() -> {
            try {
                File f = download(url);
                Bitmap bmp = decodeSampled(f, maxW, maxH);
                if (bmp != null) mem.put(url, bmp);
                if (bmp == null) throw new java.io.IOException("decode fail");
                final Bitmap fb = bmp;
                ui.post(() -> dedup.broadcast(url, fb));
            } catch (final Exception e) {
                ui.post(() -> dedup.broadcastError(url, e));
            }
        });
    }

    /** 同步取出磁盘原文件（看图器保存用；未下载则触发一次下载）。调用方应放在后台线程。 */
    public File getDiskFile(Context ctx, String url) throws Exception {
        ensureDisk(ctx.getApplicationContext());
        File f = new File(diskDir, diskName(url));
        if (f.exists() && f.length() > 0) return f;
        return download(url);
    }

    /** 后台异步取原图 Bitmap（看图器全屏用；仍做单边 MAX_DIM 保护）。 */
    public void fetch(Context ctx, String url, BitmapCallback cb) {
        if (url == null || url.isEmpty()) { cb.onError(new Exception("empty")); return; }
        ensureDisk(ctx.getApplicationContext());
        Bitmap memBmp = mem.get(url);
        if (memBmp != null && !memBmp.isRecycled()) { cb.onResult(memBmp); return; }
        enqueue(ctx.getApplicationContext(), url, 0, 0, cb);
    }

    /**
     * 静默后台预加载（v1.32.0）：下载→解码→入磁盘/内存缓存，不绑定任何 ImageView、无 UI 副作用。
     * 与 load/fetch 共用 ImageLoadDedup 在途去重：目标已在途时 register 返回 false 自然共享
     * 结果、不重复下载；已在内存/磁盘则直接复用，故天然幂等（重复调用零副作用）。
     * 典型场景：看图器翻页预加载 index±1，step 切换时优先命中缓存即时回显。
     */
    public void prefetch(Context ctx, final String url, final int maxW, final int maxH) {
        if (url == null || url.isEmpty()) return;
        ensureDisk(ctx.getApplicationContext());
        Bitmap memBmp = mem.get(url);
        if (memBmp != null && !memBmp.isRecycled()) return; // 已在内存，幂等早退
        enqueue(ctx.getApplicationContext(), url, maxW, maxH, new BitmapCallback() {
            @Override
            public void onResult(Bitmap bmp) { /* 静默：仅入缓存，不触碰 UI */ }

            @Override
            public void onError(Exception e) { /* 静默：预加载失败不打扰用户 */ }
        });
    }

    /** 按字节估算并可清空全部缓存（设置页用）。 */
    public void clearCache() {
        mem.evictAll();
        if (diskDir != null) {
            File[] fs = diskDir.listFiles();
            if (fs != null) for (File f : fs) f.delete();
        }
    }
}
