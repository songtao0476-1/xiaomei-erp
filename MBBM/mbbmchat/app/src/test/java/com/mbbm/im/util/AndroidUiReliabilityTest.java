package com.mbbm.im.util;

import org.junit.Test;

import java.nio.charset.StandardCharsets;

import static org.junit.Assert.*;

/**
 * v1.45.0 UI 可靠性接线判据：纯函数绿不等于 Adapter/Loader 真的接上。
 */
public class AndroidUiReliabilityTest {

    @Test
    public void U10_avatarLoaderGuardsReuseAndUsesBoundedPool() {
        String src = readSource("com/mbbm/im/util/AvatarLoader.java");
        String load = methodBody(src,
                "public static void load(ImageView iv, String token, String pin, String fallbackName)");
        assertTrue("头像 View 必须登记 keyed tag", src.contains("R.id.tag_avatar_pin"));
        assertTrue("异步结果回写前必须比对当前 PIN",
                load.contains("AvatarLoadLogic.shouldApply(pin, iv.getTag(R.id.tag_avatar_pin))"));
        assertTrue("头像拉取必须有界线程池，防快速滚动线程风暴",
                src.contains("Executors.newFixedThreadPool(2"));
        assertFalse("禁止每次绑定都 new Thread", load.contains("new Thread"));
        assertTrue("失效后旧响应必须作废",
                src.contains("generations.remove(pin)") && load.contains("current(pin, gen)"));
    }

    @Test
    public void U11_channelInsertionNotifiesRangeInserted() {
        String src = readSource("com/mbbm/im/adapter/ChannelMsgAdapter.java");
        String add = methodBody(src, "public void add(ChannelMsg m)");
        assertTrue("中部/尾部插入必须发 rangeInserted，否则 RV itemCount 不同步",
                add.contains("notifyItemRangeInserted(change.position, change.inserted)"));
        assertFalse("禁止用 rangeChanged 顶替插入通知", add.contains("notifyItemRangeChanged"));
    }

    @Test
    public void U12_conversationListUsesDiffUtilInsteadOfFullRefresh() {
        String src = readSource("com/mbbm/im/adapter/ConversationAdapter.java");
        String set = methodBody(src, "public void setItems(List<ConversationListGrouper.Item> l)");
        assertTrue("会话列表必须用 DiffUtil 计算差异", set.contains("DiffUtil.calculateDiff"));
        assertTrue("差异结果必须派发给 Adapter", set.contains("result.dispatchUpdatesTo(this)"));
        assertFalse("突发消息刷新不得再整表 notifyDataSetChanged", set.contains("notifyDataSetChanged()"));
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
