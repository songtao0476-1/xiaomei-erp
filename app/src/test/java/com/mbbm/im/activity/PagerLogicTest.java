package com.mbbm.im.activity;

import org.junit.Test;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;

/**
 * PagerLogic 看图器预加载边界单测（v1.32.0，纯 JVM）：
 * 相邻索引 index±1 的越界裁剪、单图/非法输入兜底。
 */
public class PagerLogicTest {

    @Test
    public void single_image_no_prefetch() {
        assertArrayEquals(new int[0], PagerLogic.prefetchIndexes(0, 1));
    }

    @Test
    public void first_index_prefetches_next_only() {
        assertArrayEquals(new int[]{1}, PagerLogic.prefetchIndexes(0, 5));
    }

    @Test
    public void last_index_prefetches_prev_only() {
        assertArrayEquals(new int[]{3}, PagerLogic.prefetchIndexes(4, 5));
    }

    @Test
    public void middle_index_prefetches_both_ascending() {
        assertArrayEquals(new int[]{1, 3}, PagerLogic.prefetchIndexes(2, 5));
    }

    @Test
    public void two_images_prefetch_only_other() {
        assertArrayEquals(new int[]{0}, PagerLogic.prefetchIndexes(1, 2));
        assertArrayEquals(new int[]{1}, PagerLogic.prefetchIndexes(0, 2));
    }

    @Test
    public void invalid_index_returns_empty() {
        assertEquals(0, PagerLogic.prefetchIndexes(-1, 3).length);
        assertEquals(0, PagerLogic.prefetchIndexes(3, 3).length);
        assertEquals(0, PagerLogic.prefetchIndexes(0, 0).length);
    }
}
