package com.mbbm.im.api;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

import java.util.regex.Pattern;

/**
 * MIS 云端模式（v1.37.0）纯 Java 决策类单测：
 * 覆盖云端注册请求体构造、注册响应解析、401 会话失效决策、name/uuid/密码生成规则。
 * 网络请求（HttpURLConnection / Pref 持久化）依赖 Android 环境，不在 JVM 单测范围。
 */
public class MisCloudModeTest {

    @Test
    public void buildCloudName_前缀正确() {
        assertEquals("安卓-Pixel 5", MisClient.buildCloudName("Pixel 5"));
    }

    @Test
    public void buildCloudName_超长机型截断至40字符() {
        String longModel = "SM-G998BVeryVeryLongModelNameForTesting0123456789XYZ";
        String name = MisClient.buildCloudName(longModel);
        assertTrue(name.startsWith("安卓-"));
        assertEquals(40, name.length());
    }

    @Test
    public void buildCloudName_null或空回退Android() {
        assertEquals("安卓-Android", MisClient.buildCloudName(null));
        assertEquals("安卓-Android", MisClient.buildCloudName("   "));
    }

    @Test
    public void genCloudUuid_为32位hex大写() {
        String uuid = MisClient.genCloudUuid();
        assertEquals(32, uuid.length());
        assertTrue(uuid.matches("[0-9A-F]{32}"));
    }

    @Test
    public void genCloudPassword_为8位hex小写且两次不同() {
        String p1 = MisClient.genCloudPassword();
        String p2 = MisClient.genCloudPassword();
        assertEquals(8, p1.length());
        assertTrue(p1.matches("[0-9a-f]{8}"));
        assertNotEquals(p1, p2);
    }

    @Test
    public void buildRegisterBody_字段契约正确() throws Exception {
        String body = MisClient.buildRegisterBody("安卓-Pixel 5", MisClient.CLOUD_TYPE_ANDROID, "ABCD1234", "abc12345");
        JSONObject j = new JSONObject(body);
        assertEquals("安卓-Pixel 5", j.getString("name"));
        assertEquals(1, j.getInt("type"));
        assertEquals("ABCD1234", j.getString("uuid"));
        assertEquals("abc12345", j.getString("password"));
    }

    @Test
    public void parseRegisterResp_正常解析pin与token() {
        MisClient.CloudSession s = MisClient.parseRegisterResp(
                "{\"pin\":\"P123456\",\"token\":\"tok_xyz\",\"online\":true}");
        assertEquals("", s.error);
        assertEquals("P123456", s.pin);
        assertEquals("tok_xyz", s.token);
    }

    @Test
    public void parseRegisterResp_error字段非空() {
        MisClient.CloudSession s = MisClient.parseRegisterResp("{\"error\":\"bad uuid\"}");
        assertFalse(s.error.isEmpty());
        assertEquals("", s.pin);
    }

    @Test
    public void parseRegisterResp_缺少pin或token报错() {
        MisClient.CloudSession s = MisClient.parseRegisterResp("{\"pin\":\"P1\"}");
        assertFalse(s.error.isEmpty());
    }

    @Test
    public void parseRegisterResp_非法JSON报错() {
        MisClient.CloudSession s = MisClient.parseRegisterResp("not-a-json");
        assertFalse(s.error.isEmpty());
    }

    @Test
    public void isAuthFailure_仅401为会话失效() {
        assertTrue(MisClient.isAuthFailure(401));
        assertFalse(MisClient.isAuthFailure(200));
        assertFalse(MisClient.isAuthFailure(500));
    }

    @Test
    public void needsReRegister_空token或401需重注册() {
        assertTrue(MisClient.needsReRegister("", 200));
        assertTrue(MisClient.needsReRegister(null, 200));
        assertTrue(MisClient.needsReRegister("tok", 401));
        assertFalse(MisClient.needsReRegister("tok", 200));
        assertFalse(MisClient.needsReRegister("tok", 500));
    }
}
