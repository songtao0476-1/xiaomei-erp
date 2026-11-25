package com.mbbm.im.model;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;

import java.util.ArrayList;
import java.util.List;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

/** 频道管理模型逻辑（v1.27.0）：announcement/banned 解析 + 角色/拉黑判定。纯 JVM 可跑（Channel 无 Android 依赖）。 */
public class ChannelModelTest {

    private static JSONObject buildChannel(String owner, List<String> members, List<String> banned, String announcement) throws JSONException {
        JSONObject o = new JSONObject();
        o.put("id", "CH1");
        o.put("name", "测试频道");
        o.put("owner", owner);
        o.put("members", new JSONArray(members));
        o.put("banned", new JSONArray(banned));
        o.put("announcement", announcement == null ? "" : announcement);
        o.put("enc", true);
        return o;
    }

    @Test
    public void fromJson_parses_announcement_and_banned() throws Exception {
        List<String> members = new ArrayList<>();
        members.add("AAAA");
        members.add("BBBB");
        members.add("CCCC");
        List<String> banned = new ArrayList<>();
        banned.add("CCCC");
        Channel c = Channel.fromJson(buildChannel("AAAA", members, banned, "欢迎来到频道"));
        assertEquals("测试频道", c.name);
        assertEquals("AAAA", c.owner);
        assertEquals(3, c.memberCount());
        assertEquals("欢迎来到频道", c.announcement);
        assertEquals(1, c.banned.size());
        assertEquals("CCCC", c.banned.get(0));
    }

    @Test
    public void isOwner_case_insensitive() throws Exception {
        Channel c = Channel.fromJson(buildChannel("a1b2", new ArrayList<>(), new ArrayList<>(), ""));
        assertTrue(c.isOwner("A1B2"));
        assertTrue(c.isOwner("a1b2"));
        assertFalse(c.isOwner("ZZZZ"));
    }

    @Test
    public void isBanned_case_insensitive_and_absent() throws Exception {
        List<String> members = new ArrayList<>();
        members.add("AAAA");
        List<String> banned = new ArrayList<>();
        banned.add("cccc");
        Channel c = Channel.fromJson(buildChannel("AAAA", members, banned, ""));
        assertTrue(c.isBanned("CCCC"));
        assertTrue(c.isBanned("cccc"));
        assertFalse(c.isBanned("AAAA"));
        assertFalse(c.isBanned("ZZZZ"));
    }

    @Test
    public void empty_banned_does_not_crash() throws Exception {
        Channel c = Channel.fromJson(buildChannel("AAAA", new ArrayList<>(), null, null));
        assertFalse(c.isBanned("AAAA"));
        assertEquals("", c.announcement);
    }
}
