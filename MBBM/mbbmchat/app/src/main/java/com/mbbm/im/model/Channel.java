package com.mbbm.im.model;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;

/** 加密频道广播：一个频道（一对多广播，仅频道主可发布）。 */
public class Channel {
    public String id = "";
    public String name = "";
    public String desc = "";
    public String owner = "";          // 频道主 PIN
    public List<String> members = new ArrayList<>();
    public boolean enc = false;        // 是否加密频道
    public boolean mine = false;       // 我是否为频道主
    public boolean joined = false;     // 我是否已订阅
    public String announcement = "";
    public List<String> banned = new ArrayList<>(); // 被拉黑成员 PIN
    public Map<String, String> ekeys = new HashMap<>(); // 密钥信封：pin -> AES-GCM(主派生wk, 频道对称密钥)

    public int memberCount() {
        return members == null ? 0 : members.size();
    }

    /** 我（myPin）是否为频道主。 */
    public boolean isOwner(String myPin) {
        return owner != null && myPin != null && owner.toUpperCase().equals(myPin.toUpperCase());
    }

    public boolean isBanned(String pin) {
        if (pin == null || banned == null) return false;
        String u = pin.toUpperCase();
        for (String b : banned) if (b.toUpperCase().equals(u)) return true;
        return false;
    }

    public static Channel fromJson(JSONObject o) {
        Channel c = new Channel();
        if (o == null) return c;
        c.id = o.optString("id", "");
        c.name = o.optString("name", "");
        c.desc = o.optString("desc", "");
        c.owner = o.optString("owner", "");
        c.enc = o.optBoolean("enc", false);
        c.mine = o.optBoolean("mine", false);
        c.joined = o.optBoolean("joined", false);
        c.announcement = o.optString("announcement", "");
        c.banned = new ArrayList<>();
        JSONArray bs = o.optJSONArray("banned");
        if (bs != null) for (int i = 0; i < bs.length(); i++) c.banned.add(bs.optString(i));
        JSONArray ms = o.optJSONArray("members");
        if (ms != null) for (int i = 0; i < ms.length(); i++) c.members.add(ms.optString(i));
        JSONObject ek = o.optJSONObject("ekeys");
        if (ek != null) {
            for (Iterator<String> it = ek.keys(); it.hasNext(); ) {
                String k = it.next();
                c.ekeys.put(k.toUpperCase(), ek.optString(k));
            }
        }
        return c;
    }
}
