package com.mbbm.im.db;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;

import com.mbbm.im.model.Message;
import com.mbbm.im.model.User;

import java.util.ArrayList;
import java.util.List;

/** 本地 SQLite 缓存：离线可读 + 多端同步的落地层。 */
public class ChatStore extends SQLiteOpenHelper {
    private static final String DB = "mbbm_im.db";
    private static final int V = 9; // v1.39.0：+enc_file（E2EE 文件标记，接收端解密前置）

    public ChatStore(Context c) {
        super(c, DB, null, V);
    }

    @Override
    public void onCreate(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE peers(pin TEXT PRIMARY KEY, name TEXT, color TEXT, online INTEGER)");
        db.execSQL("CREATE TABLE msgs(id TEXT PRIMARY KEY, conv TEXT, from_pin TEXT, to_pin TEXT, gid TEXT, text TEXT, ts INTEGER, mine INTEGER, read INTEGER, enc INTEGER NOT NULL DEFAULT 0, status INTEGER NOT NULL DEFAULT 0, kind TEXT NOT NULL DEFAULT 'text', file_url TEXT NOT NULL DEFAULT '', file_name TEXT NOT NULL DEFAULT '', mime TEXT NOT NULL DEFAULT '', file_size INTEGER NOT NULL DEFAULT 0, recalled INTEGER NOT NULL DEFAULT 0, reply_to TEXT NOT NULL DEFAULT '', reply_sender TEXT NOT NULL DEFAULT '', reply_text TEXT NOT NULL DEFAULT '', reactions TEXT NOT NULL DEFAULT '', voice_dur INTEGER NOT NULL DEFAULT 0, local_path TEXT NOT NULL DEFAULT '', ttl INTEGER NOT NULL DEFAULT 0, burn_at INTEGER NOT NULL DEFAULT 0, enc_file INTEGER NOT NULL DEFAULT 0, forwarded INTEGER NOT NULL DEFAULT 0, forward_from TEXT NOT NULL DEFAULT '', edited INTEGER NOT NULL DEFAULT 0, sender_name TEXT NOT NULL DEFAULT '')");
        db.execSQL("CREATE INDEX idx_conv ON msgs(conv)");
        db.execSQL("CREATE TABLE IF NOT EXISTS drafts(key TEXT PRIMARY KEY, text TEXT)");
        db.execSQL("CREATE TABLE IF NOT EXISTS pinned(key TEXT PRIMARY KEY, pinned INTEGER NOT NULL DEFAULT 0)");
        db.execSQL("CREATE TABLE IF NOT EXISTS muted(key TEXT PRIMARY KEY, muted INTEGER NOT NULL DEFAULT 0)");
    }

    @Override
    public void onUpgrade(SQLiteDatabase db, int o, int n) {
        if (o < 2) {
            db.execSQL("ALTER TABLE msgs ADD COLUMN enc INTEGER NOT NULL DEFAULT 0");
        }
        if (o < 3) {
            db.execSQL("CREATE TABLE IF NOT EXISTS drafts(key TEXT PRIMARY KEY, text TEXT)");
            db.execSQL("ALTER TABLE msgs ADD COLUMN status INTEGER NOT NULL DEFAULT 0");
            db.execSQL("ALTER TABLE msgs ADD COLUMN kind TEXT NOT NULL DEFAULT 'text'");
            db.execSQL("ALTER TABLE msgs ADD COLUMN file_url TEXT NOT NULL DEFAULT ''");
            db.execSQL("ALTER TABLE msgs ADD COLUMN file_name TEXT NOT NULL DEFAULT ''");
            db.execSQL("ALTER TABLE msgs ADD COLUMN mime TEXT NOT NULL DEFAULT ''");
            db.execSQL("ALTER TABLE msgs ADD COLUMN file_size INTEGER NOT NULL DEFAULT 0");
            db.execSQL("ALTER TABLE msgs ADD COLUMN recalled INTEGER NOT NULL DEFAULT 0");
        }
        if (o < 4) {
            db.execSQL("CREATE TABLE IF NOT EXISTS pinned(key TEXT PRIMARY KEY, pinned INTEGER NOT NULL DEFAULT 0)");
        }
        if (o < 5) {
            db.execSQL("ALTER TABLE msgs ADD COLUMN reply_to TEXT NOT NULL DEFAULT ''");
            db.execSQL("ALTER TABLE msgs ADD COLUMN reply_sender TEXT NOT NULL DEFAULT ''");
            db.execSQL("ALTER TABLE msgs ADD COLUMN reply_text TEXT NOT NULL DEFAULT ''");
            db.execSQL("ALTER TABLE msgs ADD COLUMN reactions TEXT NOT NULL DEFAULT ''");
            db.execSQL("ALTER TABLE msgs ADD COLUMN voice_dur INTEGER NOT NULL DEFAULT 0");
            db.execSQL("ALTER TABLE msgs ADD COLUMN local_path TEXT NOT NULL DEFAULT ''");
        }
        if (o < 6) {
            db.execSQL("ALTER TABLE msgs ADD COLUMN ttl INTEGER NOT NULL DEFAULT 0");
            db.execSQL("ALTER TABLE msgs ADD COLUMN burn_at INTEGER NOT NULL DEFAULT 0");
        }
        if (o < 7) {
            db.execSQL("CREATE TABLE IF NOT EXISTS muted(key TEXT PRIMARY KEY, muted INTEGER NOT NULL DEFAULT 0)");
        }
        if (o < 8) {
            // v1.14.0：转发标记 / 编辑标记 / 群发送者显示名
            db.execSQL("ALTER TABLE msgs ADD COLUMN forwarded INTEGER NOT NULL DEFAULT 0");
            db.execSQL("ALTER TABLE msgs ADD COLUMN forward_from TEXT NOT NULL DEFAULT ''");
            db.execSQL("ALTER TABLE msgs ADD COLUMN edited INTEGER NOT NULL DEFAULT 0");
            db.execSQL("ALTER TABLE msgs ADD COLUMN sender_name TEXT NOT NULL DEFAULT ''");
        }
        if (o < 9) {
            // v1.39.0：E2EE 文件标记——接收端据此走「密文解密」展示路径
            db.execSQL("ALTER TABLE msgs ADD COLUMN enc_file INTEGER NOT NULL DEFAULT 0");
        }
        // v1.40.0：老库自愈兜底。真实验证发现 gid 从未出现在任何 onUpgrade 分支——
        // 从 v1 老库一路升级到 v9 后该列缺失，insertMsg/read 全部抛 no such column: gid。
        ensureColumns(db);
    }

    private static boolean hasColumn(SQLiteDatabase db, String name) {
        android.database.Cursor c = db.rawQuery("PRAGMA table_info(msgs)", null);
        try {
            while (c.moveToNext()) {
                if (name.equalsIgnoreCase(c.getString(c.getColumnIndexOrThrow("name")))) return true;
            }
            return false;
        } finally {
            c.close();
        }
    }

    /** 按统一列定义补齐历史库缺失列（幂等；已存在则不 ALTER）。新增列必须同时进 onCreate 与本数组。 */
    private void ensureColumns(SQLiteDatabase db) {
        String[] defs = {
                "enc INTEGER NOT NULL DEFAULT 0",
                "status INTEGER NOT NULL DEFAULT 0",
                "kind TEXT NOT NULL DEFAULT 'text'",
                "file_url TEXT NOT NULL DEFAULT ''",
                "file_name TEXT NOT NULL DEFAULT ''",
                "mime TEXT NOT NULL DEFAULT ''",
                "file_size INTEGER NOT NULL DEFAULT 0",
                "recalled INTEGER NOT NULL DEFAULT 0",
                "reply_to TEXT NOT NULL DEFAULT ''",
                "reply_sender TEXT NOT NULL DEFAULT ''",
                "reply_text TEXT NOT NULL DEFAULT ''",
                "reactions TEXT NOT NULL DEFAULT ''",
                "voice_dur INTEGER NOT NULL DEFAULT 0",
                "local_path TEXT NOT NULL DEFAULT ''",
                "ttl INTEGER NOT NULL DEFAULT 0",
                "burn_at INTEGER NOT NULL DEFAULT 0",
                "enc_file INTEGER NOT NULL DEFAULT 0",
                "forwarded INTEGER NOT NULL DEFAULT 0",
                "forward_from TEXT NOT NULL DEFAULT ''",
                "edited INTEGER NOT NULL DEFAULT 0",
                "sender_name TEXT NOT NULL DEFAULT ''",
                "gid TEXT NOT NULL DEFAULT ''"
        };
        for (String def : defs) {
            String name = def.split(" ", 2)[0];
            if (!hasColumn(db, name)) db.execSQL("ALTER TABLE msgs ADD COLUMN " + def);
        }
    }

    public void upsertPeer(User u) {
        SQLiteDatabase db = getWritableDatabase();
        ContentValues cv = new ContentValues();
        cv.put("pin", u.pin);
        cv.put("name", u.name);
        cv.put("color", u.color);
        cv.put("online", u.online ? 1 : 0);
        db.insertWithOnConflict("peers", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
        db.close();
    }

    public void insertMsg(Message m, String conv) {
        if (m.id == null || m.id.isEmpty()) return;
        SQLiteDatabase db = getWritableDatabase();
        ContentValues cv = new ContentValues();
        cv.put("id", m.id);
        cv.put("conv", conv);
        cv.put("from_pin", m.from);
        cv.put("to_pin", m.to);
        cv.put("gid", m.groupId);
        cv.put("text", m.text);
        cv.put("ts", m.ts);
        cv.put("mine", m.mine ? 1 : 0);
        cv.put("read", m.read ? 1 : 0);
        cv.put("enc", m.enc ? 1 : 0);
        cv.put("status", m.status);
        cv.put("kind", m.kind);
        cv.put("file_url", m.fileUrl);
        cv.put("file_name", m.fileName);
        cv.put("mime", m.mime);
        cv.put("file_size", m.fileSize);
        cv.put("recalled", m.recalled ? 1 : 0);
        cv.put("reply_to", m.replyToId);
        cv.put("reply_sender", m.replyToSender);
        cv.put("reply_text", m.replyToText);
        cv.put("reactions", m.reactions);
        cv.put("voice_dur", m.voiceDur);
        cv.put("local_path", m.localPath);
        cv.put("ttl", m.ttl);
        cv.put("burn_at", m.burnAt);
        cv.put("forwarded", m.forwarded ? 1 : 0);
        cv.put("forward_from", m.forwardFrom);
        cv.put("edited", m.edited ? 1 : 0);
        cv.put("sender_name", m.senderName);
        cv.put("enc_file", m.encFile ? 1 : 0);
        db.insertWithOnConflict("msgs", null, cv, SQLiteDatabase.CONFLICT_IGNORE);
        db.close();
    }

    public List<Message> getMessages(String conv) {
        List<Message> out = new ArrayList<>();
        SQLiteDatabase db = getReadableDatabase();
        Cursor c = db.query("msgs", null, "conv=?", new String[]{conv}, null, null, "ts ASC");
        while (c.moveToNext()) {
            out.add(rowToMessage(c));
        }
        c.close();
        db.close();
        return out;
    }

    /** v1.39.0：按消息 id 精确取一条（看图器 E2EE 字节模式按 id 定位密文来源）。 */
    public Message getMessageById(String id) {
        if (id == null || id.isEmpty()) return null;
        SQLiteDatabase db = getReadableDatabase();
        Cursor c = db.query("msgs", null, "id=?", new String[]{id}, null, null, null);
        Message out = c.moveToFirst() ? rowToMessage(c) : null;
        c.close();
        db.close();
        return out;
    }

    /** 将 msgs 表当前行映射为 Message（getMessages / searchLocal / lastMessage 共享，保证字段一致）。 */
    private static Message rowToMessage(Cursor c) {
        Message m = new Message();
        m.id = c.getString(c.getColumnIndexOrThrow("id"));
        m.from = c.getString(c.getColumnIndexOrThrow("from_pin"));
        m.to = c.getString(c.getColumnIndexOrThrow("to_pin"));
        m.groupId = c.getString(c.getColumnIndexOrThrow("gid"));
        m.text = c.getString(c.getColumnIndexOrThrow("text"));
        m.ts = c.getLong(c.getColumnIndexOrThrow("ts"));
        m.mine = c.getInt(c.getColumnIndexOrThrow("mine")) == 1;
        m.read = c.getInt(c.getColumnIndexOrThrow("read")) == 1;
        m.enc = c.getInt(c.getColumnIndexOrThrow("enc")) == 1;
        m.status = c.getInt(c.getColumnIndexOrThrow("status"));
        m.kind = c.getString(c.getColumnIndexOrThrow("kind"));
        m.fileUrl = c.getString(c.getColumnIndexOrThrow("file_url"));
        m.fileName = c.getString(c.getColumnIndexOrThrow("file_name"));
        m.mime = c.getString(c.getColumnIndexOrThrow("mime"));
        m.fileSize = c.getLong(c.getColumnIndexOrThrow("file_size"));
        m.recalled = c.getInt(c.getColumnIndexOrThrow("recalled")) == 1;
        m.replyToId = c.getString(c.getColumnIndexOrThrow("reply_to"));
        m.replyToSender = c.getString(c.getColumnIndexOrThrow("reply_sender"));
        m.replyToText = c.getString(c.getColumnIndexOrThrow("reply_text"));
        m.reactions = c.getString(c.getColumnIndexOrThrow("reactions"));
        m.voiceDur = c.getInt(c.getColumnIndexOrThrow("voice_dur"));
        m.localPath = c.getString(c.getColumnIndexOrThrow("local_path"));
        m.ttl = c.getLong(c.getColumnIndexOrThrow("ttl"));
        m.burnAt = c.getLong(c.getColumnIndexOrThrow("burn_at"));
        m.forwarded = c.getInt(c.getColumnIndexOrThrow("forwarded")) == 1;
        m.forwardFrom = c.getString(c.getColumnIndexOrThrow("forward_from"));
        m.edited = c.getInt(c.getColumnIndexOrThrow("edited")) == 1;
        m.senderName = c.getString(c.getColumnIndexOrThrow("sender_name"));
        m.encFile = c.getInt(c.getColumnIndexOrThrow("enc_file")) == 1;
        return m;
    }

    /**
     * v1.38.0 会话内全量本地文本搜索：直接扫 SQLite，覆盖「尚未分页加载进列表的早前历史消息」。
     * E2EE 会话的本地缓存为解密后明文，同样可搜（服务端不可读，真正端到端可搜索）。排除已撤回/已焚毁。
     */
    public List<Message> searchLocal(String conv, String query, int max) {
        List<Message> out = new ArrayList<>();
        if (conv == null || query == null || query.trim().isEmpty()) return out;
        String like = "%" + query.trim() + "%";
        SQLiteDatabase db = getReadableDatabase();
        Cursor c = db.query("msgs", null,
                "conv=? AND recalled=0 AND burn_at=0 AND text LIKE ?",
                new String[]{conv, like}, null, null, "ts DESC",
                String.valueOf(max > 0 ? max : 200));
        while (c.moveToNext()) {
            out.add(rowToMessage(c));
        }
        c.close();
        db.close();
        return out;
    }

    public void markRead(String conv) {
        SQLiteDatabase db = getWritableDatabase();
        ContentValues cv = new ContentValues();
        cv.put("read", 1);
        db.update("msgs", cv, "conv=? AND mine=0", new String[]{conv});
        db.close();
    }

    /** 某会话未读数（收到但未读的消息）。 */
    public int unreadCount(String conv) {
        int n = 0;
        SQLiteDatabase db = getReadableDatabase();
        Cursor c = db.query("msgs", new String[]{"COUNT(*)"}, "conv=? AND mine=0 AND read=0",
                new String[]{conv}, null, null, null);
        if (c.moveToFirst()) n = c.getInt(0);
        c.close();
        db.close();
        return n;
    }

    /** 某会话最后一条消息（用于列表预览）。 */
    public Message lastMessage(String conv) {
        Message m = null;
        SQLiteDatabase db = getReadableDatabase();
        Cursor c = db.query("msgs", null, "conv=?", new String[]{conv}, null, null, "ts DESC", "1");
        if (c.moveToFirst()) {
            m = new Message();
            m.id = c.getString(c.getColumnIndexOrThrow("id"));
            m.from = c.getString(c.getColumnIndexOrThrow("from_pin"));
            m.to = c.getString(c.getColumnIndexOrThrow("to_pin"));
            m.groupId = c.getString(c.getColumnIndexOrThrow("gid"));
            m.text = c.getString(c.getColumnIndexOrThrow("text"));
            m.ts = c.getLong(c.getColumnIndexOrThrow("ts"));
            m.mine = c.getInt(c.getColumnIndexOrThrow("mine")) == 1;
            m.read = c.getInt(c.getColumnIndexOrThrow("read")) == 1;
            m.enc = c.getInt(c.getColumnIndexOrThrow("enc")) == 1;
            m.status = c.getInt(c.getColumnIndexOrThrow("status"));
            m.kind = c.getString(c.getColumnIndexOrThrow("kind"));
            m.fileUrl = c.getString(c.getColumnIndexOrThrow("file_url"));
            m.fileName = c.getString(c.getColumnIndexOrThrow("file_name"));
            m.mime = c.getString(c.getColumnIndexOrThrow("mime"));
            m.recalled = c.getInt(c.getColumnIndexOrThrow("recalled")) == 1;
            m.kind = c.getString(c.getColumnIndexOrThrow("kind"));
            m.replyToText = c.getString(c.getColumnIndexOrThrow("reply_text"));
            m.voiceDur = c.getInt(c.getColumnIndexOrThrow("voice_dur"));
            m.localPath = c.getString(c.getColumnIndexOrThrow("local_path"));
            m.reactions = c.getString(c.getColumnIndexOrThrow("reactions"));
            m.ttl = c.getLong(c.getColumnIndexOrThrow("ttl"));
            m.burnAt = c.getLong(c.getColumnIndexOrThrow("burn_at"));
        }
        c.close();
        db.close();
        return m;
    }

    /** 本地出现过的所有会话键（含非联系人发来的消息）。 */
    public List<String> distinctConvs() {
        List<String> out = new ArrayList<>();
        SQLiteDatabase db = getReadableDatabase();
        Cursor c = db.rawQuery("SELECT DISTINCT conv FROM msgs", null);
        while (c.moveToNext()) out.add(c.getString(0));
        c.close();
        db.close();
        return out;
    }

    public void deleteMsg(String id) {
        SQLiteDatabase db = getWritableDatabase();
        db.delete("msgs", "id=?", new String[]{id});
        db.close();
    }

    public void markReadById(String id) {
        SQLiteDatabase db = getWritableDatabase();
        ContentValues cv = new ContentValues();
        cv.put("read", 1);
        db.update("msgs", cv, "id=?", new String[]{id});
        db.close();
    }

    /** 标记消息为已撤回（保留行，文本置空，列表渲染为「撤回」灰条）。 */
    public void markRecalled(String id) {
        SQLiteDatabase db = getWritableDatabase();
        ContentValues cv = new ContentValues();
        cv.put("recalled", 1);
        cv.put("text", "");
        cv.put("file_url", "");
        cv.put("file_name", "");
        cv.put("mime", "");
        cv.put("file_size", 0);
        db.update("msgs", cv, "id=?", new String[]{id});
        db.close();
    }

    /** 持久化阅后即焚到期时间。 */
    public void markBurnAt(String id, long burnAt) {
        SQLiteDatabase db = getWritableDatabase();
        ContentValues cv = new ContentValues();
        cv.put("burn_at", burnAt);
        db.update("msgs", cv, "id=?", new String[]{id});
        db.close();
    }

    /** 更新我方消息的发送状态（0 发送中 / 1 已送达 / 2 已读）。 */
    public void markStatus(String id, int status) {
        SQLiteDatabase db = getWritableDatabase();
        ContentValues cv = new ContentValues();
        cv.put("status", status);
        db.update("msgs", cv, "id=?", new String[]{id});
        db.close();
    }

    /** 更新消息的表情回应（JSON）。 */
    public void markReactions(String id, String json) {
        SQLiteDatabase db = getWritableDatabase();
        ContentValues cv = new ContentValues();
        cv.put("reactions", json != null ? json : "");
        db.update("msgs", cv, "id=?", new String[]{id});
        db.close();
    }

    /** 标记转发来源（v1.14.0：转发后落盘，气泡显示「↪ 转发自 X」）。 */
    public void markForwarded(String id, String from) {
        SQLiteDatabase db = getWritableDatabase();
        ContentValues cv = new ContentValues();
        cv.put("forwarded", 1);
        cv.put("forward_from", from != null ? from : "");
        db.update("msgs", cv, "id=?", new String[]{id});
        db.close();
    }

    public List<User> getPeers() {
        List<User> out = new ArrayList<>();
        SQLiteDatabase db = getReadableDatabase();
        Cursor c = db.query("peers", null, null, null, null, null, "name COLLATE NOCASE ASC");
        while (c.moveToNext()) {
            User u = new User(c.getString(c.getColumnIndexOrThrow("pin")),
                    c.getString(c.getColumnIndexOrThrow("name")));
            u.color = c.getString(c.getColumnIndexOrThrow("color"));
            u.online = c.getInt(c.getColumnIndexOrThrow("online")) == 1;
            out.add(u);
        }
        c.close();
        db.close();
        return out;
    }

    public String getDraft(String key) {
        String r = "";
        SQLiteDatabase db = getReadableDatabase();
        Cursor c = db.query("drafts", new String[]{"text"}, "key=?", new String[]{key}, null, null, null);
        if (c.moveToFirst()) r = c.getString(0);
        c.close();
        db.close();
        return r;
    }

    public void setDraft(String key, String text) {
        SQLiteDatabase db = getWritableDatabase();
        ContentValues cv = new ContentValues();
        cv.put("key", key);
        cv.put("text", text != null ? text : "");
        db.insertWithOnConflict("drafts", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
        db.close();
    }

    public void clearDraft(String key) {
        SQLiteDatabase db = getWritableDatabase();
        db.delete("drafts", "key=?", new String[]{key});
        db.close();
    }

    /** 会话是否置顶。 */
    public boolean isPinned(String key) {
        boolean r = false;
        SQLiteDatabase db = getReadableDatabase();
        Cursor c = db.query("pinned", new String[]{"pinned"}, "key=?", new String[]{key}, null, null, null);
        if (c.moveToFirst()) r = c.getInt(0) == 1;
        c.close();
        db.close();
        return r;
    }

    /** 设置/取消置顶。 */
    public void setPinned(String key, boolean pinned) {
        SQLiteDatabase db = getWritableDatabase();
        ContentValues cv = new ContentValues();
        cv.put("key", key);
        cv.put("pinned", pinned ? 1 : 0);
        db.insertWithOnConflict("pinned", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
        db.close();
    }

    /** 会话是否免打扰。 */
    public boolean isMuted(String key) {
        boolean r = false;
        SQLiteDatabase db = getReadableDatabase();
        Cursor c = db.query("muted", new String[]{"muted"}, "key=?", new String[]{key}, null, null, null);
        if (c.moveToFirst()) r = c.getInt(0) == 1;
        c.close();
        db.close();
        return r;
    }

    /** 设置/取消免打扰。 */
    public void setMuted(String key, boolean muted) {
        SQLiteDatabase db = getWritableDatabase();
        ContentValues cv = new ContentValues();
        cv.put("key", key);
        cv.put("muted", muted ? 1 : 0);
        db.insertWithOnConflict("muted", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
        db.close();
    }

    /** 删除某个会话的全部消息（用于长按删除会话）。 */
    public void deleteConversation(String key) {
        SQLiteDatabase db = getWritableDatabase();
        db.delete("msgs", "conv=?", new String[]{key});
        db.delete("drafts", "key=?", new String[]{key});
        db.delete("pinned", "key=?", new String[]{key});
        db.delete("muted", "key=?", new String[]{key});
        db.close();
    }
}
