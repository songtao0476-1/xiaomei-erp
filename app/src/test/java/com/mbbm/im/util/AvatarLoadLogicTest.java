package com.mbbm.im.util;

import org.junit.Test;

import static org.junit.Assert.*;

/**
 * v1.45.0 头像复用判据：异步回写前必须比对 View 当前期望的 PIN。
 */
public class AvatarLoadLogicTest {

    @Test
    public void A1_tagIsDedicatedAndNeverAmbiguous() {
        assertEquals("avatar:ABCD", AvatarLoadLogic.tagFor("ABCD"));
        assertEquals("", AvatarLoadLogic.tagFor(null));
    }

    @Test
    public void A2_asyncResultMustNotOverwriteReusedView() {
        Object tagA = AvatarLoadLogic.tagFor("A");
        Object tagB = AvatarLoadLogic.tagFor("B");
        assertTrue("同 PIN 的异步结果允许回写", AvatarLoadLogic.shouldApply("A", tagA));
        assertFalse("View 已复用给 B 时，A 的旧结果必须丢弃", AvatarLoadLogic.shouldApply("A", tagB));
        assertFalse("没有 tag 的 View 不能接收异步结果", AvatarLoadLogic.shouldApply("A", null));
        assertFalse("空 PIN 不能回写", AvatarLoadLogic.shouldApply(null, tagA));
    }
}
