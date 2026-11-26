package com.mbbm.im.model;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** v1.15.0 消息搜索：SearchResult.from 纯 JVM 解析（不依赖 Android）。 */
public class SearchResultTest {

    @Test
    public void singleChatConvKeyUsesOtherPin() {
        Message m = new Message();
        m.id = "m1";
        m.from = "ABCDEF01";
        m.to = "MYSELF99";
        m.groupId = "";
        m.text = "hello world";
        m.mine = false; // 对方发来
        SearchResult r = SearchResult.from(m, "MYSELF99", "张三");
        assertEquals("张三", r.title);
        assertEquals("d:ABCDEF01", r.convKey);
        assertFalse(r.isGroup);
        assertEquals("hello world", r.text);
    }

    @Test
    public void groupConvKeyUsesGroupId() {
        Message m = new Message();
        m.id = "g1";
        m.from = "SOMEONE2";
        m.to = "";
        m.groupId = "GRP7777";
        m.text = "group msg";
        m.mine = false;
        SearchResult r = SearchResult.from(m, "MYSELF99", "技术群");
        assertEquals("技术群", r.title);
        assertEquals("g:GRP7777", r.convKey);
        assertTrue(r.isGroup);
    }

    @Test
    public void fileMessageShowsFilePrefix() {
        Message m = new Message();
        m.id = "f1";
        m.from = "MYSELF99";
        m.to = "ABCDEF01";
        m.groupId = "";
        m.kind = "file";
        m.fileName = "报告.pdf";
        m.mine = true; // 我发出，对方为 to
        SearchResult r = SearchResult.from(m, "MYSELF99", "李四");
        assertTrue(r.text.startsWith("[文件]"));
        assertTrue(r.text.contains("报告.pdf"));
        assertEquals("d:ABCDEF01", r.convKey);
    }

    @Test
    public void e2eeEncFlagPreserved() {
        Message m = new Message();
        m.id = "e1";
        m.from = "ABCDEF01";
        m.to = "MYSELF99";
        m.groupId = "";
        m.text = "secret";
        m.enc = true;
        SearchResult r = SearchResult.from(m, "MYSELF99", "王五");
        assertTrue(r.enc);
        assertEquals("secret", r.text);
    }
}
