package com.mbbm.im.util;

import org.junit.Test;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

/**
 * ImageLoader 修复逻辑单测（v1.31.0，纯 JVM，无 Android 依赖）：
 * 1) ImageLoader.diskName 磁盘缓存命名（确定性 / query 剥离 / 扩展名白名单 / .jpg→.jpeg 归一）；
 * 2) ImageLoadDedup in-flight 共享去重（仅 leader 执行 / 成功+失败广播 / 广播后重置 / 多 key 隔离）。
 */
public class ImageLoaderTest {

    // ---------------- diskName 磁盘命名 ----------------

    @Test
    public void diskName_stable_and_distinct() {
        String a1 = ImageLoader.diskName("https://x.com/a.jpg");
        String a2 = ImageLoader.diskName("https://x.com/a.jpg");
        String b = ImageLoader.diskName("https://x.com/b.jpg");
        assertEquals(a1, a2);            // 同 URL 确定性
        assertFalse(a1.equals(b));       // 不同 URL 不同名
    }

    @Test
    public void diskName_strips_query_for_extension() {
        // query 参数不影响扩展名判定：按 path 末段取 .jpg
        String bare = ImageLoader.diskName("https://x.com/pic.jpg");
        String queried = ImageLoader.diskName("https://x.com/pic.jpg?token=abc&x=1");
        // 同 path 不同 query 会因 sha1(url) 不同而文件名不同，但都应是 .jpeg（.jpg→.jpeg 归一）
        assertTrue(bare.endsWith(".jpeg"));
        assertTrue(queried.endsWith(".jpeg"));
        assertFalse(bare.equals(queried));
    }

    @Test
    public void diskName_jpeg_normalized_and_unknown_and_upper() {
        assertTrue(ImageLoader.diskName("https://x.com/p.png").endsWith(".png"));
        assertTrue(ImageLoader.diskName("https://x.com/p.PNG").endsWith(".png")); // 大小写归一
        assertTrue(ImageLoader.diskName("https://x.com/p.webp").endsWith(".webp"));
        assertTrue(ImageLoader.diskName("https://x.com/p.noext").endsWith(".img")); // 未知/无扩展名兜底
        assertTrue(ImageLoader.diskName("https://x.com/a.jpg").endsWith(".jpeg"));
    }

    // ---------------- in-flight 共享去重 ----------------

    private static class Cb implements ImageLoadDedup.Callback<String> {
        final List<String> results = new ArrayList<>();
        final List<Exception> errors = new ArrayList<>();

        @Override
        public void onResult(String result) {
            results.add(result);
        }

        @Override
        public void onError(Exception e) {
            errors.add(e);
        }
    }

    @Test
    public void only_leader_executes_for_same_key() {
        ImageLoadDedup<String> dedup = new ImageLoadDedup<>();
        Cb first = new Cb();
        Cb second = new Cb();
        Cb third = new Cb();
        assertTrue(dedup.register("u1", first));   // leader
        assertFalse(dedup.register("u1", second));  // 合并到在途，不重复执行
        assertFalse(dedup.register("u1", third));
        assertEquals(3, dedup.waitingCount("u1"));
        assertTrue(dedup.hasInflight("u1"));
    }

    @Test
    public void broadcast_delivers_to_all_waiters_and_resets() {
        ImageLoadDedup<String> dedup = new ImageLoadDedup<>();
        Cb a = new Cb();
        Cb b = new Cb();
        dedup.register("u1", a);
        dedup.register("u1", b);
        dedup.broadcast("u1", "BMP");
        assertEquals(1, a.results.size());
        assertEquals("BMP", a.results.get(0));
        assertEquals("BMP", b.results.get(0));
        assertTrue(a.errors.isEmpty());
        assertFalse(dedup.hasInflight("u1"));      // 广播后清空在途
        assertEquals(0, dedup.waitingCount("u1"));

        // 广播后同 key 可开始新一轮请求（重新成为 leader）
        Cb c = new Cb();
        assertTrue(dedup.register("u1", c));
    }

    @Test
    public void broadcast_error_notifies_all_waiters() {
        ImageLoadDedup<String> dedup = new ImageLoadDedup<>();
        Cb a = new Cb();
        Cb b = new Cb();
        dedup.register("u1", a);
        dedup.register("u1", b);
        dedup.broadcastError("u1", new java.io.IOException("http 404"));
        assertTrue(a.results.isEmpty());
        assertTrue(b.results.isEmpty());
        assertEquals(1, a.errors.size());
        assertEquals(1, b.errors.size());
        assertFalse(dedup.hasInflight("u1")); // 失败也清空，避免悬挂
    }

    @Test
    public void different_keys_do_not_interfere() {
        ImageLoadDedup<String> dedup = new ImageLoadDedup<>();
        Cb a = new Cb();
        Cb b = new Cb();
        assertTrue(dedup.register("u1", a)); // u1 leader
        assertTrue(dedup.register("u2", b)); // u2 独立 leader（互不干扰）
        dedup.broadcast("u1", "A");
        assertTrue(a.results.contains("A"));
        assertTrue(b.results.isEmpty());     // u2 未受影响
        assertFalse(dedup.hasInflight("u1"));
        assertTrue(dedup.hasInflight("u2"));
    }

    @Test
    public void leader_actually_runs_once_when_shared() {
        final ImageLoadDedup<String> dedup = new ImageLoadDedup<>();
        final AtomicInteger runCount = new AtomicInteger(0);
        Runnable leaderTask = () -> {
            runCount.incrementAndGet();
            dedup.broadcast("u1", "OK");
        };
        Cb c1 = new Cb();
        Cb c2 = new Cb();
        boolean first = dedup.register("u1", c1);
        boolean second = dedup.register("u1", c2);
        // 模拟 leader 语义：仅当 register 返回 true 时才执行下载任务
        if (first) leaderTask.run();
        if (second) leaderTask.run();
        assertEquals(1, runCount.get());     // 同一 key 只执行一次下载
        assertEquals(1, c1.results.size());
        assertEquals(1, c2.results.size());
    }

    // ---------------- inSampleSizeFor 降采样目标尺寸计算（v1.32.0 保存防 OOM 口径） ----------------

    @Test
    public void sample_small_image_is_one() {
        assertEquals(1, ImageLoader.inSampleSizeFor(800, 600, ImageLoader.MAX_DIM));
        assertEquals(1, ImageLoader.inSampleSizeFor(2560, 1440, ImageLoader.MAX_DIM));
    }

    @Test
    public void sample_just_over_limit_steps_power_of_two() {
        assertEquals(2, ImageLoader.inSampleSizeFor(4096, 2160, ImageLoader.MAX_DIM));
        assertEquals(4, ImageLoader.inSampleSizeFor(8000, 4000, ImageLoader.MAX_DIM));
        // 单边 3000 略超 2560：2500 落入界内 → 2 的幂 2 即可
        assertEquals(2, ImageLoader.inSampleSizeFor(3000, 2000, ImageLoader.MAX_DIM));
    }

    @Test
    public void sample_huge_image_caps_at_32() {
        assertEquals(32, ImageLoader.inSampleSizeFor(100000, 50000, ImageLoader.MAX_DIM));
        assertEquals(32, ImageLoader.inSampleSizeFor(90000, 90000, ImageLoader.MAX_DIM));
    }

    @Test
    public void sample_uses_max_side_of_wh() {
        // 长边 5120 而非短边 100：按长边 5120 需 4，按短边会误算为 1
        int s = ImageLoader.inSampleSizeFor(5120, 100, ImageLoader.MAX_DIM);
        assertTrue(5120 / s <= ImageLoader.MAX_DIM);
    }

    @Test
    public void sample_custom_max_dim_honored() {
        assertEquals(1, ImageLoader.inSampleSizeFor(800, 600, 1024));
        assertEquals(2, ImageLoader.inSampleSizeFor(2048, 1536, 1024));
    }

    @Test
    public void sample_invalid_inputs_return_one() {
        assertEquals(1, ImageLoader.inSampleSizeFor(0, 100, ImageLoader.MAX_DIM));
        assertEquals(1, ImageLoader.inSampleSizeFor(100, -1, ImageLoader.MAX_DIM));
        assertEquals(1, ImageLoader.inSampleSizeFor(1000, 1000, 0));
    }
}
