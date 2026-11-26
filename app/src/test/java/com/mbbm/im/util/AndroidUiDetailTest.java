package com.mbbm.im.util;

import org.junit.Test;

import java.nio.charset.StandardCharsets;

import static org.junit.Assert.*;

/**
 * v1.48.0 输入/消息交互细节接线判据：
 * 纯逻辑绿不等于真的接到发送/撤回/无障碍路径上。每条都定位到具体方法体或控件标签，
 * 避免「类里出现过即算接上」的假绿。
 */
public class AndroidUiDetailTest {

    private static final String ACT = "com/mbbm/im/activity/ChatActivity.java";

    @Test
    public void D1_revokeLocallyCollapsesBubble() {
        String src = readSource(ACT);
        String branch = between(src, "} else if (id == 2) {", "} else if (id == 3) {");
        assertFalse("必须能定位到撤回分支，否则判据空跑", branch.isEmpty());
        assertTrue("撤回成功后本端气泡须立即收敛为灰条（不冒网络往返等待）",
                branch.contains("adapter.markRecalledLocal(m.id)"));
        assertTrue("仅在服务端确认成功时才收敛，失败不应误撤回",
                branch.contains("Boolean.TRUE.equals(ok)"));
    }

    @Test
    public void D2_attachmentReplyClearedBeforeSend() {
        String src = readSource(ACT);
        String body = methodBody(src, "protected void onActivityResult(int req, int res, Intent data)");
        assertFalse("必须能定位到 onActivityResult，否则判据空跑", body.isEmpty());
        assertTrue("图片发送前须快照引用三元组", body.contains("final String rid = pendingReply"));
        int clear = body.indexOf("clearReply()");
        int send = body.indexOf("repo.sendFile(");
        assertTrue("必须存在清理与发送调用", clear >= 0 && send >= 0);
        assertTrue("引用必须在发图之前清理：失败残留/上传期间换引用都会串味",
                clear < send);
        assertFalse("成功回调用不得再清理新设的引用",
                between(body, "public void onResult(Message m) {", "public void onError(Exception e)")
                        .contains("clearReply()"));
    }

    @Test
    public void D3_sendButtonDisabledWhenInputBlank() {
        String src = readSource(ACT);
        String watcher = methodBody(src, "etInput.addTextChangedListener(new android.text.TextWatcher() {");
        assertFalse("必须能定位到输入框 TextWatcher", watcher.isEmpty());
        assertTrue("输入变化必须刷新发送键可用态", watcher.contains("applySendEnabled(s)"));
        String apply = methodBody(src, "private void applySendEnabled(CharSequence s)");
        assertFalse("必须能定位到 applySendEnabled", apply.isEmpty());
        assertTrue("可用态判定须走纯逻辑 InputUiLogic（可单测）", apply.contains("InputUiLogic.canSend(s)"));
        assertTrue("须同步 setEnabled 与 setAlpha 给出可感知反馈",
                apply.contains("btnSend.setEnabled(enabled)") && apply.contains("btnSend.setAlpha("));
        String init = methodBody(src, "protected void onCreate(Bundle b)");
        assertTrue("进入会话时也应先按当前草稿设置发送键态", init.contains("applySendEnabled(etInput.getText())"));
    }

    @Test
    public void D4_imeSendActionUsesSharedPolicy() {
        String src = readSource(ACT);
        String block = between(src, "etInput.setOnEditorActionListener((tv, actionId, ev) -> {",
                "etInput.addTextChangedListener(");
        assertFalse("必须能定位到 IME 监听，否则判据空跑", block.isEmpty());
        assertTrue("发送键判定须走 InputPolicy，兼容第三方输入法上报 DONE",
                block.contains("InputPolicy.isSendAction(actionId, 0)"));
        assertFalse("不得退回只认 ACTION_SEND 字面量（多行框换行键会误触发或漏发）",
                block.contains("== android.view.inputmethod.EditorInfo.IME_ACTION_SEND"));
    }

    @Test
    public void D5_chatCoreControlsHaveContentDescription() {
        String layout = readLayout("activity_chat.xml");
        String[] ids = {"btn_back", "img_avatar", "btn_search", "btn_more", "btn_image", "btn_send"};
        for (String id : ids) {
            String tag = tagOf(layout, id);
            assertFalse("控件 " + id + " 必须存在，否则判据空跑", tag.isEmpty());
            assertTrue("聊天页控件 " + id + " 缺 contentDescription，TalkBack 下不可朗读",
                    tag.contains("android:contentDescription=")
                            && !tag.contains("android:contentDescription=\"@null\"")
                            && !tag.contains("android:contentDescription=\"\""));
        }
        // 窄屏细节：长群名/副标题须单行省略，不得撑破 56dp 标题栏
        String name = tagOf(layout, "tv_name");
        String sub = tagOf(layout, "tv_sub");
        assertTrue("标题须单行省略", name.contains("android:maxLines=\"1\"") && name.contains("android:ellipsize=\"end\""));
        assertTrue("副标题须单行省略", sub.contains("android:maxLines=\"1\"") && sub.contains("android:ellipsize=\"end\""));
    }

    @Test
    public void D6_sendButtonHasDisabledStateDrawable() {
        String sel = readDrawable("bg_send.xml");
        assertFalse("发送键须使用带禁用态的 selector", sel.isEmpty());
        assertTrue("selector 须含 state_enabled=false", sel.contains("android:state_enabled=\"false\""));
        String layout = readLayout("activity_chat.xml");
        assertTrue("发送键背景须引用 bg_send 而非静态 bg_circle",
                tagOf(layout, "btn_send").contains("@drawable/bg_send"));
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

    private static String between(String src, String start, String end) {
        int i = src.indexOf(start);
        if (i < 0) return "";
        int j = src.indexOf(end, i + start.length());
        if (j < 0) return "";
        return src.substring(i, j);
    }

    private static String tagOf(String xml, String id) {
        String key = "@+id/" + id;
        int i = xml.indexOf(key);
        if (i < 0) return "";
        int j = xml.indexOf("/>", i);
        if (j < 0) j = xml.indexOf('>', i);
        return j < 0 ? "" : xml.substring(i, j + 1);
    }

    private static String readSource(String rel) {
        return read("app/src/main/java/" + rel, "src/main/java/" + rel);
    }

    private static String readLayout(String name) {
        return read("app/src/main/res/layout/" + name, "src/main/res/layout/" + name);
    }

    private static String readDrawable(String name) {
        return read("app/src/main/res/drawable/" + name, "src/main/res/drawable/" + name);
    }

    private static String read(String a, String b) {
        java.io.File f = new java.io.File(a);
        if (!f.exists()) f = new java.io.File(b);
        if (!f.exists()) return "";
        try {
            return new String(java.nio.file.Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8);
        } catch (Exception ignored) {
            return "";
        }
    }
}
