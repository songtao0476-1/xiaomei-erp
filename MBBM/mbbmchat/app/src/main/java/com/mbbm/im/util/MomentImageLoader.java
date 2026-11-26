package com.mbbm.im.util;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.widget.ImageView;

import com.mbbm.im.net.ApiClient;

import java.util.HashSet;
import java.util.Set;

/**
 * 朋友圈图片加载器（零依赖）：异步拉取 /api/files/<id> 并做内存缓存。
 * 该路由为公开展示路由，但带 Bearer 亦无害，故与头像一致注入 token。
 */
public final class MomentImageLoader {
    private static final int CACHE_BYTES = 32 * 1024 * 1024;
    private static final android.util.LruCache<String, Bitmap> cache =
            new android.util.LruCache<String, Bitmap>(CACHE_BYTES) {
                @Override
                protected int sizeOf(String key, Bitmap value) {
                    return value.getByteCount();
                }
            };
    private static final Set<String> failed = new HashSet<>();

    private MomentImageLoader() {
    }

    public static void load(ImageView iv, String token, String id) {
        if (id == null || id.isEmpty()) return;
        iv.setImageResource(android.R.color.transparent);
        Bitmap cached = cache.get(id);
        if (cached != null) {
            iv.setImageBitmap(cached);
            return;
        }
        if (failed.contains(id)) return; // 已知加载失败，保持占位，避免重复请求
        new Thread(() -> {
            try {
                byte[] bytes = ApiClient.getFile(token, id);
                if (bytes == null || bytes.length == 0) {
                    failed.add(id);
                    return;
                }
                Bitmap bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
                if (bmp == null) {
                    failed.add(id);
                    return;
                }
                cache.put(id, bmp);
                iv.post(() -> iv.setImageBitmap(bmp));
            } catch (Exception ignored) {
                failed.add(id); // 网络抖动/404：保持占位，下次绑定再尝试
            }
        }).start();
    }

    /** 删除动态后失效其图片缓存。 */
    public static void invalidate(String id) {
        if (id == null) return;
        failed.remove(id);
        cache.remove(id);
    }
}
