package com.mbbm.im.util;

import com.mbbm.im.model.Message;

import java.util.List;
import java.util.UUID;

/**
 * v1.46.0 发送可靠性纯逻辑：JVM 可单测，不依赖 Android 运行时。
 *
 * 三条硬约束：
 * 1) 同一条消息的首次发送与重发必须携带同一 clientId（服务端 /api/send 按它幂等去重）；
 * 2) 客户端 burnAfter 是毫秒，服务端按秒解释，必须在请求边界换算；
 * 3) 自身消息回显可能早于 HTTP 回调，替换临时气泡时不得留下双气泡。
 */
public final class SendReliabilityLogic {
    private SendReliabilityLogic() {}

    /** 临时 id 同时作为幂等键：UUID 防同一毫秒内连发碰撞，也防重发换键产生重复消息。 */
    public static String newTmpId() {
        return "tmp_" + UUID.randomUUID().toString().replace("-", "");
    }

    /** 服务端 burnAfter 单位是秒（worker.js: Math.min(n, 604800) * 1000）；0 保持不焚，非零至少 1 秒。 */
    public static long toServerBurnSeconds(long ttlMs) {
        if (ttlMs <= 0) return 0L;
        return Math.max(1L, ttlMs / 1000L);
    }

    /** 空响应（HTTP 200 但 message 为空）不能当作成功，否则删除 tmp 后消息凭空消失。 */
    public static boolean isUsableResult(Message m) {
        return m != null && m.id != null && !m.id.isEmpty();
    }

    /**
     * 自身回显先于 HTTP 成功回调时，real id 已在列表中。
     * 此时 replaceById 不能再把 real 加第二遍：应删除 tmp，保留唯一真实气泡。
     */
    public static boolean alreadyHasReal(List<Message> fullMessages, String oldId, Message m) {
        if (fullMessages == null || m == null || m.id == null) return false;
        for (Message x : fullMessages) {
            if (x != null && x.id != null && !x.id.equals(oldId) && x.id.equals(m.id)) return true;
        }
        return false;
    }
}
