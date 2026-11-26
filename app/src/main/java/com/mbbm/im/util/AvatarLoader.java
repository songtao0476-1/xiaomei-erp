package com.mbbm.im.util;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.BitmapShader;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Shader;
import android.widget.ImageView;

import com.mbbm.im.net.ApiClient;
import com.mbbm.im.R;

import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicLong;

/**
 * 远程头像加载器（零依赖）：优先显示本地生成的兜底色块，再异步拉取服务端头像并裁成圆形。
 * - 内存缓存 LruCache（按像素计，约 8MB）避免列表滚动重复联网；
 * - noAvatar 集合记忆「无头像」的 pin，抑制对同一用户反复发 404 请求；
 * - v1.45.0： keyed tag 记录 View 当前期望的 PIN，异步回写前比对，防 RecyclerView 复用错位；
 *   有界线程池替代每次绑定 new Thread，防快速滚动线程风暴；
 *   代际号保证 invalidate(pin) 后迟到的旧响应不会写回陈旧头像。
 */
public final class AvatarLoader {
    private static final int CACHE_BYTES = 8 * 1024 * 1024;
    private static final android.util.LruCache<String, Bitmap> cache =
            new android.util.LruCache<String, Bitmap>(CACHE_BYTES) {
                @Override
                protected int sizeOf(String key, Bitmap value) {
                    return value.getByteCount();
                }
            };
    private static final java.util.Set<String> noAvatar = ConcurrentHashMap.newKeySet();
    private static final Map<String, Long> generations = new ConcurrentHashMap<>();
    private static final AtomicLong seq = new AtomicLong();
    private static final ExecutorService LOADERS = Executors.newFixedThreadPool(2, r -> {
        Thread t = new Thread(r, "avatar-loader");
        t.setDaemon(true);
        return t;
    });

    private AvatarLoader() {
    }

    public static void load(ImageView iv, String token, String pin, String fallbackName) {
        if (pin == null || pin.isEmpty()) {
            iv.setTag(R.id.tag_avatar_pin, null);
            iv.setImageDrawable(AvatarHelper.avatar(iv.getContext(), fallbackName, pin));
            return;
        }
        // v1.45.0：先登记 View 当前期望的 PIN（与 ImageLoader 的 keyed tag 不冲突）
        iv.setTag(R.id.tag_avatar_pin, AvatarLoadLogic.tagFor(pin));
        Bitmap cached = cache.get(pin);
        if (cached != null) {
            iv.setImageBitmap(cached);
            return;
        }
        iv.setImageDrawable(AvatarHelper.avatar(iv.getContext(), fallbackName, pin));
        if (noAvatar.contains(pin)) return;
        final long gen = generation(pin);
        LOADERS.execute(() -> {
            try {
                byte[] bytes = ApiClient.getAvatar(token, pin);
                if (!current(pin, gen)) return; // invalidate 后旧响应作废
                if (bytes == null || bytes.length == 0) {
                    noAvatar.add(pin);
                    return;
                }
                Bitmap bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
                if (bmp == null) {
                    noAvatar.add(pin);
                    return;
                }
                final Bitmap round = toCircle(bmp);
                if (round != bmp) bmp.recycle();
                if (!current(pin, gen)) return;
                cache.put(pin, round);
                iv.post(() -> {
                    // v1.45.0：View 可能已被复用给另一个 PIN，必须回写前再确认一次
                    if (AvatarLoadLogic.shouldApply(pin, iv.getTag(R.id.tag_avatar_pin))) {
                        iv.setImageBitmap(round);
                    }
                });
            } catch (ApiClient.ApiException e) {
                if (e.code == 404 && current(pin, gen)) noAvatar.add(pin);
            } catch (Exception ignored) {
                // 网络抖动：保持兜底色块，下次绑定再尝试
            }
        });
    }

    /** 上传/更换头像后失效缓存，下次 load 重新拉取最新图。 */
    public static void invalidate(String pin) {
        if (pin == null) return;
        generations.remove(pin);
        noAvatar.remove(pin);
        noAvatar.remove(pin.toUpperCase());
        cache.remove(pin);
    }

    private static long generation(String pin) {
        Long g = generations.get(pin);
        if (g != null) return g;
        long next = seq.incrementAndGet();
        Long prev = generations.putIfAbsent(pin, next);
        return prev == null ? next : prev;
    }

    private static boolean current(String pin, long gen) {
        Long g = generations.get(pin);
        return g != null && g == gen;
    }

    /** centerCrop 成正方形后裁为圆形（透明背景）。 */
    private static Bitmap toCircle(Bitmap src) {
        int size = Math.min(src.getWidth(), src.getHeight());
        int x = (src.getWidth() - size) / 2;
        int y = (src.getHeight() - size) / 2;
        Bitmap square = Bitmap.createBitmap(src, x, y, size, size);
        Bitmap out = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
        Canvas c = new Canvas(out);
        Paint p = new Paint();
        p.setAntiAlias(true);
        p.setShader(new BitmapShader(square, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP));
        c.drawCircle(size / 2f, size / 2f, size / 2f, p);
        if (square != src) square.recycle();
        return out;
    }
}
