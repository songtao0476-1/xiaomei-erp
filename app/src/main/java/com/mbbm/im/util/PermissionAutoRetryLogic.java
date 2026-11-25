package com.mbbm.im.util;

/**
 * v1.38.0 录音权限授权后的自动重试判定（逻辑抽离便于单测）。
 * 用户首次按住说话 → 系统弹授权框 → 点「允许」后应自动开始录音，无需再次操作。
 */
public final class PermissionAutoRetryLogic {

    /** ChatActivity 中录音权限请求码（与 onRequestPermissionsResult 中的 200 一致）。 */
    public static final int VOICE_REQ = 200;

    private PermissionAutoRetryLogic() {
    }

    /** 是否应在权限回调中自动开始录音。 */
    public static boolean shouldAutoStart(int requestCode, int[] grantResults, int grantedFlag) {
        return requestCode == VOICE_REQ && grantResults != null && grantResults.length > 0
                && grantResults[0] == grantedFlag;
    }
}
