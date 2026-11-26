package com.mbbm.im.util;

import com.mbbm.im.model.Message;

import org.junit.Test;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

import static org.junit.Assert.*;

/** v1.46.0 发送可靠性纯逻辑：幂等键、阅后即焚单位、空响应、自身回显去重。 */
public class SendReliabilityLogicTest {

    @Test
    public void S1_tmpIdIsUuidAndUniqueEvenWithinSameMillisecond() {
        Set<String> ids = new HashSet<>();
        for (int i = 0; i < 200; i++) {
            String id = SendReliabilityLogic.newTmpId();
            assertTrue("临时 id 必须带 tmp_ 前缀以便重发识别", id.startsWith("tmp_"));
            assertTrue("临时 id 必须是 UUID（同毫秒连发不碰撞）",
                    id.substring(4).matches("[0-9a-f]{32}"));
            assertTrue("200 次连续生成不得重复", ids.add(id));
        }
    }

    @Test
    public void S2_burnAfterConvertedFromMillisToSeconds() {
        assertEquals(0L, SendReliabilityLogic.toServerBurnSeconds(0));
        assertEquals(0L, SendReliabilityLogic.toServerBurnSeconds(-1));
        assertEquals(1L, SendReliabilityLogic.toServerBurnSeconds(1));
        assertEquals(1L, SendReliabilityLogic.toServerBurnSeconds(999));
        assertEquals(1L, SendReliabilityLogic.toServerBurnSeconds(1000));
        assertEquals(10L, SendReliabilityLogic.toServerBurnSeconds(10_000));
        assertEquals(300L, SendReliabilityLogic.toServerBurnSeconds(300_000));
        assertEquals("服务端封顶 604800 秒（7 天），换算后不得超出",
                604800L, SendReliabilityLogic.toServerBurnSeconds(604_800_000L));
    }

    @Test
    public void S3_emptyServerResponseIsNotSuccess() {
        assertFalse(SendReliabilityLogic.isUsableResult(null));
        Message empty = new Message();
        empty.id = "";
        assertFalse("HTTP 200 但 message 为空时不能删本地 tmp", SendReliabilityLogic.isUsableResult(empty));
        empty.id = null;
        assertFalse(SendReliabilityLogic.isUsableResult(empty));
        empty.id = "real_1";
        assertTrue(SendReliabilityLogic.isUsableResult(empty));
    }

    @Test
    public void S4_selfEchoAlreadyInListMustNotBeAddedTwice() {
        Message tmp = new Message();
        tmp.id = "tmp_1";
        Message real = new Message();
        real.id = "R1";
        List<Message> list = new ArrayList<>();
        list.add(tmp);
        assertFalse(SendReliabilityLogic.alreadyHasReal(list, tmp.id, real));
        list.add(real); // WS 回显先到
        assertTrue("自身回显已存在时必须识别出重复 real",
                SendReliabilityLogic.alreadyHasReal(list, tmp.id, real));
        assertFalse("oldId 与 m.id 相同时不算另一条", SendReliabilityLogic.alreadyHasReal(list, real.id, real));
        assertFalse(SendReliabilityLogic.alreadyHasReal(null, tmp.id, real));
    }
}
