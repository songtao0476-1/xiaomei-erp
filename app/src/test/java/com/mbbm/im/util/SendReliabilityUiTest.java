package com.mbbm.im.util;

import org.junit.Test;

import java.nio.charset.StandardCharsets;

import static org.junit.Assert.*;

/** v1.46.0 发送可靠性接线判据：纯逻辑绿不等于真实发送/UI 路径接上。 */
public class SendReliabilityUiTest {

    @Test
    public void S5_sendTextKeepsFailedAndNeverFallsBackToPlaintext() {
        String repo = readSource("com/mbbm/im/repository/ChatRepository.java");
        String send = methodBody(repo, "private void sendText(String key, String text, String replyToId");
        assertFalse("禁止用毫秒时间戳当幂等键（同毫秒连发会碰撞）",
                send.contains("tmpId = \"tmp_\" + System.currentTimeMillis()"));
        assertTrue("临时 id 必须使用 UUID 幂等键", send.contains(".newTmpId()"));
        int catchAt = send.lastIndexOf("} catch (Exception e) {");
        String catchBody = catchAt >= 0 ? send.substring(catchAt) : "";
        assertTrue("发送失败必须保留本地消息并标记 FAILED",
                catchBody.contains("store.markStatus(tmpId, Message.STATUS_FAILED)"));
        assertFalse("发送失败不得删除本地消息（否则输入框已清空、永久丢消息）",
                catchBody.contains("store.deleteMsg(tmpId)"));
        assertTrue("空响应不能当作发送成功", send.contains("SendReliabilityLogic.isUsableResult(real)"));
        assertTrue("E2EE 会话加密必须 fail-closed", send.contains("payload = E2EE.aesEncrypt(ck, text);"));
        assertFalse("加密失败不得降级明文（UI 已显示 🔒）",
                send.replace("boolean enc = false;", "").contains("enc = false"));
        assertTrue("阅后即焚时长必须在取用后清零，防跨会话污染", send.contains("pendingTtl = 0;"));
    }

    @Test
    public void S6_allSendPathsCarryClientIdAndSeconds() {
        String api = readSource("com/mbbm/im/api/MbbmClient.java");
        String send = methodBody(api, "public Message send(String text, String to, boolean enc, long burnAfter, String replyTo, String replySnippet, List<String> atList, String clientId)");
        String group = methodBody(api, "public Message sendGroup(String text, String gid, boolean enc, long burnAfter, String replyTo, String replySnippet, List<String> atList, String clientId)");
        String file = methodBody(api, "boolean encFile, String clientId)");
        assertTrue("单聊发送必须携带 clientId 幂等键", send.contains("b.put(\"clientId\", clientId)"));
        assertTrue("群聊发送必须携带 clientId 幂等键", group.contains("b.put(\"clientId\", clientId)"));
        assertTrue("附件发送必须携带 clientId 幂等键", file.contains("b.put(\"clientId\", clientId)"));
        assertTrue("burnAfter 必须换算成秒发给服务端", send.contains("SendReliabilityLogic.toServerBurnSeconds(burnAfter)"));
        assertTrue("群聊 burnAfter 必须换算成秒", group.contains("SendReliabilityLogic.toServerBurnSeconds(burnAfter)"));
    }

    @Test
    public void S7_resendReusesOriginalClientId() {
        String repo = readSource("com/mbbm/im/repository/ChatRepository.java");
        String resend = methodBody(repo, "public void resendFailed(String key, String tmpId");
        assertTrue("重发必须确认原消息仍是 FAILED", resend.contains("Message.STATUS_FAILED"));
        assertTrue("重发必须复用原 tmpId 作为幂等键", resend.contains("tmp.atList, tmpId, cb)"));
        assertTrue("重发必须先恢复发送中态", resend.contains("onMessageResending(tmpId)"));
        assertTrue("附件不可盲目重发（原始字节未持久化）", resend.contains("附件消息请删除后重新发送"));
    }

    @Test
    public void S8_failedBubbleStaysAndCanBeRetried() {
        String adapter = readSource("com/mbbm/im/adapter/MessageAdapter.java");
        assertTrue("失败气泡必须可点击重发", adapter.contains("interface OnRetry"));
        assertTrue("Adapter 必须暴露重发监听注入", adapter.contains("public void setRetryListener(OnRetry l)"));
        String bind = methodBody(adapter, "public void onBindViewHolder(@NonNull RecyclerView.ViewHolder h, int i)");
        assertTrue("失败态必须显示可重发提示", bind.contains("发送失败 · 点击重发"));
        assertTrue("重发点击必须带消息 id", bind.contains("retryListener.onRetry(m.id)"));
        String replace = methodBody(adapter, "public void replaceById(String oldId, Message m)");
        assertTrue("自身回显已存在时不得重复 add（双气泡）",
                replace.contains("SendReliabilityLogic.alreadyHasReal(fullMessages, oldId, m)"));

        String act = readSource("com/mbbm/im/activity/ChatActivity.java");
        String failed = methodBody(act, "public void onMessageFailed(String id)");
        assertFalse("发送失败不得移除气泡", failed.contains("removeById(id)"));
        assertTrue("发送失败必须局部标记 FAILED", failed.contains("markStatusLocal(id, Message.STATUS_FAILED)"));
        String retry = methodBody(act, "private void retrySend(String id)");
        assertTrue("重发必须走 Repository 的幂等重发", retry.contains("repo.resendFailed(key, id"));
        String destroy = methodBody(act, "protected void onDestroy()");
        assertTrue("Activity 销毁必须解绑聊天监听，防跨会话串号", destroy.contains("repo.closeChat()"));
    }

    @Test
    public void S9_logicSourceContracts() {
        String logic = readSource("com/mbbm/im/util/SendReliabilityLogic.java");
        assertTrue("临时 id 必须使用 UUID 幂等键",
                methodBody(logic, "public static String newTmpId()").contains("UUID.randomUUID()"));
        assertTrue("burnAfter 必须换算成秒发给服务端",
                methodBody(logic, "public static long toServerBurnSeconds(long ttlMs)").contains("/ 1000"));
        assertTrue("空响应不能当作发送成功",
                methodBody(logic, "public static boolean isUsableResult(Message m)").contains("!m.id.isEmpty()"));
        assertTrue("自身回显已存在时不得重复 add（双气泡）",
                methodBody(logic, "public static boolean alreadyHasReal(List<Message> fullMessages, String oldId, Message m)")
                        .contains("x.id.equals(m.id)"));
    }

    private static String methodBody(String src, String signature) {
        int i = src.indexOf(signature);
        if (i < 0) return "";
        int b = src.indexOf('{', i);
        if (b < 0) return "";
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
