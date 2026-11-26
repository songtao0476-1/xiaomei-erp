package com.mbbm.im.core;

import org.junit.Test;

import static org.junit.Assert.*;

/** v1.48.0 输入栏纯逻辑单测。 */
public class InputUiLogicTest {

    @Test
    public void I1_canSendRejectsNullEmptyAndWhitespace() {
        assertFalse("null 不可发送", InputUiLogic.canSend(null));
        assertFalse("空串不可发送", InputUiLogic.canSend(""));
        assertFalse("纯空格不可发送", InputUiLogic.canSend("   "));
        assertFalse("换行/制表符不可发送", InputUiLogic.canSend(" \n\t "));
    }

    @Test
    public void I2_canSendAcceptsAnyNonWhitespace() {
        assertTrue("单字可发送", InputUiLogic.canSend("a"));
        assertTrue("中文可发送", InputUiLogic.canSend("你好"));
        assertTrue("前后空白但有正文可发送", InputUiLogic.canSend("  hi  "));
        assertTrue("emoji 可发送", InputUiLogic.canSend("😀"));
    }

    @Test
    public void I3_imeSendActionCoversThirdPartyKeyboards() {
        assertTrue("ACTION_SEND 触发发送", InputPolicy.isSendAction(InputPolicy.IME_ACTION_SEND, 0));
        assertTrue("ACTION_DONE 触发发送（第三方输入法）", InputPolicy.isSendAction(InputPolicy.IME_ACTION_DONE, 0));
        assertTrue("多行框硬回车不该误触发：传 0 keyCode 时 IME_NULL 不发送",
                !InputPolicy.isSendAction(InputPolicy.IME_NULL, 0));
        assertTrue("若显式传 ENTER keyCode 则触发发送",
                InputPolicy.isSendAction(InputPolicy.IME_NULL, InputPolicy.KEYCODE_ENTER));
    }
}
