package com.xiaomei.erp;

import android.view.View;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * 小莓ERP —— 离线单据列表页（v1.15.0）
 *
 * 展示本地 SQLite 中的离线单据（pending=待同步 / synced=已同步）；
 * 支持手动同步全部（复用后端 POST 接口）、单条删除；
 * 顶栏状态区显示 在线/离线 与待同步数量。
 */
public final class ScreenOffline {

    public static View build(final MainActivity h) {
        final XTheme th = h.th; final Kit k = h.k;
        final OfflineDb db = OfflineDb.get(h);

        final LinearLayout col = k.page();
        col.setPadding(k.dp(16), k.dp(12), k.dp(16), k.dp(14));

        // ==================== 状态条 ====================
        final boolean online = h.isOnline();
        final int pending = db.pendingCount();
        LinearLayout statusCard = k.card();
        TextView st = k.txt((online ? "● 在线" : "● 离线") + " · 待同步 " + pending + " 单", Kit.T_BODY, online ? th.OK : th.WARN);
        statusCard.addView(st, k.full(4));
        if (pending > 0) {
            statusCard.addView(k.primaryBtn("立即同步全部", () -> syncAll(h, db)), k.full(4));
        }
        col.addView(statusCard, k.full(12));

        // ==================== 同步说明 ====================
        col.addView(k.txt("断网时创建的单据自动存到本机；恢复联网后可在本页或开单页手动同步，自动同步在登录/联网时触发。", Kit.T_CAP, th.DIM), k.full(10));

        // ==================== 单据列表 ====================
        col.addView(k.sectionHeader("离线单据", "含待同步标记，可手动同步/删除", null));
        LinearLayout card = k.card();
        card.setPadding(k.dp(4), k.dp(2), k.dp(4), k.dp(2));
        final LinearLayout listBox = k.col();
        card.addView(listBox);
        col.addView(card, k.full(12));

        h.setRefresh(() -> { renderList(h, db, listBox); h.doneRefresh(); });
        h.bg(() -> h.ui(() -> renderList(h, db, listBox)));
        return k.scroll(col);
    }

    private static void renderList(final MainActivity h, final OfflineDb db, final LinearLayout box) {
        final XTheme th = h.th; final Kit k = h.k;
        box.removeAllViews();
        List<JSONObject> list = db.allOrders();
        if (list.isEmpty()) {
            box.addView(k.emptyState(Ico.RECEIPT, "暂无离线单据", "断网开单后，单据会出现在这里。", null, null));
            return;
        }
        for (JSONObject o : list) {
            final long id = o.optLong("id", -1);
            final String status = o.optString("status");
            String typeName = typeName(o.optString("order_type"));
            String sub = typeName + " · " + o.optString("created_at");
            if (!"synced".equals(status)) {
                String err = o.optString("error", "");
                sub += " · " + (err.isEmpty() ? "待同步" : "失败:" + err);
            } else {
                String sno = o.optString("server_no", "");
                sub += " · 已同步" + (sno.isEmpty() ? "" : "(" + sno + ")");
            }
            box.addView(k.listRow(
                "synced".equals(status) ? Ico.CHECK_C : Ico.CLOCK,
                "synced".equals(status) ? th.OK : th.WARN,
                o.optString("order_no"), sub,
                "synced".equals(status) ? "已同步" : "待同步",
                () -> confirmDelete(h, db, id, o.optString("order_no"))));
            box.addView(k.divider());
        }
    }

    private static void confirmDelete(final MainActivity h, final OfflineDb db, final long id, final String no) {
        final XTheme th = h.th; final Kit k = h.k;
        LinearLayout c = k.col();
        LinearLayout card = k.card();
        card.addView(k.kvRow("单号", no));
        card.addView(k.kvRow("操作", "删除后不可恢复"));
        c.addView(card, k.full(12));
        c.addView(k.primaryBtn("确认删除", () -> {
            h.hideSheet();
            db.deleteOrder(id);
            h.toast("已删除 " + no);
            h.bg(() -> h.ui(() -> h.render()));
        }), k.full(0));
        h.showSheet("删除离线单据", "确定删除该离线单据吗？", c);
    }

    /** 手动同步全部 pending 单据（复用后端 POST 接口） */
    private static void syncAll(final MainActivity h, final OfflineDb db) {
        final int cnt = db.pendingCount();
        if (cnt == 0) { h.toast("没有待同步单据"); return; }
        if (!h.isOnline()) { h.toast("当前离线，无法同步"); return; }
        h.toast("开始同步 " + cnt + " 单…");
        h.bg(() -> {
            int ok = 0, fail = 0;
            for (JSONObject o : db.pendingOrders()) {
                long id = o.optLong("id", -1);
                try {
                    JSONObject payload = o.optJSONObject("payload");
                    JSONObject body = payload == null ? null : payload.optJSONObject("body");
                    if (body == null) { db.markFailed(id, "无body"); fail++; continue; }
                    JSONObject r = Api.post(h, "/api/sales", body);
                    String sid = r.optString("id", "");
                    if (!sid.isEmpty()) {
                        try { Api.postNoBody(h, "/api/sales/" + sid + "/confirm"); } catch (Exception ignore) { }
                        db.markSynced(id, sid);
                        ok++;
                    } else {
                        db.markSynced(id, "");
                        ok++;
                    }
                } catch (Exception e) {
                    db.markFailed(id, e.getMessage());
                    fail++;
                }
            }
            final int okf = ok, fl = fail;
            h.ui(() -> {
                h.toast("同步完成：成功 " + okf + "，失败 " + fl);
                h.render();
            });
        });
    }

    private static String typeName(String t) {
        if ("purchase".equals(t)) return "采购单";
        if ("receipt".equals(t)) return "收款单";
        if ("payment".equals(t)) return "付款单";
        return "销售单";
    }
}
