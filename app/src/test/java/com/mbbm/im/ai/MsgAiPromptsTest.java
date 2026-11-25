package com.mbbm.im.ai;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import org.junit.Test;

/** v1.21.0 消息级小莓 AI：纯 JVM 提示词与语言判定逻辑（不依赖 Android）。 */
public class MsgAiPromptsTest {

    @Test
    public void cjkDetection() {
        assertTrue(MsgAiPrompts.containsCjk("你好世界"));
        assertTrue(MsgAiPrompts.containsCjk("这是一段中文混English"));
        assertFalse(MsgAiPrompts.containsCjk("hello world"));
        assertFalse(MsgAiPrompts.containsCjk(""));
        assertFalse(MsgAiPrompts.containsCjk(null));
    }

    @Test
    public void translateCjkToEnglish() {
        String p = MsgAiPrompts.buildPrompt("你好世界", "translate");
        assertTrue(p.contains("English"));
        assertFalse(p.contains("简体中文"));
        assertTrue(p.contains("你好世界"));
    }

    @Test
    public void translateEnglishToChinese() {
        String p = MsgAiPrompts.buildPrompt("hello world", "translate");
        assertTrue(p.contains("简体中文"));
        assertFalse(p.contains("English"));
    }

    @Test
    public void polishAndSummaryPrompts() {
        String polish = MsgAiPrompts.buildPrompt("这玩意儿不太好使", "polish");
        assertTrue(polish.contains("改写"));
        String summary = MsgAiPrompts.buildPrompt("很长的一段内容……", "summary");
        assertTrue(summary.contains("总结"));
        // 空文本不应崩溃
        assertTrue(MsgAiPrompts.buildPrompt(null, "summary").contains("总结"));
    }
}
