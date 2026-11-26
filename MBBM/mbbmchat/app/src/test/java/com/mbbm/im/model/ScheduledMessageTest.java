package com.mbbm.im.model;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

import java.util.List;

/** ScheduledMessage 纯 JVM 解析单测（对齐后端 GET /api/scheduled 返回字段）。 */
public class ScheduledMessageTest {

    @Test
    public void fromJsonDirect() throws Exception {
        JSONObject o = new JSONObject();
        o.put("id", "abc123");
        o.put("type", "direct");
        o.put("to", "PIN123");
        o.put("groupId", "");
        o.put("text", "晚点开会");
        o.put("isFile", false);
        o.put("sendAt", 1700000000000L);

        ScheduledMessage m = ScheduledMessage.fromJson(o);
        assertEquals("abc123", m.id);
        assertEquals("direct", m.type);
        assertEquals("PIN123", m.to);
        assertEquals("晚点开会", m.text);
        assertFalse(m.isFile);
        assertEquals(1700000000000L, m.sendAt);
        assertFalse(m.isGroup());
    }

    @Test
    public void fromJsonGroupFile() throws Exception {
        JSONObject o = new JSONObject();
        o.put("id", "g1");
        o.put("type", "group");
        o.put("to", "");
        o.put("groupId", "GRP9");
        o.put("text", "");
        o.put("isFile", true);
        o.put("sendAt", 42L);

        ScheduledMessage m = ScheduledMessage.fromJson(o);
        assertTrue(m.isGroup());
        assertEquals("GRP9", m.groupId);
        assertTrue(m.isFile);
        assertEquals(42L, m.sendAt);
    }

    @Test
    public void fromJsonDefaultsOnMissing() throws Exception {
        JSONObject o = new JSONObject();
        o.put("id", "x");
        ScheduledMessage m = ScheduledMessage.fromJson(o);
        assertEquals("direct", m.type);
        assertEquals("", m.to);
        assertFalse(m.isFile);
        assertEquals(0L, m.sendAt);
        assertFalse(m.isGroup());
    }

    @Test
    public void fromJsonNullReturnsEmpty() throws Exception {
        ScheduledMessage m = ScheduledMessage.fromJson(null);
        assertEquals("", m.id);
        assertEquals("direct", m.type);
    }

    @Test
    public void fromJsonArrayParsesAll() throws Exception {
        JSONArray a = new JSONArray();
        JSONObject o1 = new JSONObject();
        o1.put("id", "a"); o1.put("type", "direct"); o1.put("to", "P1");
        o1.put("text", "t1"); o1.put("sendAt", 1L);
        JSONObject o2 = new JSONObject();
        o2.put("id", "b"); o2.put("type", "group"); o2.put("groupId", "G2");
        o2.put("text", "t2"); o2.put("sendAt", 2L); o2.put("isFile", true);
        a.put(o1); a.put(o2);

        List<ScheduledMessage> list = ScheduledMessage.fromJsonArray(a);
        assertEquals(2, list.size());
        assertEquals("a", list.get(0).id);
        assertEquals("P1", list.get(0).to);
        assertTrue(list.get(1).isGroup());
        assertTrue(list.get(1).isFile);
    }

    @Test
    public void fromJsonArrayNullSafe() throws Exception {
        assertTrue(ScheduledMessage.fromJsonArray(null).isEmpty());
    }
}
