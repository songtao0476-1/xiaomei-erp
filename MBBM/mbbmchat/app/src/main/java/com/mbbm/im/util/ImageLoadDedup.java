package com.mbbm.im.util;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * 图片加载 in-flight 共享去重组（v1.31.0）：
 * 同 key（URL）并发请求合并——仅首个请求真正执行下载，其余等待者挂到回调队列，
 * 首请求完成后统一广播结果，消除并发窗口的重复网络请求与竞态。
 * 纯 Java 实现，无 Android 依赖，便于 JVM 单测。
 *
 * 用法：
 *   boolean leader = dedup.register(url, cb);
 *   if (!leader) return; // 已在途，等广播即可
 *   pool.execute(() -> { ...下载/解码...; dedup.broadcast(url, bmp); });
 */
public final class ImageLoadDedup<T> {

    /** 结果回调（与 ImageLoader.BitmapCallback 同构，泛化后独立于 Android）。 */
    public interface Callback<T> {
        void onResult(T result);

        void onError(Exception e);
    }

    private final Map<String, List<Callback<T>>> inflight = new HashMap<>();

    /**
     * 注册一个等待回调。
     *
     * @return true 表示该 key 当前无在途请求，调用方应作为 leader 真正执行并在完成后广播；
     *         false 表示已合并到在途请求，等待其广播即可，不应重复执行下载。
     */
    public synchronized boolean register(String key, Callback<T> cb) {
        List<Callback<T>> list = inflight.get(key);
        if (list == null) {
            list = new ArrayList<>();
            inflight.put(key, list);
        }
        list.add(cb);
        return list.size() == 1;
    }

    /** 成功广播：分发结果给全部等待回调并清除在途标记。 */
    public synchronized void broadcast(String key, T result) {
        List<Callback<T>> list = inflight.remove(key);
        if (list == null) return;
        for (Callback<T> cb : list) cb.onResult(result);
    }

    /** 失败广播：分发错误给全部等待回调并清除在途标记（任一等待者都不得悬挂）。 */
    public synchronized void broadcastError(String key, Exception e) {
        List<Callback<T>> list = inflight.remove(key);
        if (list == null) return;
        for (Callback<T> cb : list) cb.onError(e);
    }

    /** 该 key 是否仍有在途请求（测试/诊断用）。 */
    public synchronized boolean hasInflight(String key) {
        return inflight.containsKey(key);
    }

    /** 该 key 当前挂起的等待回调数（测试用）。 */
    public synchronized int waitingCount(String key) {
        List<Callback<T>> list = inflight.get(key);
        return list == null ? 0 : list.size();
    }
}
