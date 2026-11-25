package com.mbbm.im.util;

import org.junit.Test;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

/**
 * v1.38.0 消息编辑入口策略：仅本人可编辑非文件/语音消息（与后端 /api/message/edit
 * 「仅发送者可编辑」修复对齐，防止接收方 / 群成员篡改他人消息）。
 */
public class MessageEditPolicyTest {

    @Test
    public void ownTextEditable() {
        assertTrue(MessageEditPolicy.canShowEdit(true, "text"));
        assertTrue(MessageEditPolicy.canShowEdit(true, "image"));
    }

    @Test
    public void othersNeverEditable() {
        assertFalse(MessageEditPolicy.canShowEdit(false, "text"));
        assertFalse(MessageEditPolicy.canShowEdit(false, "image"));
    }

    @Test
    public void fileAndVoiceNeverEditableEvenMine() {
        assertFalse(MessageEditPolicy.canShowEdit(true, "file"));
        assertFalse(MessageEditPolicy.canShowEdit(true, "voice"));
        // null 视为文本，本人可见编辑入口
        assertTrue(MessageEditPolicy.canShowEdit(true, null));
        assertFalse(MessageEditPolicy.canShowEdit(false, null));
    }

    @Test
    public void editAllowedOnlyForSender() {
        // 对齐服务端修复：接收方 / 群成员均不可编辑，仅发送者可编辑
        assertTrue(MessageEditPolicy.canEdit(true, false, false));
        assertFalse(MessageEditPolicy.canEdit(false, true, false));   // 单聊接收方
        assertFalse(MessageEditPolicy.canEdit(false, false, true));   // 群成员（非发送者）
    }
}
