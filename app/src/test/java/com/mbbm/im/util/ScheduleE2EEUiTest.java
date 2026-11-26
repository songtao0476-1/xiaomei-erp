package com.mbbm.im.util;

import org.junit.Test;

import java.nio.charset.StandardCharsets;

import static org.junit.Assert.*;

/** v1.47.0 接线判据：密封逻辑正确不等于排期路径真的用了它。 */
public class ScheduleE2EEUiTest {

    @Test
    public void E8_schedulePathSealsBeforePersisting() {
        String act = readSource("com/mbbm/im/activity/ChatActivity.java");
        String body = methodBody(act, "private void scheduleSendInternal(final String text, final long sendAt)");
        assertFalse("判据必须定位到方法体，不能空跑", body.isEmpty());
        assertTrue("排期前必须复用会话密钥密封", body.contains("repo.sealForSchedule(chatKey, text)"));
        assertTrue("必须发送密封后的文本", body.contains("sealed.text, sendAt"));
        // 不能只认「sealed.enc 出现过」：Toast 提示也用它；必须定位到 scheduleSend 的实参序列。
        String flat = body.replaceAll("\\s+", " ");
        assertTrue("必须把 enc 标志透传给 worker", flat.contains("group, sealed.enc,"));
        assertFalse("禁止把输入框明文直接交给排期接口",
                body.contains("ApiClient.scheduleSend(tk, peer, text,"));
        assertTrue("排期必须取用阅后即焚时长", body.contains("repo.consumeBurnTtl()"));
        assertTrue("焚毁时长必须换算成秒", body.contains("SendReliabilityLogic.toServerBurnSeconds(burnMs)"));
        assertTrue("后台线程必须捕获会话上下文防串号", body.contains("final String chatKey = key"));
        assertTrue("加密失败必须把异常原因透传到 UI", body.contains("final String err = (msg == null || msg.isEmpty())"));
    }

    @Test
    public void E9_apiCarriesEncAndSeconds() {
        String api = readSource("com/mbbm/im/net/ApiClient.java");
        String body = bodyAfter(api, "v1.47.0 加密排期");
        assertFalse("判据必须定位到加密重载", body.isEmpty());
        assertTrue("排期请求必须携带 enc", body.contains("b.put(\"enc\", true)"));
        assertTrue("排期请求必须携带按秒计的 burnAfter", body.contains("b.put(\"burnAfter\", burnAfterSeconds)"));
        assertTrue("非 E2EE 会话不得误标 enc", body.contains("if (enc) b.put(\"enc\", true)"));
        String legacy = methodBody(api, "public static JSONObject scheduleSend(String token, String toPin, String text, long sendAtMillis, String groupId, boolean isGroup)");
        assertTrue("旧重载必须委托新重载并保持兼容", legacy.contains("false, 0"));
    }

    @Test
    public void E10_repositorySealFailsClosed() {
        String repo = readSource("com/mbbm/im/repository/ChatRepository.java");
        String body = methodBody(repo, "public com.mbbm.im.util.ScheduleE2EELogic.Sealed sealForSchedule(String key, String plain)");
        assertFalse("判据必须定位到密封方法", body.isEmpty());
        assertTrue("E2EE 会话必须用会话密钥加密", body.contains("E2EE.aesEncrypt(ck, plain)"));
        assertTrue("必须委托纯逻辑做 fail-closed 判定", body.contains("ScheduleE2EELogic.seal(plain, cipher, true)"));
        assertTrue("无密钥时才走明文（与 UI 🔒 同源）", body.contains("if (ck == null)"));
        String ttl = methodBody(repo, "public long consumeBurnTtl()");
        assertTrue("焚毁时长取用后必须清零", ttl.contains("pendingTtl = 0"));
    }

    @Test
    public void E11_outboxHidesCiphertext() {
        String act = readSource("com/mbbm/im/activity/ScheduledActivity.java");
        assertTrue("待发送列表不得把密文串糊给用户", act.contains("ScheduleE2EELogic.displayText(m.text)"));
        String model = readSource("com/mbbm/im/model/ScheduledMessage.java");
        assertTrue("排期模型必须兼容 enc 字段", model.contains("m.enc = o.optBoolean(\"enc\", false)"));
    }

    @Test
    public void E12_logicSourceContracts() {
        String logic = readSource("com/mbbm/im/util/ScheduleE2EELogic.java");
        assertTrue("E2EE 会话密封失败必须抛异常",
                methodBody(logic, "public static Sealed seal(String plain, String cipher, boolean convEncrypted)")
                        .contains("throw new IllegalStateException"));
        assertTrue("必须有密文形态识别供列表脱敏",
                methodBody(logic, "public static boolean looksSealed(String s)").contains("dot != 16"));
    }

    private static String bodyAfter(String src, String marker) {
        int i = src.indexOf(marker);
        if (i < 0) return "";
        int b = src.indexOf('{', i);
        if (b < 0) return "";
        return balanced(src, b);
    }

    private static String methodBody(String src, String signature) {
        int i = src.indexOf(signature);
        if (i < 0) return "";
        int b = src.indexOf('{', i);
        if (b < 0) return "";
        return balanced(src, b);
    }

    private static String balanced(String src, int b) {
        int depth = 0;
        for (int j = b; j < src.length(); j++) {
            char c = src.charAt(j);
            if (c == '{') depth++;
            else if (c == '}') {
                depth--;
                if (depth == 0) return src.substring(b, j + 1);
            }
        }
        return "";
    }

    private static String readSource(String rel) {
        java.io.File f = new java.io.File("app/src/main/java/" + rel);
        if (!f.exists()) f = new java.io.File("src/main/java/" + rel);
        if (!f.exists()) return "";
        try {
            return new String(java.nio.file.Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8);
        } catch (Exception ignored) {
            return "";
        }
    }
}
