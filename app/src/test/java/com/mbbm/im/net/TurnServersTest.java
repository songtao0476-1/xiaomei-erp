package com.mbbm.im.net;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

import java.util.List;

public class TurnServersTest {

    /** 后端未配置 Cloudflare TURN（{enabled:false, iceServers:[]}）：解析为空，App 自动降级。 */
    @Test
    public void emptyWhenDisabled() throws Exception {
        JSONObject j = new JSONObject("{\"enabled\":false,\"iceServers\":[]}");
        List<ApiClient.IceServerSpec> list = ApiClient.parseTurnServers(j);
        assertNotNull(list);
        assertTrue(list.isEmpty());
    }

    /** 真实 Cloudflare 响应：含 STUN + TURN（带 username/credential），逐条解析正确。 */
    @Test
    public void parsesCloudflareResponse() throws Exception {
        String body = "{\"enabled\":true,\"iceServers\":["
                + "{\"urls\":[\"stun:stun.cloudflare.com:3478\",\"stun:stun.cloudflare.com:53\"]},"
                + "{\"urls\":[\"turn:turn.cloudflare.com:3478?transport=udp\","
                + "\"turns:turn.cloudflare.com:5349?transport=tcp\"],"
                + "\"username\":\"abc123def456\",\"credential\":\"secretcred\"}"
                + "]}";
        JSONObject j = new JSONObject(body);
        List<ApiClient.IceServerSpec> list = ApiClient.parseTurnServers(j);
        assertEquals(2, list.size());

        // 第一条：纯 STUN，无凭证
        ApiClient.IceServerSpec stun = list.get(0);
        assertEquals(2, stun.urls.size());
        assertEquals("stun:stun.cloudflare.com:3478", stun.urls.get(0));
        assertTrue(stun.username.isEmpty());
        assertTrue(stun.credential.isEmpty());

        // 第二条：TURN，带短期凭证
        ApiClient.IceServerSpec turn = list.get(1);
        assertEquals(2, turn.urls.size());
        assertEquals("turn:turn.cloudflare.com:3478?transport=udp", turn.urls.get(0));
        assertEquals("abc123def456", turn.username);
        assertEquals("secretcred", turn.credential);
    }

    /** urls 为单个字符串（非数组）也能正确解析。 */
    @Test
    public void parsesSingleStringUrl() throws Exception {
        String body = "{\"iceServers\":[{\"urls\":\"turn:turn.cloudflare.com:3478?transport=udp\","
                + "\"username\":\"u1\",\"credential\":\"c1\"}]}";
        JSONObject j = new JSONObject(body);
        List<ApiClient.IceServerSpec> list = ApiClient.parseTurnServers(j);
        assertEquals(1, list.size());
        assertEquals(1, list.get(0).urls.size());
        assertEquals("turn:turn.cloudflare.com:3478?transport=udp", list.get(0).urls.get(0));
    }

    /** 缺少 iceServers 字段（异常响应）：解析为空，不抛异常。 */
    @Test
    public void emptyWhenNoField() throws Exception {
        JSONObject j = new JSONObject("{\"ok\":true}");
        List<ApiClient.IceServerSpec> list = ApiClient.parseTurnServers(j);
        assertTrue(list.isEmpty());
    }
}
