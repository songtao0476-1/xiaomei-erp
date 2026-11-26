package com.xiaomei.erp;

import android.text.InputType;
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

/**
 * 售后工单 · 状态流水线 + 详情推进 + 收款
 *
 * 与同类产品的差别：
 *   · 首页直接给出「待修 → 维修中 → 待结算 → 已完工」四段流水线的实时张数，点段即筛选；
 *   · 详情用可视化状态步进器表示进度，而不是一行灰色小字；
 *   · 领料开工、完工结算、收款、撤单都在同一屏完成，不用来回跳。
 */
public class ScreenService {

    private static final String[] ST_KEYS = {"open", "progress", "settle", "done"};
    private static final String[] ST_LABELS = {"待修", "维修中", "待结算", "已完工"};

    private final MainActivity h;
    private final Kit k;
    private final XTheme th;

    private FrameLayout host;
    private LinearLayout body;         // 当前子屏容器

    private String filter = "";        // "" 全部
    private int page = 1;
    private String q = "";

    // 新建表单草稿
    private long fWhId = 0; private String fWhName = "";
    private long fCustId = 0; private String fCustName = "";
    private long fMachId = 0; private String fMachLabel = "";
    private final List<JSONObject> fLines = new ArrayList<>();
    private String fFault = "", fNote = "";
    private double fLabor = 0;

    // 详情
    private JSONObject detail;
    private JSONArray payRows;

    public static View build(MainActivity h, Object arg) {
        ScreenService s = new ScreenService(h);
        if (arg instanceof Integer && (Integer) arg == 2) s.showForm();
        else s.showList();
        return s.host;
    }

    private ScreenService(MainActivity host) {
        h = host; k = host.k; th = host.th;
        this.host = new FrameLayout(host);
    }

    // ============================================================
    //  列表
    // ============================================================

    private void showList() {
        h.setRefresh(() -> loadList(true));
        body = k.page();
        body.setPadding(k.dp(16), k.dp(12), k.dp(16), k.dp(96));
        swap(body);
        loadList(true);
    }

    private void swap(View v) {
        host.removeAllViews();
        host.addView(v, new ViewGroup.LayoutParams(-1, -1));
    }

    private void loadList(final boolean reset) {
        final int reqPage = reset ? 1 : page;
        if (reset) page = 1;

        // 骨架
        if (body != null && body.getChildCount() == 0) {
            body.addView(k.skeletonCard(), k.full(12));
            body.addView(k.skeletonCard(), k.full(0));
        }

        h.bg(() -> {
            JSONObject listRes = null, cOpen = null, cProg = null, cSettle = null, cDone = null;
            String err = null;
            try {
                String base = "page=" + reqPage + (filter.isEmpty() ? "" : "&status=" + filter)
                    + (q.isEmpty() ? "" : "&q=" + android.net.Uri.encode(q));
                listRes = Api.get(h, "/api/service-orders?" + base);
                if (reset) {
                    cOpen = Api.get(h, "/api/service-orders?status=open&page=1");
                    cProg = Api.get(h, "/api/service-orders?status=progress&page=1");
                    cSettle = Api.get(h, "/api/service-orders?status=settle&page=1");
                    cDone = Api.get(h, "/api/service-orders?status=done&page=1");
                }
            } catch (Exception e) { err = e.getMessage(); }
            final JSONObject lr = listRes, o1 = cOpen, o2 = cProg, o3 = cSettle, o4 = cDone;
            final String ee = err;
            h.ui(() -> {
                if (ee != null) {
                    renderListError(ee);
                    h.doneRefresh();
                    return;
                }
                int[] counts = null;
                if (o1 != null) {
                    counts = new int[]{
                        o1.optInt("total", 0), o2 == null ? 0 : o2.optInt("total", 0),
                        o3 == null ? 0 : o3.optInt("total", 0), o4 == null ? 0 : o4.optInt("total", 0)
                    };
                    pipelineCounts = counts;
                }
                renderList(lr, reset);
                h.doneRefresh();
            });
        });
    }

    private int[] pipelineCounts = new int[]{0, 0, 0, 0};

    private void renderListError(String msg) {
        body = k.page();
        body.addView(k.emptyState(Ico.ALERT, "工单加载失败", msg, "重新加载", () -> showList()));
        swap(k.scroll(body));
    }

    private void renderList(JSONObject res, boolean reset) {
        JSONArray rows = res == null ? null : res.optJSONArray("rows");
        int total = res == null ? 0 : res.optInt("total", 0);

        if (!reset && listBody != null && rowBox != null) {
            // 追加模式：只把新行加进 rowBox
            appendRows(rows);
            int per = 20;
            page = Math.min(page, Math.max(1, (int) Math.ceil(total / (double) per)));
            renderMore(total);
            return;
        }

        body = k.page();
        body.setPadding(k.dp(16), k.dp(12), k.dp(16), k.dp(96));

        // —— 标题 + 新建 ——
        LinearLayout head = k.row();
        LinearLayout hl = k.col();
        hl.addView(k.h1("售后工单"));
        hl.addView(k.txt(h.activeWsName + " · 领料开工 → 完工结算 → 收款", Kit.T_MICRO, th.DIM), k.fullTop(4));
        head.addView(hl, new LinearLayout.LayoutParams(0, -2, 1f));
        View nb = k.iconBtn("新建", Ico.PLUS, this::showForm);
        head.addView(nb);
        body.addView(head, k.full(14));

        // —— 状态流水线（点段即筛选）——
        LinearLayout pipe = k.row();
        for (int i = 0; i < 4; i++) {
            final String key = ST_KEYS[i];
            boolean sel = key.equals(filter);
            LinearLayout cell = k.col();
            cell.setGravity(Gravity.CENTER);
            cell.setPadding(k.dp(4), k.dp(12), k.dp(4), k.dp(11));
            cell.setBackground(sel ? k.round(16, th.accSoft()) : k.softBlock(th.LINE2, 16f));
            TextView num = k.num(String.valueOf(pipelineCounts[i]), 20f, stColor(key), true);
            cell.addView(num);
            cell.addView(k.txt(ST_LABELS[i], Kit.T_MICRO, sel ? th.ACC_HI : th.DIM), k.fullTop(3));
            k.tap(cell, 16f, () -> {
                filter = key.equals(filter) ? "" : key;
                page = 1;
                showList();
            });
            LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(0, -2, 1f);
            if (i > 0) cp.leftMargin = k.dp(6);
            pipe.addView(cell, cp);
        }
        body.addView(pipe, k.full(12));

        // —— 搜索 + 全部 ——
        LinearLayout bar = k.row();
        final EditText[] qRef = new EditText[1];
        LinearLayout sb = k.searchBox("搜工单号 / 客户 / 机号", new Kit.SimpleWatcher() {
            @Override public void afterTextChanged(android.text.Editable e) {
                String s = e.toString().trim();
                if (s.length() >= 2 || s.isEmpty()) { q = s; page = 1; showList(); }
            }
        });
        qRef[0] = (EditText) sb.getTag();
        bar.addView(sb, new LinearLayout.LayoutParams(0, -2, 1f));
        LinearLayout.LayoutParams ap = new LinearLayout.LayoutParams(-2, -2);
        ap.leftMargin = k.dp(9);
        bar.addView(k.chip("全部", filter.isEmpty(), () -> { filter = ""; page = 1; showList(); }), ap);
        body.addView(bar, k.full(12));

        if (rows == null || rows.length() == 0) {
            body.addView(k.emptyState(Ico.JOB,
                q.isEmpty() && filter.isEmpty() ? "还没有工单" : "没有匹配的工单",
                q.isEmpty() && filter.isEmpty()
                    ? "点右上「新建」登记进厂设备的维修 / 保养，开工时自动从领料网点扣件。"
                    : "换个条件再查查看。",
                q.isEmpty() && filter.isEmpty() ? "新建报修" : null,
                q.isEmpty() && filter.isEmpty() ? this::showForm : null));
            swap(k.scroll(body));
            return;
        }

        rowBox = k.col();
        body.addView(rowBox, k.full(0));
        footBox = k.col();
        body.addView(footBox, k.full(0));
        listBody = body;
        appendRows(rows);
        renderMore(total);
        swap(k.scroll(body));
    }

    private LinearLayout listBody, rowBox, footBox;

    private void appendRows(JSONArray rows) {
        if (rowBox == null || rows == null) return;
        for (int i = 0; i < rows.length(); i++) {
            JSONObject s = rows.optJSONObject(i);
            if (s == null) continue;
            rowBox.addView(jobCard(s), k.full(10));
        }
    }

    private void renderMore(int total) {
        if (footBox == null) return;
        footBox.removeAllViews();
        int per = 20;
        boolean more = rowBox != null && rowBox.getChildCount() < total;
        if (!more) {
            TextView end = k.txt("— 共 " + total + " 张 —", Kit.T_MICRO, th.DIM);
            end.setGravity(Gravity.CENTER);
            end.setPadding(0, k.dp(12), 0, 0);
            footBox.addView(end);
        } else {
            footBox.addView(k.ghostBtn("加载更多（还有 " + (total - rowBox.getChildCount()) + " 张）",
                () -> { page++; loadList(false); }), k.fullTop(6));
        }
    }

    private int stColor(String st) {
        if ("done".equals(st)) return th.OK;
        if ("progress".equals(st)) return th.AMBER;
        if ("settle".equals(st)) return th.ACC;
        if ("cancelled".equals(st)) return th.DIM;
        return th.WARN;
    }

    private static String stLabel(String s) {
        if ("open".equals(s)) return "待修";
        if ("progress".equals(s)) return "维修中";
        if ("settle".equals(s)) return "待结算";
        if ("done".equals(s)) return "已完工";
        if ("cancelled".equals(s)) return "已取消";
        return s == null ? "" : s;
    }

    private static String typeLabel(String s) {
        if ("maintain".equals(s)) return "保养";
        if ("warranty".equals(s)) return "索赔";
        if ("other".equals(s)) return "其他";
        return "维修";
    }

    private View jobCard(final JSONObject s) {
        final long id = s.optLong("id");
        String status = s.optString("status");
        double total = s.optDouble("total", 0), settle = s.optDouble("settle", 0);
        double due = Math.max(0, Math.round((total - settle) * 100) / 100.0);

        LinearLayout card = k.card();
        card.setPadding(k.dp(15), k.dp(14), k.dp(15), k.dp(13));

        LinearLayout top = k.row();
        TextView code = k.strong(s.optString("code", "#" + id), Kit.T_H3, th.TXT);
        top.addView(code, new LinearLayout.LayoutParams(0, -2, 1f));
        top.addView(k.tag(stLabel(status), stColor(status)));
        card.addView(top);

        String cust = s.optString("customer_name", "");
        String mchn = s.optString("machine_no", "");
        String who = (cust.isEmpty() ? "散客" : cust) + (mchn.isEmpty() ? "" : " · " + mchn);
        card.addView(k.txt(typeLabel(s.optString("stype")) + "　" + who, Kit.T_CAP, th.SUB), k.fullTop(6));

        String fault = s.optString("fault_desc", "");
        if (!fault.isEmpty()) {
            TextView f = k.txt(fault, Kit.T_SM, th.TXT);
            f.setMaxLines(2);
            f.setEllipsize(android.text.TextUtils.TruncateAt.END);
            f.setLineSpacing(k.dp(2), 1.2f);
            card.addView(f, k.fullTop(6));
        }

        LinearLayout meta = k.row();
        meta.setPadding(0, k.dp(9), 0, 0);
        meta.addView(IconView.badge(h, Ico.WAREHOUSE, th.DIM, XTheme.alpha(th.DIM, 0.12f), 22, 0.56f),
            new LinearLayout.LayoutParams(k.dp(22), k.dp(22)));
        TextView wh = k.txt(" " + s.optString("wh_name", "—"), Kit.T_MICRO, th.DIM);
        meta.addView(wh);
        meta.addView(new View(h), new LinearLayout.LayoutParams(0, 1, 1f));
        meta.addView(k.num("件 " + k.money(s.optDouble("parts_total")) + " + 工 " + k.money(s.optDouble("labor_fee")),
            Kit.T_MICRO, th.SUB, false));
        card.addView(meta);

        if (total > 0 && !"open".equals(status) && !"cancelled".equals(status)) {
            LinearLayout amt = k.row();
            amt.setPadding(0, k.dp(8), 0, 0);
            amt.addView(k.txt(due > 0.005 ? "欠款" : "已结清", Kit.T_MICRO, due > 0.005 ? th.DANGER : th.OK));
            amt.addView(new View(h), new LinearLayout.LayoutParams(0, 1, 1f));
            amt.addView(k.num(due > 0.005 ? k.money(due) : k.money(total), Kit.T_SM, due > 0.005 ? th.DANGER : th.OK, true));
            card.addView(amt);
        }

        k.tap(card, Kit.R_CARD, () -> openDetail(id));
        return card;
    }

    // ============================================================
    //  详情
    // ============================================================

    private void openDetail(final long id) {
        body = k.page();
        body.addView(k.skeletonCard(), k.full(12));
        swap(k.scroll(body));
        h.setRefresh(null);
        h.bg(() -> {
            JSONObject so = null;
            JSONArray pays = new JSONArray();
            String err = null;
            try {
                so = Api.get(h, "/api/service-orders/" + id);
                try {
                    JSONObject pd = Api.get(h, "/api/payments?dir=receive&order_id=" + id);
                    JSONArray raw = pd.optJSONArray("rows");
                    for (int i = 0; raw != null && i < raw.length(); i++) {
                        JSONObject r = raw.optJSONObject(i);
                        if (r != null && !r.optBoolean("voided", false) && "service".equals(r.optString("order_kind"))) pays.put(r);
                    }
                } catch (Exception ignore) { }
            } catch (Exception e) { err = e.getMessage(); }
            final JSONObject soF = so;
            final JSONArray payF = pays;
            final String ee = err;
            h.ui(() -> {
                if (ee != null || soF == null) {
                    LinearLayout c = k.page();
                    c.addView(k.emptyState(Ico.ALERT, "详情加载失败", ee == null ? "工单不存在" : ee,
                        "返回列表", this::showList));
                    swap(k.scroll(c));
                    return;
                }
                detail = soF;
                payRows = payF;
                renderDetail();
            });
        });
    }

    private void renderDetail() {
        final JSONObject so = detail;
        if (so == null) { showList(); return; }
        final long oid = so.optLong("id");
        final String status = so.optString("status");
        double total = so.optDouble("total", 0), settle = so.optDouble("settle", 0);
        final double due = Math.max(0, Math.round((total - settle) * 100) / 100.0);

        LinearLayout col = k.page();
        col.setPadding(k.dp(16), k.dp(12), k.dp(16), k.dp(30));

        // 返回 + 单号
        LinearLayout nav = k.row();
        LinearLayout nb = k.row();
        IconView bi = new IconView(h, Ico.CHEV_L, th.ACC_HI, k.dp(17), 1.2f);
        nb.addView(bi, new LinearLayout.LayoutParams(k.dp(17), k.dp(17)));
        nb.addView(k.strong("工单列表", Kit.T_SM, th.ACC_HI));
        k.tap(nb, Kit.R_CTRL, this::showList);
        nav.addView(nb, new LinearLayout.LayoutParams(0, -2, 1f));
        nav.addView(k.tag(stLabel(status), stColor(status)));
        col.addView(nav, k.full(12));

        // 状态步进器
        col.addView(stepper(status), k.full(12));

        // 单头
        LinearLayout hd = k.card();
        hd.addView(k.strong(so.optString("code", "#" + oid), Kit.T_H2, th.TXT), k.full(6));
        hd.addView(k.kvRow("类型", typeLabel(so.optString("stype"))));
        hd.addView(k.kvRow("领料网点", so.optString("wh_name", "—")));
        hd.addView(k.kvRow("客户", so.optString("customer_name", "").isEmpty() ? "散客 / 不记名" : so.optString("customer_name")));
        String mchn = so.optString("machine_no", "");
        String model = so.optString("model_name", "");
        hd.addView(k.kvRow("设备", mchn.isEmpty() ? "—" : (mchn + (model.isEmpty() ? "" : " · " + model))));
        String tech = so.optString("tech", "");
        if (!tech.isEmpty()) hd.addView(k.kvRow("技师", tech));
        String note = so.optString("note", "");
        if (!note.isEmpty()) hd.addView(k.kvRow("备注", note));
        hd.addView(k.kvRow("创建", k.ago(so.optLong("created_at")))); 
        col.addView(hd, k.full(12));

        // 服务内容
        LinearLayout fd = k.card();
        fd.addView(k.strong("服务内容", Kit.T_SM, th.SUB));
        TextView ft = k.txt(so.optString("fault_desc", "—"), Kit.T_SM, th.TXT);
        ft.setLineSpacing(k.dp(3), 1.3f);
        ft.setPadding(0, k.dp(7), 0, 0);
        fd.addView(ft);
        col.addView(fd, k.full(12));

        // 配件明细
        LinearLayout items = k.card();
        JSONArray its = so.optJSONArray("items");
        items.addView(k.strong("领料配件" + (its == null || its.length() == 0 ? "" : "（" + its.length() + "）"), Kit.T_SM, th.SUB));
        if (its == null || its.length() == 0) {
            items.addView(k.txt("本工单未登记领料配件。", Kit.T_CAP, th.DIM), k.fullTop(8));
        } else {
            double maxSub = 0;
            for (int i = 0; i < its.length(); i++) {
                JSONObject it = its.optJSONObject(i);
                if (it != null) maxSub = Math.max(maxSub, it.optDouble("qty") * it.optDouble("price"));
            }
            for (int i = 0; i < its.length(); i++) {
                JSONObject it = its.optJSONObject(i);
                if (it == null) continue;
                double sub = it.optDouble("qty") * it.optDouble("price");
                LinearLayout r = k.row();
                LinearLayout.LayoutParams rp = new LinearLayout.LayoutParams(-1, -2);
                rp.topMargin = k.dp(9);
                items.addView(r, rp);
                LinearLayout l = k.col();
                l.addView(k.txt(it.optString("product_name", "配件"), Kit.T_SM, th.TXT));
                l.addView(k.txt("×" + trimNum(it.optDouble("qty")) + " @ " + k.money(it.optDouble("price")), Kit.T_MICRO, th.DIM),
                    k.fullTop(3));
                r.addView(l, new LinearLayout.LayoutParams(0, -2, 1f));
                r.addView(k.num(k.money(sub), Kit.T_SM, th.TXT, true));
            }
        }
        col.addView(items, k.full(12));

        // 金额
        LinearLayout amt = k.card();
        amt.addView(k.strong("结算金额", Kit.T_SM, th.SUB));
        amt.addView(k.kvRow("配件合计", k.money(so.optDouble("parts_total"))));
        amt.addView(k.kvRow("工时费", k.money(so.optDouble("labor_fee"))));
        amt.addView(k.divider(), k.fullTop(6));
        LinearLayout tot = k.row();
        tot.setPadding(0, k.dp(10), 0, 0);
        tot.addView(k.strong("工单合计", Kit.T_H3, th.TXT), new LinearLayout.LayoutParams(0, -2, 1f));
        tot.addView(k.num(k.money(total), 22f, th.ACC, true));
        amt.addView(tot);
        if (!"open".equals(status) && !"cancelled".equals(status) && total > 0) {
            amt.addView(k.txt(due > 0.005
                    ? "已收 " + k.money(settle) + "　·　还欠 " + k.money(due)
                    : "已收 " + k.money(settle) + "　✓ 已结清",
                Kit.T_SM, due > 0.005 ? th.DANGER : th.OK), k.fullTop(8));
        }
        col.addView(amt, k.full(12));

        // 收款记录
        if (!"open".equals(status) && !"cancelled".equals(status)) {
            LinearLayout pc = k.card();
            pc.addView(k.strong("收款记录", Kit.T_SM, th.SUB));
            if (payRows == null || payRows.length() == 0) {
                pc.addView(k.txt("暂无收款记录", Kit.T_CAP, th.DIM), k.fullTop(8));
            } else {
                for (int i = 0; i < payRows.length(); i++) {
                    final JSONObject p = payRows.optJSONObject(i);
                    if (p == null) continue;
                    LinearLayout r = k.row();
                    LinearLayout.LayoutParams rp = new LinearLayout.LayoutParams(-1, -2);
                    rp.topMargin = k.dp(9);
                    pc.addView(r, rp);
                    LinearLayout l = k.col();
                    l.addView(k.num(k.money(p.optDouble("amount")) + " · " + p.optString("method", "现金"),
                        Kit.T_SM, th.TXT, true));
                    String nt = p.optString("note", "");
                    l.addView(k.txt(k.ago(p.optLong("created_at")) + (nt.isEmpty() ? "" : "　" + nt), Kit.T_MICRO, th.DIM),
                        k.fullTop(3));
                    r.addView(l, new LinearLayout.LayoutParams(0, -2, 1f));
                    TextView vd = k.strong("撤销", Kit.T_MICRO, th.DIM);
                    vd.setBackground(k.roundStroke(Kit.R_PILL, th.PANEL2, th.hairline(), 1f));
                    vd.setPadding(k.dp(10), k.dp(5), k.dp(10), k.dp(5));
                    final long pid = p.optLong("id");
                    k.tap(vd, Kit.R_PILL, () -> voidPay(pid, oid));
                    r.addView(vd);
                }
            }
            col.addView(pc, k.full(12));
        }

        // 操作区
        col.addView(actions(so, status, oid, due), k.full(0));

        swap(k.scroll(col));
    }

    /** 状态步进器：四段进度可视化 */
    private View stepper(String status) {
        int cur;
        if ("open".equals(status)) cur = 0;
        else if ("progress".equals(status)) cur = 1;
        else if ("settle".equals(status)) cur = 2;
        else if ("done".equals(status)) cur = 3;
        else cur = -1;

        LinearLayout card = k.card();
        if (cur < 0) {
            card.addView(k.txt("本工单已取消，流程终止。", Kit.T_SM, th.DIM));
            return card;
        }
        LinearLayout row = k.row();
        row.setGravity(Gravity.TOP);
        for (int i = 0; i < 4; i++) {
            final boolean done = i < cur, active = i == cur;
            int color = done ? th.OK : (active ? th.ACC : th.DIM);
            LinearLayout cell = k.col();
            cell.setGravity(Gravity.CENTER);
            // 圆点 + 序号 / 对勾
            FrameLayout dot = new FrameLayout(h);
            dot.setBackground(k.round(999f, done ? th.OK : (active ? th.ACC : XTheme.alpha(th.DIM, 0.30f))));
            if (done) {
                IconView ck = new IconView(h, Ico.CHECK, 0xFFFFFFFF, k.dp(13), 1.35f);
                FrameLayout.LayoutParams cp = new FrameLayout.LayoutParams(k.dp(13), k.dp(13));
                cp.gravity = Gravity.CENTER;
                dot.addView(ck, cp);
            } else {
                TextView n = k.strong(String.valueOf(i + 1), 11.5f, active ? k.onAccent() : th.SUB);
                n.setGravity(Gravity.CENTER);
                FrameLayout.LayoutParams np = new FrameLayout.LayoutParams(-2, -2);
                np.gravity = Gravity.CENTER;
                dot.addView(n, np);
            }
            cell.addView(dot, new LinearLayout.LayoutParams(k.dp(24), k.dp(24)));
            TextView lb = k.txt(ST_LABELS[i], 10.5f, color);
            lb.setGravity(Gravity.CENTER);
            lb.setSingleLine(true);
            lb.setPadding(0, k.dp(6), 0, 0);
            cell.addView(lb);
            row.addView(cell, new LinearLayout.LayoutParams(0, -2, 1f));

            if (i < 3) {
                View link = new View(h);
                link.setBackgroundColor(i < cur ? th.OK : XTheme.alpha(th.DIM, 0.25f));
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, k.dp(2));
                lp.weight = 0.6f;
                lp.topMargin = k.dp(11);
                row.addView(link, lp);
            }
        }
        card.addView(row);
        return card;
    }

    private View actions(final JSONObject so, final String status, final long oid, final double due) {
        LinearLayout ops = k.col();
        if ("open".equals(status)) {
            ops.addView(k.primaryBtn("🚀 确认领料并开工", () -> advance(oid, status)), k.full(6));
            ops.addView(k.txt("将从「" + so.optString("wh_name", "领料网点") + "」出库扣件（含批次），工单转入维修中。",
                Kit.T_MICRO, th.DIM), k.full(10));
            ops.addView(k.textBtn("取消此工单", th.DIM, () -> confirmCancel(oid)), k.full(0));
        } else if ("progress".equals(status)) {
            ops.addView(k.primaryBtn("🔄 完工结算", () -> advance(oid, status)), k.full(6));
            ops.addView(k.txt("维修完成后登记应收，工单转入待结算。", Kit.T_MICRO, th.DIM), k.full(10));
            if (so.optDouble("total", 0) > 0) {
                View pay = k.iconBtn(due > 0.005 ? ("收款 " + k.money(due)) : "收款（已结清）", Ico.WALLET,
                    () -> paySheet(oid, due));
                ops.addView(pay, k.full(8));
            }
            ops.addView(k.textBtn("取消此工单（自动回补库存）", th.DIM, () -> confirmCancel(oid)), k.full(0));
        } else if ("settle".equals(status)) {
            ops.addView(k.primaryBtn("✅ 确认完工", () -> advance(oid, status)), k.full(6));
            View pay = k.iconBtn(due > 0.005 ? ("收款 " + k.money(due)) : "收款（已结清）", Ico.WALLET,
                () -> paySheet(oid, due));
            ops.addView(pay, k.full(8));
        } else if ("done".equals(status)) {
            if (due > 0.005) {
                ops.addView(k.primaryBtn("补收尾款 " + k.money(due), () -> paySheet(oid, due)), k.full(0));
            } else {
                LinearLayout okRow = k.row();
                okRow.setBackground(k.round(Kit.R_CARD, th.okSoft()));
                okRow.setPadding(k.dp(14), k.dp(13), k.dp(14), k.dp(13));
                okRow.addView(new IconView(h, Ico.CHECK_C, th.OK, k.dp(19), 1.1f),
                    new LinearLayout.LayoutParams(k.dp(19), k.dp(19)));
                TextView ok = k.strong("工单已完工并结清", Kit.T_SM, th.OK);
                LinearLayout.LayoutParams okp = new LinearLayout.LayoutParams(-2, -2);
                okp.leftMargin = k.dp(9);
                okRow.addView(ok, okp);
                ops.addView(okRow);
            }
        } else {
            ops.addView(k.txt("本工单已取消。", Kit.T_SM, th.DIM));
        }
        return ops;
    }

    private void advance(final long oid, final String status) {
        String msg = "open".equals(status)
            ? "确认领料并开工？将自动扣减配件库存与批次。"
            : ("progress".equals(status) ? "标记为完工结算（转入待结算）？" : "确认工单已完工？");
        LinearLayout c = k.col();
        c.addView(k.txt(msg, Kit.T_SM, th.SUB), k.full(14));
        c.addView(k.primaryBtn("确认", () -> {
            h.hideSheet();
            h.bg(() -> {
                try {
                    Api.postNoBody(h, "/api/service-orders/" + oid + "/confirm");
                    h.ui(() -> { h.toast("已推进"); openDetail(oid); });
                } catch (Exception e) { h.ui(() -> h.toastErr(e)); }
            });
        }), k.full(0));
        h.showSheet("状态推进", stLabel(status) + " → " + nextLabel(status), c);
    }

    private static String nextLabel(String s) {
        if ("open".equals(s)) return "维修中";
        if ("progress".equals(s)) return "待结算";
        return "已完工";
    }

    private void confirmCancel(final long oid) {
        LinearLayout c = k.col();
        c.addView(k.txt("取消后已领料出库的配件会自动回补库存，工单不可再结算。", Kit.T_SM, th.SUB), k.full(14));
        c.addView(k.primaryBtn("确认取消工单", () -> {
            h.hideSheet();
            h.bg(() -> {
                try {
                    Api.postNoBody(h, "/api/service-orders/" + oid + "/cancel");
                    h.ui(() -> { h.toast("工单已取消"); showList(); });
                } catch (Exception e) { h.ui(() -> h.toastErr(e)); }
            });
        }), k.full(0));
        h.showSheet("取消工单", "此操作会回补库存", c);
    }

    private void paySheet(final long oid, final double due) {
        final JSONObject so = detail;
        if (so == null) { openDetail(oid); return; }
        if ("open".equals(so.optString("status")) || "cancelled".equals(so.optString("status"))) {
            h.toast("工单未开工或已取消，暂不可收款"); return;
        }
        double total = so.optDouble("total", 0), settle = so.optDouble("settle", 0);
        double d = Math.max(0, Math.round((total - settle) * 100) / 100.0);
        if (total <= 0) { h.toast("本单无应收金额"); return; }
        if (d <= 0.005) { h.toast("本单已结清，无需再收"); return; }

        LinearLayout c = k.col();
        LinearLayout stat = k.row();
        stat.addView(miniMoney("应收", k.money(total), th.TXT), weightOf(true));
        stat.addView(miniMoney("已收", k.money(settle), th.OK), weightOf(false));
        stat.addView(miniMoney("欠款", k.money(d), th.DANGER), weightOf(false));
        c.addView(stat, k.full(14));

        final EditText amt = k.field("收款金额");
        amt.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        amt.setText(new java.text.DecimalFormat("0.00").format(d));
        c.addView(k.strong("本次收款金额", Kit.T_CAP, th.SUB), k.full(6));
        c.addView(amt, k.full(14));

        final String[] methods = {"现金", "微信", "支付宝", "银行转账", "其他"};
        final String[] chosen = {methods[0]};
        c.addView(k.strong("收款方式", Kit.T_CAP, th.SUB), k.full(8));
        LinearLayout chips = k.row();
        for (int i = 0; i < methods.length; i++) {
            final int idx = i;
            final TextView ch = k.chip(methods[i], i == 0, null);
            k.tap(ch, Kit.R_PILL, () -> {
                chosen[0] = methods[idx];
                // 就地刷新选中态
                LinearLayout parent = (LinearLayout) ch.getParent();
                for (int j = 0; j < parent.getChildCount(); j++) {
                    View v = parent.getChildAt(j);
                    if (v instanceof TextView) {
                        boolean sel = v == ch;
                        ((TextView) v).setTextColor(sel ? k.onAccent() : th.SUB);
                        v.setBackground(sel ? k.solid(th.ACC, Kit.R_PILL)
                            : k.roundStroke(Kit.R_PILL, th.PANEL2, th.hairline(), 1f));
                    }
                }
            });
            LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(-2, -2);
            if (i > 0) cp.leftMargin = k.dp(6);
            chips.addView(ch, cp);
        }
        c.addView(chips, k.full(14));

        final EditText note = k.field("备注，如：尾款 / 定金");
        c.addView(note, k.full(0));
        c.addView(k.primaryBtn("✓ 登记收款", () -> {
            double a;
            try { a = Double.parseDouble(amt.getText().toString().trim()); } catch (Exception e) { a = -1; }
            if (!(a > 0)) { h.toast("请输入大于 0 的金额"); return; }
            if (a > d + 0.005) { h.toast("金额超过欠款 " + k.money(d)); return; }
            final double av = a;
            final String mv = chosen[0];
            final String nv = note.getText().toString().trim();
            h.hideSheet();
            h.bg(() -> {
                try {
                    JSONObject b = new JSONObject();
                    b.put("dir", "receive");
                    b.put("order_kind", "service");
                    b.put("order_id", oid);
                    JSONObject cur = detail;
                    Object cust = cur == null ? null : cur.opt("customer_id");
                    b.put("party_id", cust == null || "null".equals(String.valueOf(cust)) ? JSONObject.NULL : cust);
                    b.put("amount", av);
                    b.put("method", mv);
                    if (!nv.isEmpty()) b.put("note", nv);
                    Api.post(h, "/api/payments", b);
                    h.ui(() -> { h.toast("已收款 " + k.money(av)); openDetail(oid); });
                } catch (Exception e) { h.ui(() -> h.toastErr(e)); }
            });
        }), k.fullTop(16));
        h.showSheet("登记收款", so.optString("code", ""), c);
        k.showKb(amt);
    }

    private void voidPay(final long pid, final long oid) {
        LinearLayout c = k.col();
        c.addView(k.txt("撤销这笔收款？工单已收金额将相应减少。", Kit.T_SM, th.SUB), k.full(14));
        c.addView(k.primaryBtn("撤销收款", () -> {
            h.hideSheet();
            h.bg(() -> {
                try {
                    Api.postNoBody(h, "/api/payments/" + pid + "/void");
                    h.ui(() -> { h.toast("已撤销"); openDetail(oid); });
                } catch (Exception e) { h.ui(() -> h.toastErr(e)); }
            });
        }), k.full(0));
        h.showSheet("撤销收款", null, c);
    }

    private LinearLayout.LayoutParams weightOf(boolean left) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, -2, 1f);
        if (left) p.rightMargin = k.dp(5); else p.leftMargin = k.dp(5);
        return p;
    }

    private LinearLayout miniMoney(String label, String value, int color) {
        LinearLayout c = k.col();
        c.setGravity(Gravity.CENTER);
        c.addView(k.txt(label, Kit.T_MICRO, th.DIM));
        TextView v = k.num(value, Kit.T_SM, color, true);
        v.setPadding(0, k.dp(4), 0, 0);
        c.addView(v);
        return c;
    }

    // ============================================================
    //  新建报修表单
    // ============================================================

    private void showForm() {
        h.setRefresh(null);
        final EditText fault = k.field("如：整车无法启动 / 更换液压滤芯 / 例行保养");
        fault.setText(fFault);
        fault.setSingleLine(false);
        fault.setMinLines(2);
        fault.setGravity(Gravity.TOP);
        final EditText labor = k.field("工时费（元）");
        labor.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        if (fLabor > 0) labor.setText(String.valueOf(fLabor));
        final EditText note = k.field("备注（选填）");
        note.setText(fNote);

        final LinearLayout linesBox = k.col();
        final Runnable[] redraw = new Runnable[1];

        LinearLayout col = k.page();
        col.setPadding(k.dp(16), k.dp(12), k.dp(16), k.dp(30));

        // 顶部返回
        LinearLayout nav = k.row();
        LinearLayout nb = k.row();
        nb.addView(new IconView(h, Ico.CHEV_L, th.ACC_HI, k.dp(17), 1.2f),
            new LinearLayout.LayoutParams(k.dp(17), k.dp(17)));
        nb.addView(k.strong(" 工单列表", Kit.T_SM, th.ACC_HI));
        k.tap(nb, Kit.R_CTRL, this::showList);
        nav.addView(nb, new LinearLayout.LayoutParams(0, -2, 1f));
        nav.addView(k.tag("新建", th.ACC));
        col.addView(nav, k.full(6));
        col.addView(k.txt("报修登记", Kit.T_H1, th.TXT), k.full(14));

        // 单头
        LinearLayout head = k.card();
        head.addView(formRow(Ico.WAREHOUSE, "领料网点 / 仓库", fWhId == 0 ? "必选" : fWhName, fWhId == 0,
            () -> h.pickEntity("选择领料网点", "/api/warehouses", "name", "location", fWhId, false, null,
                (id, name) -> { fWhId = id; fWhName = name; showForm(); })));
        head.addView(k.divider());
        head.addView(formRow(Ico.USER, "客户", fCustId == 0 ? "散客 / 不记名" : fCustName, false,
            () -> h.pickEntity("选择客户", "/api/customers", "name", "phone", fCustId, true, "散客 / 不记名",
                (id, name) -> { fCustId = id; fCustName = name; showForm(); })));
        head.addView(k.divider());
        head.addView(formRow(Ico.TRUCK, "设备 / 机号", fMachId == 0 ? "可选，绑定整机档案" : fMachLabel, false,
            () -> h.pickEntity("选择设备", "/api/machines", "machine_no", "model_name", fMachId, true, "不绑定设备",
                (id, name) -> { fMachId = id; fMachLabel = name; showForm(); })));
        col.addView(head, k.full(12));

        // 服务内容
        LinearLayout fd = k.card();
        fd.addView(k.strong("故障 / 服务内容", Kit.T_SM, th.SUB), k.full(6));
        fd.addView(fault, k.full(12));
        LinearLayout lr = k.row();
        LinearLayout l1 = k.col();
        l1.addView(k.strong("工时费（元）", Kit.T_CAP, th.SUB), k.full(6));
        l1.addView(labor, k.full(0));
        LinearLayout l2 = k.col();
        l2.addView(k.strong("备注", Kit.T_CAP, th.SUB), k.full(6));
        l2.addView(note, k.full(0));
        LinearLayout.LayoutParams l2p = new LinearLayout.LayoutParams(0, -2, 1.4f);
        l2p.leftMargin = k.dp(10);
        lr.addView(l1, new LinearLayout.LayoutParams(0, -2, 1f));
        lr.addView(l2, l2p);
        fd.addView(lr);
        col.addView(fd, k.full(12));

        // 领料配件
        col.addView(k.sectionHeader("领料配件明细", "＋ 加配件", () -> pickPart(linesBox, redraw)));

        redraw[0] = () -> {
            linesBox.removeAllViews();
            if (fLines.isEmpty()) {
                linesBox.addView(k.emptyState(Ico.BOX, "暂无领料配件",
                    "维修用到配件时点右上「＋ 加配件」登记，开工时会从领料网点出库。", null, null));
                return;
            }
            for (int i = 0; i < fLines.size(); i++) {
                final int idx = i;
                final JSONObject ln = fLines.get(i);
                LinearLayout card = k.card();
                card.setPadding(k.dp(14), k.dp(12), k.dp(14), k.dp(12));
                LinearLayout top = k.row();
                LinearLayout left = k.col();
                left.addView(k.strong(ln.optString("name"), Kit.T_SM, th.TXT));
                left.addView(k.txt(k.money(ln.optDouble("price", 0)) + " × " + ln.optInt("qty", 1), Kit.T_MICRO, th.DIM),
                    k.fullTop(3));
                top.addView(left, new LinearLayout.LayoutParams(0, -2, 1f));
                TextView del = k.txt("✕", Kit.T_BODY, th.DIM);
                del.setPadding(k.dp(8), k.dp(2), k.dp(2), k.dp(2));
                k.tap(del, 8f, () -> { fLines.remove(idx); redraw[0].run(); });
                top.addView(del);
                card.addView(top);
                LinearLayout ops = k.row();
                ops.setPadding(0, k.dp(8), 0, 0);
                ops.addView(sqBtn("−", () -> { bumpLine(idx, -1); redraw[0].run(); }));
                TextView qv = k.num(String.valueOf(ln.optInt("qty", 1)), Kit.T_H3, th.TXT, true);
                qv.setGravity(Gravity.CENTER);
                ops.addView(qv, new LinearLayout.LayoutParams(k.dp(44), -2));
                ops.addView(sqBtn("＋", () -> { bumpLine(idx, 1); redraw[0].run(); }));
                card.addView(ops);
                linesBox.addView(card, k.full(9));
            }
        };
        redraw[0].run();
        col.addView(linesBox, k.full(12));

        // 合计 + 提交
        col.addView(k.primaryBtn("保存报修工单", () -> {
            fFault = fault.getText().toString().trim();
            fNote = note.getText().toString().trim();
            try { fLabor = labor.getText().length() == 0 ? 0 : Double.parseDouble(labor.getText().toString()); }
            catch (Exception ignore) { fLabor = 0; }
            submit();
        }), k.full(0));
        col.addView(k.txt("保存后为「待修」草稿单，不扣库存；回到列表点「确认领料并开工」才出库扣件。",
            Kit.T_MICRO, th.DIM), k.fullTop(10));

        swap(k.scroll(col));
    }

    private void bumpLine(int idx, int delta) {
        JSONObject ln = fLines.get(idx);
        int q = ln.optInt("qty", 1) + delta;
        if (q < 1) q = 1;
        try { ln.put("qty", q); } catch (Exception ignore) { }
    }

    private TextView sqBtn(String s, Runnable r) {
        TextView b = k.strong(s, 17f, th.TXT);
        b.setGravity(Gravity.CENTER);
        b.setBackground(k.roundStroke(9, th.PANEL2, th.hairline(), 1f));
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(k.dp(36), k.dp(36));
        p.rightMargin = k.dp(6);
        b.setLayoutParams(p);
        k.tap(b, 9f, r);
        return b;
    }

    private View formRow(String icon, String label, String value, boolean required, final Runnable onClick) {
        LinearLayout r = k.row();
        r.setPadding(0, k.dp(10), 0, k.dp(10));
        r.addView(IconView.badge(h, icon, required ? th.WARN : th.ACC, th.accSoft(), 32, 0.54f),
            new LinearLayout.LayoutParams(k.dp(32), k.dp(32)));
        LinearLayout mid = k.col();
        LinearLayout.LayoutParams mp = new LinearLayout.LayoutParams(0, -2, 1f);
        mp.leftMargin = k.dp(11);
        mid.addView(k.txt(label, Kit.T_MICRO, th.DIM));
        TextView v = k.strong(value, Kit.T_SM, required ? th.WARN : th.TXT);
        v.setPadding(0, k.dp(3), 0, 0);
        v.setSingleLine(true);
        v.setEllipsize(android.text.TextUtils.TruncateAt.END);
        mid.addView(v);
        r.addView(mid, mp);
        r.addView(new IconView(h, Ico.CHEV_R, th.DIM, k.dp(15), 1.1f),
            new LinearLayout.LayoutParams(k.dp(15), k.dp(15)));
        k.tap(r, Kit.R_CTRL, onClick);
        return r;
    }

    private void pickPart(final LinearLayout linesBox, final Runnable[] redraw) {
        LinearLayout c = k.col();
        LinearLayout box = k.col();
        LinearLayout sb = k.searchBox("搜索商品名称 / 编码", new Kit.SimpleWatcher() {
            @Override public void afterTextChanged(android.text.Editable e) {
                String s = e.toString().trim();
                if (s.length() >= 2 || s.isEmpty()) listParts(box, s, linesBox, redraw);
            }
        });
        c.addView(sb, k.full(12));
        c.addView(box, k.full(0));
        h.showSheet("加领料配件", "整机不走工单领料", c);
        listParts(box, "", linesBox, redraw);
        k.showKb((EditText) sb.getTag());
    }

    private void listParts(final LinearLayout box, final String q,
                           final LinearLayout linesBox, final Runnable[] redraw) {
        box.removeAllViews();
        box.addView(k.txt("加载中…", Kit.T_SM, th.DIM));
        h.bg(() -> {
            JSONArray rows = null;
            String err = null;
            try {
                rows = Api.get(h, "/api/products?pageSize=80" + (q.isEmpty() ? "" : "&q=" + android.net.Uri.encode(q)))
                    .optJSONArray("rows");
            } catch (Exception e) { err = e.getMessage(); }
            final JSONArray rs = rows;
            final String ee = err;
            h.ui(() -> {
                box.removeAllViews();
                if (ee != null) { box.addView(k.txt(ee, Kit.T_SM, th.DANGER)); return; }
                int shown = 0;
                for (int i = 0; rs != null && i < rs.length(); i++) {
                    final JSONObject p = rs.optJSONObject(i);
                    if (p == null) continue;
                    if (p.optInt("machine_model_id", 0) > 0) continue;   // 整机不可领料
                    shown++;
                    final long pid = p.optLong("id");
                    final double price = p.optDouble("sale_price", 0);
                    LinearLayout r = k.row();
                    r.setPadding(k.dp(2), k.dp(10), k.dp(2), k.dp(10));
                    r.addView(IconView.badge(h, Ico.BOX, th.ACC, th.accSoft(), 32, 0.52f),
                        new LinearLayout.LayoutParams(k.dp(32), k.dp(32)));
                    LinearLayout mid = k.col();
                    LinearLayout.LayoutParams mp = new LinearLayout.LayoutParams(0, -2, 1f);
                    mp.leftMargin = k.dp(11);
                    TextView nm = k.strong(p.optString("name"), Kit.T_SM, th.TXT);
                    nm.setSingleLine(true);
                    nm.setEllipsize(android.text.TextUtils.TruncateAt.END);
                    mid.addView(nm);
                    mid.addView(k.txt("库存 " + p.optInt("total_qty", 0) + " · " + k.money(price), Kit.T_MICRO, th.DIM),
                        k.fullTop(3));
                    r.addView(mid, mp);
                    TextView add = k.strong("加入", Kit.T_MICRO, k.onAccent());
                    add.setBackground(k.solid(th.ACC, Kit.R_PILL));
                    add.setPadding(k.dp(12), k.dp(6), k.dp(12), k.dp(6));
                    k.tap(add, Kit.R_PILL, () -> {
                        boolean found = false;
                        for (JSONObject ln : fLines) {
                            if (ln.optLong("id") == pid) {
                                try { ln.put("qty", ln.optInt("qty", 1) + 1); } catch (Exception ignore) { }
                                found = true;
                                break;
                            }
                        }
                        if (!found) {
                            JSONObject ln = new JSONObject();
                            try {
                                ln.put("id", pid);
                                ln.put("name", p.optString("name"));
                                ln.put("price", price);
                                ln.put("qty", 1);
                            } catch (Exception ignore) { }
                            fLines.add(ln);
                        }
                        h.hideSheet();
                        redraw[0].run();
                        h.toast("已加入领料明细");
                    });
                    r.addView(add);
                    k.tap(r, Kit.R_CTRL, () -> {
                        JSONObject ln = new JSONObject();
                        try {
                            ln.put("id", pid);
                            ln.put("name", p.optString("name"));
                            ln.put("price", price);
                            ln.put("qty", 1);
                        } catch (Exception ignore) { }
                        fLines.add(ln);
                        h.hideSheet();
                        redraw[0].run();
                    });
                    box.addView(r, k.full(2));
                    box.addView(k.divider());
                }
                if (shown == 0) {
                    box.addView(k.emptyState(Ico.SEARCH, "没有可领料的配件",
                        q.isEmpty() ? "该账套还没有配件商品档案。" : "换个关键词再试。", null, null));
                }
            });
        });
    }

    private void submit() {
        if (fWhId == 0) { h.toast("请先选择领料网点 / 仓库"); return; }
        if (fFault.isEmpty()) { h.toast("请填写故障 / 服务内容"); return; }
        final List<JSONObject> snap = new ArrayList<>(fLines);
        h.bg(() -> {
            try {
                JSONObject b = new JSONObject();
                b.put("warehouse_id", fWhId);
                if (fCustId != 0) b.put("customer_id", fCustId);
                if (fMachId != 0) b.put("machine_id", fMachId);
                b.put("fault_desc", fFault);
                b.put("labor_fee", fLabor);
                if (!fNote.isEmpty()) b.put("note", fNote);
                JSONArray items = new JSONArray();
                for (JSONObject ln : snap) {
                    JSONObject it = new JSONObject();
                    it.put("product_id", ln.optLong("id"));
                    it.put("qty", ln.optInt("qty", 1));
                    items.put(it);
                }
                b.put("items", items);
                JSONObject r = Api.post(h, "/api/service-orders", b);
                String code = r.optString("code", "");
                h.ui(() -> {
                    fWhId = 0; fWhName = ""; fCustId = 0; fCustName = "";
                    fMachId = 0; fMachLabel = ""; fFault = ""; fNote = ""; fLabor = 0;
                    fLines.clear();
                    h.toast("工单已保存" + (code.isEmpty() ? "" : "　#" + code));
                    showList();
                });
            } catch (Exception e) { h.ui(() -> h.toastErr(e)); }
        });
    }

    private static String trimNum(double d) {
        if (Math.abs(d - Math.rint(d)) < 1e-6) return String.valueOf((long) d);
        return String.valueOf(d);
    }
}
