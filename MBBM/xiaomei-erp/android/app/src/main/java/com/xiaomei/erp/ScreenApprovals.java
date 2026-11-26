package com.xiaomei.erp;

import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;

/**
 * 单据审批 · 审批待办 / 通过 / 驳回 / 审批记录（v3.107）
 *
 * 后端 v3.76（迁移 037）已完整提供单据审批流，Web 端有独立「单据审批」屏，手机端此前
 * 只能看单据状态、无法审批。本屏补齐柜台/店长最高频的动作：
 *
 *   GET  /api/approvals?status=&pageSize=      审批列表（pending / approved / rejected / 空=全部）
 *   POST /api/approvals/review                 { id, approve, note, operator_name } 通过 / 驳回
 *   GET  /api/approvals/logs?ref_type=&ref_id= 随单审批记录（提交 / 通过 / 驳回）
 *
 * 字段口径与 Web 完全一致（web/index.html renderApprovals / openApprovalDetail）：
 *   每行 flow：{ id, ref_type, ref_id, status, submitter_name, submitted_at,
 *              reviewer_name, reviewed_at, review_note, doc:{ code, total, status, party_name } }
 *   ref_type：sale 销售单 / purchase 采购单 / transfer 调拨单 / stocktake 盘点单
 *   status  ：pending 待审批 / approved 已通过 / rejected 已驳回
 *
 * 审批权限（与后端一致）：仅 owner / admin 可审。
 * 🔴 后端三处门禁写的是 `role !== 'owner' && !== 'admin' && !== 'editor'`，但 schema 里成员角色
 * 只有 owner|admin|operator|viewer —— `editor` 这个键根本不存在，是死条件，实际等价于「仅前两者」。
 * 端上判断与后端逐字保持一致（含无效的 editor），行为完全对齐；文案只说真实能力，不写「店长」。
 * 其余角色只能查看列表与记录，界面上不出现通过 / 驳回按钮（后端也会 403 兜底）。
 *
 * 范围切割：本屏只做「列表 + 审 / 驳 + 记录」这条高频链路；提交审批发生在开单页，
 * 驳回原因必填（与 Web reviewApprovalFlow 一致），提交后立即刷新列表。
 */
public class ScreenApprovals {

    private final MainActivity h;
    private final Kit k;
    private final XTheme th;

    private FrameLayout hostBox;
    private LinearLayout rootCol;
    private LinearLayout listBox;
    private boolean loading = false;

    /** 默认落在「待审批」，与柜台第一诉求一致（Web 默认 apprQ='pending'） */
    private String statusFilter = "pending";
    private final List<JSONObject> items = new ArrayList<>();

    public static View build(MainActivity h, Object arg) {
        return new ScreenApprovals(h).assemble();
    }

    private ScreenApprovals(MainActivity h) {
        this.h = h;
        this.k = h.k;
        this.th = h.th;
    }

    private View assemble() {
        hostBox = new FrameLayout(h);
        rootCol = k.page();
        rootCol.addView(buildTopBar());
        listBox = k.col();
        rootCol.addView(listBox);
        hostBox.addView(k.scroll(rootCol), new ViewGroup.LayoutParams(-1, -1));
        h.setRefresh(this::load);
        load();
        return hostBox;
    }

    // ============ 顶部：说明 + 刷新 + 状态筛选（构建一次，不重建） ============

    private View buildTopBar() {
        LinearLayout box = k.col();
        LinearLayout top = k.row();
        top.setGravity(Gravity.CENTER_VERTICAL);
        top.setPadding(0, k.dp(2), 0, k.dp(6));
        top.addView(k.txt("采购 / 销售 / 调拨 / 盘点单据审批", Kit.T_CAP, th.DIM),
            new LinearLayout.LayoutParams(0, -2, 1f));
        top.addView(k.textBtn("刷新", th.ACC, this::load));
        box.addView(top);

        box.addView(chipGroup(
            new String[]{"待审批", "已通过", "已驳回", "全部"},
            new String[]{"pending", "approved", "rejected", ""},
            statusFilter,
            v -> { statusFilter = v; load(); }), k.full(8));
        return box;
    }

    private LinearLayout chipGroup(String[] labels, String[] values, String current, Consumer<String> onPick) {
        final LinearLayout row = k.row();
        final List<TextView> chips = new ArrayList<>();
        for (int i = 0; i < labels.length; i++) {
            final int idx = i;
            final boolean on = values[i].equals(current);
            final TextView chip = k.chip(labels[i], on, () -> {
                for (int j = 0; j < chips.size(); j++) {
                    boolean on2 = (j == idx);
                    TextView t = chips.get(j);
                    t.setBackground(on2 ? k.solid(th.ACC, Kit.R_PILL)
                        : k.roundStroke(Kit.R_PILL, th.PANEL2, th.hairline(), 1f));
                    t.setTextColor(on2 ? k.onAccent() : th.SUB);
                }
                onPick.accept(values[idx]);
            });
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-2, -2);
            lp.rightMargin = k.dp(8);
            row.addView(chip, lp);
            chips.add(chip);
        }
        return row;
    }

    // ============ 列表数据 ============

    private void load() {
        if (loading) return;
        loading = true;
        h.bg(() -> {
            JSONObject data = null;
            Exception err = null;
            try {
                StringBuilder path = new StringBuilder("/api/approvals?pageSize=100");
                if (!statusFilter.isEmpty()) path.append("&status=").append(statusFilter);
                data = Api.get(h, path.toString());
            } catch (Exception e) { err = e; }
            final JSONObject d2 = data;
            final Exception e2 = err;
            h.ui(() -> {
                loading = false;
                renderList(d2, e2);
                h.doneRefresh();
            });
        });
    }

    private void renderList(JSONObject data, Exception err) {
        items.clear();
        if (data != null) {
            JSONArray rows = data.optJSONArray("rows");
            for (int i = 0; rows != null && i < rows.length(); i++) {
                JSONObject f = rows.optJSONObject(i);
                if (f != null) items.add(f);
            }
        }
        listBox.removeAllViews();

        if (data == null) {
            listBox.addView(k.emptyState(Ico.ALERT, "审批列表加载失败",
                err instanceof Api.ApiException ? err.getMessage() : "请检查网络后下拉重试",
                "重新加载", this::load), k.full(10));
            return;
        }
        if (items.isEmpty()) {
            boolean pending = "pending".equals(statusFilter);
            listBox.addView(k.emptyState(Ico.CHECK_C,
                pending ? "没有待审批单据" : "暂无审批记录",
                pending ? "柜台提交审批的单据会出现在这里，下拉可刷新。"
                        : "换个筛选条件，或下拉刷新试试。",
                null, null), k.full(10));
            return;
        }

        listBox.addView(k.txt("共 " + items.size() + " 条", Kit.T_CAP, th.DIM), k.fullTop(2));
        // 无审批权限时明确说明，避免「看不到按钮以为坏了」
        if (!canReview() && "pending".equals(statusFilter)) {
            listBox.addView(k.txt("当前角色（" + MainActivity.roleLabel(h.activeRole)
                    + "）无审批权限，仅所有者 / 管理员可审批。",
                Kit.T_MICRO, th.DIM), k.fullTop(2));
        }
        for (int i = 0; i < items.size(); i++) {
            listBox.addView(apprRow(items.get(i)), k.full(10));
        }
    }

    // ============ 单条审批卡片 ============

    private View apprRow(final JSONObject f) {
        final long flowId = f.optLong("id");
        final String refType = f.optString("ref_type", "");
        final String status = f.optString("status", "pending");
        final JSONObject doc = f.optJSONObject("doc");
        final double total = doc != null ? doc.optDouble("total", 0) : 0;
        final long submittedAt = f.optLong("submitted_at", 0);

        LinearLayout card = k.card();
        LinearLayout r = k.row();
        r.setGravity(Gravity.CENTER_VERTICAL);

        IconView ic = new IconView(h, refIcon(refType), th.ACC, k.dp(18), 1.1f);
        LinearLayout.LayoutParams ip = new LinearLayout.LayoutParams(k.dp(18), k.dp(18));
        ip.rightMargin = k.dp(10);
        r.addView(ic, ip);

        LinearLayout mid = k.col();
        LinearLayout.LayoutParams mp = new LinearLayout.LayoutParams(0, -2, 1f);

        LinearLayout nm = k.row();
        nm.setGravity(Gravity.CENTER_VERTICAL);
        TextView title = k.strong(refTitle(refType) + " " + docCode(f), Kit.T_BODY, th.TXT);
        title.setSingleLine(true);
        title.setEllipsize(android.text.TextUtils.TruncateAt.END);
        nm.addView(title, new LinearLayout.LayoutParams(0, -2, 1f));
        nm.addView(k.tag(statusLabel(status), statusColor(status)));
        mid.addView(nm);

        String party = doc != null ? doc.optString("party_name", "") : "";
        String submitter = f.optString("submitter_name", "");
        TextView subTv = k.txt((party.isEmpty() ? "—" : party) + " · " + (submitter.isEmpty() ? "—" : submitter),
            Kit.T_CAP, th.SUB);
        subTv.setSingleLine(true);
        subTv.setEllipsize(android.text.TextUtils.TruncateAt.END);
        mid.addView(subTv, k.fullTop(3));

        if (submittedAt > 0) {
            String when = k.ago(submittedAt);
            if (when != null && !when.isEmpty()) {
                mid.addView(k.txt(when, Kit.T_MICRO, th.DIM), k.fullTop(1));
            }
        }
        r.addView(mid, mp);

        if (total > 0) r.addView(k.num(k.money(total), Kit.T_SM, th.TXT, true));
        card.addView(r);

        String note = f.optString("review_note", "");
        if ("rejected".equals(status) && !note.isEmpty()) {
            TextView nv = k.txt("驳回：" + note, Kit.T_MICRO, th.DANGER);
            nv.setPadding(0, k.dp(6), 0, 0);
            card.addView(nv);
        }

        if ("pending".equals(status) && canReview()) {
            LinearLayout acts = k.row();
            acts.setPadding(0, k.dp(10), 0, 0);
            TextView ok = k.primaryBtn("通过", () -> doReview(flowId, true, ""));
            TextView no = k.ghostBtn("驳回", () -> openReject(flowId));
            no.setTextColor(th.DANGER);
            LinearLayout.LayoutParams okp = new LinearLayout.LayoutParams(0, -2, 1f);
            okp.rightMargin = k.dp(8);
            acts.addView(ok, okp);
            acts.addView(no, new LinearLayout.LayoutParams(0, -2, 1f));
            card.addView(acts);
        }

        k.tap(card, Kit.R_CARD, () -> openDetail(f));
        return card;
    }

    // ============ 审批详情（含审批记录） ============

    private void openDetail(final JSONObject f) {
        final String refType = f.optString("ref_type", "");
        final long refId = f.optLong("ref_id", 0);
        final String sheetTitle = "审批详情 · " + refTitle(refType) + " " + docCode(f);

        LinearLayout wrap = k.col();
        wrap.addView(k.loadingRow("加载审批记录…"));
        h.showSheet(sheetTitle, null, wrap);

        h.bg(() -> {
            JSONArray logs = null;
            Exception err = null;
            try {
                String path = "/api/approvals/logs?ref_type="
                    + java.net.URLEncoder.encode(refType, "UTF-8") + "&ref_id=" + refId;
                JSONObject o = Api.get(h, path);
                logs = o.optJSONArray("rows");
            } catch (Exception e) { err = e; }
            final JSONArray lg = logs;
            final Exception ee = err;
            h.ui(() -> {
                if (h.overlay().getVisibility() != View.VISIBLE) return;
                h.showSheet(sheetTitle, null, buildDetail(f, lg, ee));
            });
        });
    }

    private View buildDetail(JSONObject f, JSONArray logs, Exception err) {
        LinearLayout c = k.col();
        final String status = f.optString("status", "pending");
        final JSONObject doc = f.optJSONObject("doc");
        final double total = doc != null ? doc.optDouble("total", 0) : 0;
        final long submittedAt = f.optLong("submitted_at", 0);

        LinearLayout info = k.card();
        LinearLayout stRow = k.row();
        stRow.setGravity(Gravity.CENTER_VERTICAL);
        stRow.addView(k.txt("状态", Kit.T_SM, th.DIM), new LinearLayout.LayoutParams(0, -2, 1f));
        stRow.addView(k.tag(statusLabel(status), statusColor(status)));
        info.addView(stRow);
        info.addView(k.kvRow("单据", refTitle(f.optString("ref_type", "")) + " " + docCode(f)));
        info.addView(k.kvRow("客户 / 仓库", partyOf(f)));
        info.addView(k.kvRow("金额", k.money(total)));
        info.addView(k.kvRow("提交人", emptyDash(f.optString("submitter_name", ""))));
        info.addView(k.kvRow("提交时间", submittedAt > 0 ? k.ago(submittedAt) : "—"));
        String note = f.optString("review_note", "");
        if (!note.isEmpty()) info.addView(k.kvRow("审批意见", note));
        c.addView(info, k.full(10));

        c.addView(k.sectionHeader("审批记录", null, null));
        LinearLayout logCard = k.card();
        if (err != null) {
            logCard.addView(k.txt("审批记录加载失败：" + emptyDash(err.getMessage()), Kit.T_CAP, th.DANGER));
        } else if (logs == null || logs.length() == 0) {
            logCard.addView(k.txt("暂无审批记录", Kit.T_CAP, th.DIM));
        } else {
            for (int i = 0; i < logs.length(); i++) {
                JSONObject l = logs.optJSONObject(i);
                if (l == null) continue;
                if (i > 0) logCard.addView(k.divider(), k.fullTop(8));
                String action = l.optString("action", "");
                LinearLayout lr = k.row();
                lr.setGravity(Gravity.CENTER_VERTICAL);
                lr.addView(k.tag(actionLabel(action), actionColor(action)));
                TextView who = k.txt(emptyDash(l.optString("operator_name", "")), Kit.T_SM, th.TXT);
                LinearLayout.LayoutParams wp = new LinearLayout.LayoutParams(0, -2, 1f);
                wp.leftMargin = k.dp(8);
                lr.addView(who, wp);
                long at = l.optLong("created_at", 0);
                lr.addView(k.txt(at > 0 ? k.ago(at) : "", Kit.T_MICRO, th.DIM));
                logCard.addView(lr);
                String ln = l.optString("note", "");
                if (!ln.isEmpty()) logCard.addView(k.txt(ln, Kit.T_MICRO, th.SUB), k.fullTop(3));
            }
        }
        c.addView(logCard);

        if ("pending".equals(status) && canReview()) {
            final long flowId = f.optLong("id");
            LinearLayout acts = k.row();
            acts.setPadding(0, k.dp(14), 0, 0);
            TextView ok = k.primaryBtn("通过", () -> doReview(flowId, true, ""));
            TextView no = k.ghostBtn("驳回", () -> openReject(flowId));
            no.setTextColor(th.DANGER);
            LinearLayout.LayoutParams okp = new LinearLayout.LayoutParams(0, -2, 1f);
            okp.rightMargin = k.dp(8);
            acts.addView(ok, okp);
            acts.addView(no, new LinearLayout.LayoutParams(0, -2, 1f));
            c.addView(acts);
        }
        return c;
    }

    // ============ 通过 / 驳回 ============

    private void openReject(final long flowId) {
        LinearLayout c = k.col();
        c.addView(k.txt("驳回后单据退回提交人，原因会随单据展示。", Kit.T_CAP, th.DIM), k.full(10));
        final EditText reason = k.field("请输入驳回原因（必填）");
        c.addView(reason, k.full(10));
        c.addView(k.primaryBtn("确认驳回", () -> {
            String note = reason.getText().toString().trim();
            if (note.isEmpty()) { h.toast("驳回必须填写原因"); return; }
            doReview(flowId, false, note);
        }), k.fullTop(4));
        c.addView(k.ghostBtn("取消", h::hideSheet), k.fullTop(8));
        h.showSheet("驳回审批", null, c);
    }

    /**
     * 提交审批结果。后端 reviewApproval 仅 pending 可审、仅 owner/admin/editor 可审，
     * 业务失败一律 400 + 中文（wr 统一出口），客户端只看 HTTP 状态即可，不会出现「假成功」。
     */
    private void doReview(final long flowId, final boolean approve, final String note) {
        h.bg(() -> {
            Exception err = null;
            try {
                JSONObject body = new JSONObject();
                body.put("id", flowId);
                body.put("approve", approve);
                body.put("note", note == null ? "" : note);
                body.put("operator_name", h.userEmail == null ? "" : h.userEmail);
                Api.post(h, "/api/approvals/review", body);
            } catch (Exception e) { err = e; }
            final Exception ee = err;
            h.ui(() -> {
                if (ee != null) { h.toastErr(ee); return; }
                h.toast(approve ? "已通过" : "已驳回");
                h.hideSheet();
                load();
            });
        });
    }

    // ============ 口径与工具 ============

    /** 与后端 / Web 的审批权限逐字一致：所有者 / 管理员可审（后端还带一个永不成立的 editor 条件） */
    private boolean canReview() {
        String r = h.activeRole;
        return "owner".equals(r) || "admin".equals(r) || "editor".equals(r);
    }

    private static String refTitle(String t) {
        if ("purchase".equals(t)) return "采购单";
        if ("transfer".equals(t)) return "调拨单";
        if ("stocktake".equals(t)) return "盘点单";
        if ("sale".equals(t)) return "销售单";
        return "单据";
    }

    private static String refIcon(String t) {
        if ("purchase".equals(t)) return Ico.TRUCK;
        if ("transfer".equals(t)) return Ico.RETURN;
        if ("stocktake".equals(t)) return Ico.CHECK_C;
        return Ico.CART;
    }

    private static String statusLabel(String s) {
        if ("approved".equals(s)) return "已通过";
        if ("rejected".equals(s)) return "已驳回";
        return "待审批";
    }

    private int statusColor(String s) {
        if ("approved".equals(s)) return th.GREEN;
        if ("rejected".equals(s)) return th.DANGER;
        return th.WARN;
    }

    private static String actionLabel(String a) {
        if ("approve".equals(a)) return "通过";
        if ("reject".equals(a)) return "驳回";
        if ("submit".equals(a)) return "提交";
        return a;
    }

    private int actionColor(String a) {
        if ("approve".equals(a)) return th.GREEN;
        if ("reject".equals(a)) return th.DANGER;
        return th.BLUE;
    }

    private static String docCode(JSONObject f) {
        JSONObject doc = f.optJSONObject("doc");
        String code = doc != null ? doc.optString("code", "") : "";
        if (code == null || code.isEmpty()) code = "#" + f.optLong("ref_id", 0);
        return code;
    }

    private static String partyOf(JSONObject f) {
        JSONObject doc = f.optJSONObject("doc");
        String p = doc != null ? doc.optString("party_name", "") : "";
        return (p == null || p.isEmpty()) ? "—" : p;
    }

    private static String emptyDash(String s) {
        return (s == null || s.isEmpty()) ? "—" : s;
    }
}
