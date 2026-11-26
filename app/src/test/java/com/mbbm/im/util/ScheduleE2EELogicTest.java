package com.mbbm.im.util;

import org.junit.Test;

import static org.junit.Assert.*;

/** v1.47.0 定时发送密封纯逻辑：E2EE 会话绝不落明文，非 E2EE 会话行为不变。 */
public class ScheduleE2EELogicTest {

    @Test
    public void E1_plainSessionKeepsPlaintext() {
        ScheduleE2EELogic.Sealed s = ScheduleE2EELogic.seal("晚点开会", null, false);
        assertFalse("非加密会话不应标 enc", s.enc);
        assertEquals("晚点开会", s.text);
    }

    @Test
    public void E2_e2eeSessionSealsCiphertext() {
        ScheduleE2EELogic.Sealed s = ScheduleE2EELogic.seal("晚点开会", "AAAAAAAAAAAAAAAA.abcdefghijklmnopqrstu=", true);
        assertTrue("E2EE 会话必须标 enc=true", s.enc);
        assertEquals("必须发送密文而非原文", "AAAAAAAAAAAAAAAA.abcdefghijklmnopqrstu=", s.text);
        assertFalse("不得把原文送给服务端", s.text.contains("晚点开会"));
    }

    @Test(expected = IllegalStateException.class)
    public void E3_missingCipherFailsClosed() {
        ScheduleE2EELogic.seal("晚点开会", null, true);
    }

    @Test(expected = IllegalStateException.class)
    public void E4_emptyCipherFailsClosed() {
        ScheduleE2EELogic.seal("晚点开会", "", true);
    }

    @Test(expected = IllegalStateException.class)
    public void E5_cipherEqualPlainFailsClosed() {
        ScheduleE2EELogic.seal("晚点开会", "晚点开会", true);
    }

    @Test
    public void E6_looksSealedMatchesEnvelopeOnly() {
        // 12B IV → 16 字符；CT+tag 至少 24 字符且 4 的倍数
        assertTrue(ScheduleE2EELogic.looksSealed("AAAAAAAAAAAAAAAA.abcdefghijklmnopqrstuw=="));
        assertFalse("普通中文不是密文", ScheduleE2EELogic.looksSealed("晚点开会"));
        assertFalse("普通英文不是密文", ScheduleE2EELogic.looksSealed("meeting tomorrow"));
        assertFalse("多一个分隔符不是合法信封", ScheduleE2EELogic.looksSealed("AAAAAAAAAAAAAAAA.abc.def"));
        assertFalse("IV 段必须 16 字符", ScheduleE2EELogic.looksSealed("AAAAAAAAAAAAAAA.abcdefghijklmnopqrstuw=="));
        assertFalse("CT 段过短不是合法信封", ScheduleE2EELogic.looksSealed("AAAAAAAAAAAAAAAA.abcd"));
        assertFalse("含非法 base64 字符不是密文", ScheduleE2EELogic.looksSealed("AAAAAAAAAAAAAAAA.abcde!fghijklmnopqrstu"));
        assertFalse("null 安全", ScheduleE2EELogic.looksSealed(null));
    }

    @Test
    public void E7_outboxPreviewHidesCipher() {
        assertEquals("[加密消息]", ScheduleE2EELogic.displayText("AAAAAAAAAAAAAAAA.abcdefghijklmnopqrstuw=="));
        assertEquals("晚点开会", ScheduleE2EELogic.displayText("晚点开会"));
        assertEquals("", ScheduleE2EELogic.displayText(null));
    }
}
