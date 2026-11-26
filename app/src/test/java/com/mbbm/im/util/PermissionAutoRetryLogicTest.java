package com.mbbm.im.util;

import org.junit.Test;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

/** v1.38.0 录音权限授权后自动重试逻辑：请求码 + 授权结果判定。 */
public class PermissionAutoRetryLogicTest {

    @Test
    public void voiceRequestGranted_autoStart() {
        assertTrue(PermissionAutoRetryLogic.shouldAutoStart(
                PermissionAutoRetryLogic.VOICE_REQ, new int[]{0}, 0));
    }

    @Test
    public void voiceRequestDenied_noAutoStart() {
        assertFalse(PermissionAutoRetryLogic.shouldAutoStart(
                PermissionAutoRetryLogic.VOICE_REQ, new int[]{-1}, 0));
    }

    @Test
    public void nonVoiceRequest_neverAutoStart() {
        assertFalse(PermissionAutoRetryLogic.shouldAutoStart(404, new int[]{0}, 0));
        assertFalse(PermissionAutoRetryLogic.shouldAutoStart(404, null, 0));
    }

    @Test
    public void emptyGrantResults_noAutoStart() {
        assertFalse(PermissionAutoRetryLogic.shouldAutoStart(
                PermissionAutoRetryLogic.VOICE_REQ, new int[]{}, 0));
        assertFalse(PermissionAutoRetryLogic.shouldAutoStart(
                PermissionAutoRetryLogic.VOICE_REQ, null, 0));
    }
}
