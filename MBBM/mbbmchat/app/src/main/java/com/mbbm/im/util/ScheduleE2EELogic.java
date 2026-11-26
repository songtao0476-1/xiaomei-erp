package com.mbbm.im.util;

/**
 * v1.47.0 定时发送 E2EE 密封纯逻辑（JVM 可测，无 Android 依赖）。
 *
 * 背景：v1.46.0 修好了正常发送的「加密失败不降级明文」，但定时发送走的是
 * 另一条路径（ChatActivity → ApiClient.scheduleSend），直接把输入框明文交给
 * /api/schedule。worker 把 payload 原文写进 scheduled_messages（D1 每日全量备份），
 * 因此 E2EE 会话里的定时消息会以明文长期落库，并在到期后跨端明文下发。
 *
 * 本类把「密封 or 拒绝」的判定收敛为纯函数，便于单测与变异证伪。
 */
public final class ScheduleE2EELogic {

    private ScheduleE2EELogic() {
    }

    /** 密封后的排期载荷：text 是真正发给服务端的字段，enc 决定服务端是否二次处理。 */
    public static final class Sealed {
        public final String text;
        public final boolean enc;

        public Sealed(String text, boolean enc) {
            this.text = text;
            this.enc = enc;
        }
    }

    /**
     * 密封排期文本：E2EE 会话必须提供密文，否则抛异常（fail-closed）。
     * 绝不能退回明文——UI 已显示 🔒，且定时消息会以明文落 D1 并进备份。
     *
     * @param plain          用户输入的明文（仅非加密会话使用）
     * @param cipher         用会话密钥加密后的密文；加密异常时调用方传 null
     * @param convEncrypted  当前会话是否 E2EE（与标题 🔒 同源）
     */
    public static Sealed seal(String plain, String cipher, boolean convEncrypted) {
        if (convEncrypted) {
            if (cipher == null || cipher.isEmpty() || cipher.equals(plain)) {
                throw new IllegalStateException("E2EE 会话加密失败，已取消定时发送（禁止明文落库）");
            }
            return new Sealed(cipher, true);
        }
        return new Sealed(plain == null ? "" : plain, false);
    }

    /**
     * 识别 E2EE.aesEncrypt 信封：base64(12B IV, NO_WRAP) + '.' + base64(CT+tag, NO_WRAP)。
     * 12 字节 IV 定长 16 字符；GCM tag 16 字节 + 至少 1 字节密文 ⇒ 后段至少 24 字符。
     * 用于待发送列表把密文串显示成「[加密消息]」，而不是把 base64 糊到用户脸上。
     */
    public static boolean looksSealed(String s) {
        if (s == null) return false;
        int dot = s.indexOf('.');
        if (dot != 16 || s.lastIndexOf('.') != dot) return false;
        String iv = s.substring(0, dot);
        String ct = s.substring(dot + 1);
        if (iv.length() % 4 != 0 || ct.length() < 24 || ct.length() % 4 != 0) return false;
        return isBase64(iv) && isBase64(ct);
    }

    private static boolean isBase64(String s) {
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (!((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')
                    || c == '+' || c == '/' || c == '=')) {
                return false;
            }
        }
        return true;
    }

    /** 待发送列表预览：密文不展示原文，普通文本原样返回。 */
    public static String displayText(String raw) {
        if (looksSealed(raw)) return "[加密消息]";
        return raw == null ? "" : raw;
    }
}
