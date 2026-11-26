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

import java.net.URLEncoder;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.Consumer;

/**
 * 组装 / 拆卸单（v3.102 · 手机端补齐 v3.100 的整机件联动）
 *
 * 后端契约（与 Web asmSerialRows、小程序 pages/assemble、store.js planAssembleSerials 同源）：
 *   GET    /api/assemble-orders?type=&status=&page=&pageSize=   → {rows:[...], total}
 *   GET    /api/assemble-orders/:id                             → 单头 + items[]，serial_nos 均为数组
 *   POST   /api/assemble-orders                                 → {id, code}（只建草稿，不碰库存）
 *   POST   /api/assemble-orders/:id/confirm                     → {ok, serials, warnings}
 *   DELETE /api/assemble-orders/:id                             → 仅草稿可删
 *   GET    /api/serials/available?product_id=&warehouse_id=&status=instock → 本仓在库件
 *
 * 🔴 方向语义（同一列、组装与拆卸含义完全相反，别按列名直觉写）：
 *   assemble     父件 = 产出的新件（手输新 SN，produce） / 子件 = 被耗用的在库件（勾选，consume）
 *   disassemble  父件 = 被拆解的在库件（勾选，consume）   / 子件 = 拆出的新件（手输，produce）
 *   snMode() 与后端 planAssembleSerials、Web、小程序是同一套函数，静态用例交叉核对。
 *
 * 🔴 一律不自动认领：BOM 只说明「用了几台」，不说明「用了哪几台」。
 *   界面强制选满（未配平不许提交），后端 API 直调则只告警照常过账。
 * 🔴 保存只建草稿；过账要在详情里二次确认，且回执 warnings 必须露出来（v3.99 纪律）。
 * 🔴 表单内容一律存实例字段：选商品 / 选仓 / 选件都会另开抽屉，
 *    内容存闭包就随旧视图蒸发 —— 用户选完回来「填了一半的表单被清空」。
 */
public class ScreenAssemble {

    private final MainActivity h;
    private final Kit k;
    private final XTheme th;

    private static final String[] TYPE_KEY = { "", "assemble", "disassemble" };
    private static final String[] TYPE_NAME = { "全部", "组装", "拆卸" };
    private static final String[] STATUS_KEY = { "", "draft", "confirmed" };
    private static final String[] STATUS_NAME = { "全部", "草稿", "已确认" };

    private FrameLayout host;
    private final List<JSONObject> rows = new ArrayList<>();
    private String typeFilter = "", statusFilter = "";
    private boolean loading = false;
    private boolean creating = false;

    /** 基础资料（进新建页时拉一次，两个抽屉共用） */
    private JSONArray warehouses = new JSONArray();
    private JSONArray products = new JSONArray();
    private boolean metaLoaded = false;

    // ---- 新建表单（实例字段，开子抽屉不会丢） ----
    private String fType = "assemble";
    private long fWhId = 0;
    private String fWhName = "";
    private long fParentId = 0;
    private String fParentName = "";
    private boolean fParentTracked = false;
    private String fParentQty = "";
    private String fNote = "";
    private final List<String> fParentSns = new ArrayList<>();
    private final List<Line> fLines = new ArrayList<>();
    /** 数量输入变化后只更新提示文字，不整页重绘（保住输入焦点） */
    private final Map<Integer, TextView> hintViews = new HashMap<>();

    private static final class Line {
        long productId = 0;
        String name = "";
        boolean tracked = false;
        String qty = "";
        final List<String> sns = new ArrayList<>();
    }

    // ---- 选件抽屉状态 ----
    private boolean snParent = true;
    private int snLineIdx = -1;
    private int snNeed = 0;
    private long snProductId = 0;
    private String snModeCur = "produce";
    private final List<String> snSelected = new ArrayList<>();
    private final List<String> snAvailable = new ArrayList<>();
    private boolean snAvailableLoaded = false;
    private LinearLayout snBox;
    private EditText snEditText;
    private TextView snCountView;

    public static View build(MainActivity h, Object arg) {
        return new ScreenAssemble(h).assemble();
    }

    private ScreenAssemble(MainActivity h) {
        this.h = h;
        this.k = h.k;
        this.th = h.th;
    }

    /**
     * 方向：与后端 planAssembleSerials、Web asmSerialRows、小程序 snMode 完全一致。
     * 单独抽成静态纯函数，供静态验收用例直接执行四个组合（含变异自测）。
     */
    static String snMode(String type, boolean isParent) {
        if ("assemble".equals(type)) return isParent ? "produce" : "consume";
        return isParent ? "consume" : "produce";
    }

    /** 与后端 normSerialList 同口径：大写、按逗号/分号/空白分隔、去重 */
    static List<String> normSns(String text) {
        List<String> out = new ArrayList<>();
        if (text == null) return out;
        String[] parts = text.toUpperCase(Locale.ROOT).split("[\\s,，;；]+");
        for (String p : parts) {
            String s = p.trim();
            if (!s.isEmpty() && !out.contains(s)) out.add(s);
        }
        return out;
    }

    private View assemble() {
        host = new FrameLayout(h);
        host.addView(k.scroll(k.skeletonList(3)), new ViewGroup.LayoutParams(-1, -1));
        h.setRefresh(() -> { if (!creating) load(); });
        load();
        return host;
    }

    // ============================================================
    //  列表
    // ============================================================

    private void load() {
        if (loading) return;
        loading = true;
        final String url = "/api/assemble-orders?status=" + statusFilter + "&type=" + typeFilter
            + "&page=1&pageSize=50";
        h.bg(() -> {
            JSONObject data = null;
            Exception err = null;
            try { data = Api.get(h, url); } catch (Exception e) { err = e; }
            final JSONObject dd = data;
            final Exception ee = err;
            h.ui(() -> {
                loading = false;
                rows.clear();
                JSONArray a = dd == null ? null : dd.optJSONArray("rows");
                for (int i = 0; a != null && i < a.length(); i++) {
                    JSONObject o = a.optJSONObject(i);
                    if (o != null) rows.add(o);
                }
                if (!creating) render(ee);
                h.doneRefresh();
            });
        });
    }

    private void render(Exception loadErr) {
        if (host == null) return;
        host.removeAllViews();
        try {
            host.addView(k.scroll(creating ? createView() : listView(loadErr)),
                new ViewGroup.LayoutParams(-1, -1));
        } catch (Throwable t) {
            android.util.Log.e("XMERP", "组装/拆卸页渲染失败", t);
            LinearLayout c = k.page();
            c.addView(k.emptyState(Ico.ALERT, "页面渲染失败", "请下拉刷新重试", null, null));
            host.addView(k.scroll(c), new ViewGroup.LayoutParams(-1, -1));
        }
    }

    private View listView(Exception loadErr) {
        LinearLayout p = k.page();
        p.addView(k.sectionHeader("组装 / 拆卸", "BOM 形态转换 · 整机件联动"), k.full(6));

        if (loadErr != null) {
            p.addView(k.emptyState(Ico.ALERT, "单据加载失败",
                loadErr instanceof Api.ApiException ? loadErr.getMessage() : "请检查网络后下拉重试",
                "重新加载", this::load), k.full(12));
            return p;
        }

        // 类型 / 状态两组筛选
        LinearLayout f1 = k.row();
        for (int i = 0; i < TYPE_KEY.length; i++) {
            final int idx = i;
            f1.addView(k.chip(TYPE_NAME[i], typeFilter.equals(TYPE_KEY[i]), () -> {
                typeFilter = TYPE_KEY[idx];
                render(null);
                load();
            }));
        }
        p.addView(f1, k.full(10));
        LinearLayout f2 = k.row();
        for (int i = 0; i < STATUS_KEY.length; i++) {
            final int idx = i;
            f2.addView(k.chip(STATUS_NAME[i], statusFilter.equals(STATUS_KEY[i]), () -> {
                statusFilter = STATUS_KEY[idx];
                render(null);
                load();
            }));
        }
        p.addView(f2, k.full(10));

        p.addView(k.primaryBtn("＋ 新建组装 / 拆卸单", this::enterCreate), k.fullTop(6));

        LinearLayout tip = k.card();
        tip.addView(k.txt("整机件方向（写反会把新件当旧件耗用）", Kit.T_SM, th.WARN), k.full(4));
        tip.addView(k.txt("组装：父件＝产出的新件（录新序列号），子件＝被耗用的在库件（逐件勾选）",
            Kit.T_MICRO, th.SUB), k.fullTop(4));
        tip.addView(k.txt("拆卸：父件＝被拆解的在库件（逐件勾选），子件＝拆出的新件（录新序列号）",
            Kit.T_MICRO, th.SUB), k.fullTop(2));
        tip.addView(k.txt("仅保存草稿不动库存；整机件状态要等「确认过账」才回写。",
            Kit.T_MICRO, th.DIM), k.fullTop(6));
        p.addView(tip, k.full(14));

        if (rows.isEmpty()) {
            p.addView(k.emptyState(Ico.LAYERS, "还没有组装 / 拆卸单",
                "用 BOM 把子件组装成整机，或把整机拆回子件；追踪件的序列号会同步回写。",
                "新建一单", this::enterCreate), k.full(12));
            return p;
        }

        LinearLayout card = k.card();
        for (int i = 0; i < rows.size(); i++) {
            final JSONObject o = rows.get(i);
            if (i > 0) card.addView(k.divider());
            boolean dis = "disassemble".equals(o.optString("type", ""));
            String nm = Mob.dash(Mob.str(o, "parent_name"));
            String sub = Mob.dash(Mob.str(o, "code")) + " · " + (dis ? "拆卸" : "组装")
                + " · " + Mob.dash(Mob.str(o, "warehouse_name")) + " · ×" + trim(o.optDouble("parent_qty", 0))
                + " " + Mob.dash(Mob.str(o, "parent_unit"))
                + " · " + time(o.optLong("created_at", 0));
            String st = o.optString("status", "");
            card.addView(k.listRow(dis ? Ico.SWAP : Ico.LAYERS, dis ? th.BLUE : th.ACC,
                nm, sub, Mob.docText(st), () -> detail(o.optLong("id", 0))));
        }
        p.addView(card, k.full(12));
        p.addView(k.txt("共 " + rows.size() + " 单（最近 50 单）", Kit.T_MICRO, th.DIM), k.fullTop(8));
        return p;
    }

    // ============================================================
    //  详情 / 过账 / 删除
    // ============================================================

    private void detail(final long id) {
        LinearLayout c = k.col();
        c.addView(k.loadingRow("加载单据…"));
        h.showSheet("组装 / 拆卸单", "#" + id, c);
        h.bg(() -> {
            JSONObject o = null;
            String err = null;
            try { o = Api.get(h, "/api/assemble-orders/" + id); } catch (Exception e) { err = e.getMessage(); }
            final JSONObject oo = o;
            final String ee = err;
            h.ui(() -> {
                if (h.overlay().getVisibility() != View.VISIBLE) return;
                LinearLayout c2 = k.col();
                if (ee != null) {
                    c2.addView(k.txt(ee, Kit.T_SM, th.DANGER));
                    h.showSheet("组装 / 拆卸单", "#" + id, c2);
                    return;
                }
                if (oo == null) return;
                boolean dis = "disassemble".equals(oo.optString("type", ""));
                String st = oo.optString("status", "");
                String code = Mob.dash(Mob.str(oo, "code"));

                LinearLayout head = k.card();
                head.addView(Mob.line(k, th, "单号", code, th.TXT));
                head.addView(Mob.line(k, th, "类型", dis ? "拆卸" : "组装", th.TXT));
                head.addView(Mob.line(k, th, "仓库", Mob.dash(Mob.str(oo, "warehouse_name")), th.SUB));
                head.addView(Mob.line(k, th, "状态", Mob.docText(st), Mob.docColor(th, st)));
                head.addView(Mob.line(k, th, "金额", k.money(Mob.num(oo, "total")), th.TXT));
                String note = Mob.str(oo, "note");
                if (!note.isEmpty()) head.addView(Mob.line(k, th, "备注", note, th.SUB));
                c2.addView(head, k.full(12));

                // 方向标签必须写在每一行上：同一列的 SN 在组装/拆卸下含义相反
                String parentLabel = dis ? "耗用旧件（被拆解）" : "产出新件";
                String childLabel = dis ? "产出新件" : "耗用旧件";
                LinearLayout lines = k.card();
                String pq = trim(oo.optDouble("parent_qty", 0)) + " "
                    + Mob.dash(Mob.str(oo, "parent_unit"));
                lines.addView(k.strong("父件 · " + parentLabel, Kit.T_CAP, th.SUB), k.full(4));
                lines.addView(k.listRow(Ico.BOX, th.ACC, Mob.dash(Mob.str(oo, "parent_name")),
                    "数量 " + pq, null, null));
                lines.addView(k.txt("序列号：" + snText(oo.optJSONArray("parent_serial_nos")),
                    Kit.T_CAP, th.TXT), k.full(6));

                JSONArray items = oo.optJSONArray("items");
                lines.addView(k.divider());
                lines.addView(k.strong("子件 · " + childLabel, Kit.T_CAP, th.SUB), k.full(4));
                for (int i = 0; items != null && i < items.length(); i++) {
                    JSONObject it = items.optJSONObject(i);
                    if (it == null) continue;
                    if (i > 0) lines.addView(k.divider());
                    lines.addView(k.listRow(Ico.BOX, th.BLUE, Mob.dash(Mob.str(it, "name")),
                        "数量 " + trim(it.optDouble("qty", 0)) + " " + Mob.dash(Mob.str(it, "unit")),
                        null, null));
                    lines.addView(k.txt("序列号：" + snText(it.optJSONArray("serial_nos")),
                        Kit.T_CAP, th.TXT), k.full(6));
                }
                c2.addView(lines, k.full(12));

                if ("draft".equals(st)) {
                    c2.addView(k.txt("草稿：库存与整机件状态都还没变，需确认过账。",
                        Kit.T_MICRO, th.WARN), k.full(10));
                    c2.addView(k.primaryBtn("确认过账（不可撤销）", () -> confirmSheet(id, code)), k.fullTop(6));
                    TextView del = k.ghostBtn("删除草稿", () -> deleteSheet(id, code));
                    del.setTextColor(th.DANGER);
                    c2.addView(del, k.fullTop(10));
                } else {
                    c2.addView(k.txt("已过账：库存按 BOM 调整，耗用件置「已耗用」，产出件登记「在库」。",
                        Kit.T_MICRO, th.OK), k.full(10));
                }
                h.showSheet(dis ? "拆卸单" : "组装单", code, c2);
            });
        });
    }

    private void confirmSheet(final long id, final String code) {
        LinearLayout c = k.col();
        c.addView(k.txt("确认后将按 BOM 调整库存，并把耗用的整机件置为「已耗用」、产出的新件登记为「在库」。"
            + "该操作不可撤销，请确认实物与所选序列号一致。", Kit.T_SM, th.WARN), k.full(12));
        c.addView(k.primaryBtn("确认过账", () -> act(id, "confirm")), k.fullTop(8));
        c.addView(k.textBtn("再核对一下", th.DIM, h::hideSheet), k.fullTop(8));
        h.showSheet("确认过账", code, c);
    }

    private void deleteSheet(final long id, final String code) {
        LinearLayout c = k.col();
        c.addView(k.txt("删除草稿 " + code + " 后不可恢复，草稿未过账，删除不影响库存。",
            Kit.T_SM, th.WARN), k.full(12));
        TextView btn = k.primaryBtn("确认删除", () -> act(id, "delete"));
        c.addView(btn, k.fullTop(8));
        c.addView(k.textBtn("取消", th.DIM, h::hideSheet), k.fullTop(8));
        h.showSheet("删除草稿", code, c);
    }

    private void act(final long id, final String action) {
        h.hideSheet();
        h.bg(() -> {
            try {
                if ("delete".equals(action)) {
                    Api.del(h, "/api/assemble-orders/" + id);
                    h.ui(() -> { h.toast("草稿已删除"); load(); });
                    return;
                }
                // v3.99 纪律：确认回执里的 warnings / serials.warnings 必须露出，别用「已确认」盖掉
                final String warn = Api.receiptWarn(Api.postNoBody(h, "/api/assemble-orders/" + id + "/confirm"));
                h.ui(() -> {
                    h.toast(warn != null ? warn : "已过账：库存与整机件已同步");
                    load();
                });
            } catch (Exception e) {
                h.ui(() -> h.toastErr(e));
            }
        });
    }

    // ============================================================
    //  新建（整页表单，内容存实例字段）
    // ============================================================

    private void enterCreate() {
        fType = "assemble";
        fWhId = 0; fWhName = "";
        fParentId = 0; fParentName = ""; fParentTracked = false;
        fParentQty = ""; fNote = "";
        fParentSns.clear();
        fLines.clear();
        fLines.add(new Line());
        creating = true;
        metaLoaded = false;
        warehouses = new JSONArray();
        products = new JSONArray();
        render(null);
        loadMeta();
    }

    private void loadMeta() {
        h.bg(() -> {
            JSONArray w = null, p = null;
            try { w = Api.get(h, "/api/warehouses").optJSONArray("rows"); } catch (Exception ignore) { }
            try { p = Api.get(h, "/api/products?pageSize=200&enabled=active").optJSONArray("rows"); } catch (Exception ignore) { }
            final JSONArray ww = w, pp = p;
            h.ui(() -> {
                warehouses = ww == null ? new JSONArray() : ww;
                products = pp == null ? new JSONArray() : pp;
                metaLoaded = true;
                if (creating) render(null);
            });
        });
    }

    /** 方向或仓库变了，旧选件必然作废（v3.98 同纪律） */
    private void clearAllSns() {
        fParentSns.clear();
        for (Line l : fLines) l.sns.clear();
    }

    private View createView() {
        LinearLayout p = k.page();
        p.addView(k.sectionHeader("新建组装 / 拆卸单", "保存为草稿 · 过账另行确认"), k.full(4));
        TextView back = k.textBtn("← 返回单据列表", th.DIM, () -> { creating = false; render(null); load(); });
        p.addView(back, k.full(2));

        // 类型
        LinearLayout f1 = k.row();
        for (int i = 1; i < TYPE_KEY.length; i++) {
            final int idx = i;
            f1.addView(k.chip(TYPE_NAME[i], fType.equals(TYPE_KEY[i]), () -> {
                if (fType.equals(TYPE_KEY[idx])) return;
                fType = TYPE_KEY[idx];
                clearAllSns();
                render(null);
            }));
        }
        p.addView(f1, k.full(12));

        LinearLayout tip = k.card();
        tip.addView(k.txt("组装".equals(fType)
                ? "父件是新产出的整机，请录入新序列号；子件是被耗用的在库整机，请逐件勾选。"
                : "父件是被拆解的在库整机，请逐件勾选；子件是拆出的整机，请录入新序列号。",
            Kit.T_SM, th.WARN), k.full(2));
        tip.addView(k.txt("追踪件必须选满：BOM 只说明用了几台，系统不会替你挑是哪几台。",
            Kit.T_MICRO, th.DIM), k.fullTop(6));
        p.addView(tip, k.full(12));

        if (!metaLoaded) {
            p.addView(k.loadingRow("基础资料加载中…"), k.full(10));
            return p;
        }

        // 仓库
        LinearLayout whCard = k.card();
        whCard.addView(k.strong("作业仓库", Kit.T_CAP, th.SUB), k.full(4));
        whCard.addView(k.ghostBtn(fWhId > 0 ? "仓库：" + fWhName : "请选择仓库", () ->
            h.pickEntity("选择作业仓库", "/api/warehouses", "name", "location",
                fWhId, false, null, (id, nm) -> {
                    if (fWhId != id) clearAllSns();
                    fWhId = id; fWhName = nm;
                    render(null);
                })), k.full(6));
        p.addView(whCard, k.full(12));

        // 父件
        LinearLayout parent = k.card();
        parent.addView(k.strong("父件 · " + ("assemble".equals(fType) ? "产出新件" : "耗用旧件"),
            Kit.T_CAP, th.SUB), k.full(4));
        parent.addView(k.ghostBtn(fParentId > 0 ? fParentName : "请选择父件商品", () -> pickProduct(true, -1)), k.full(6));
        final EditText pq = k.field("父件数量");
        pq.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        pq.setText(fParentQty);
        bind(pq, s -> fParentQty = s);
        parent.addView(pq, k.fullTop(8));
        TextView ph = k.txt("", Kit.T_MICRO, th.SUB);
        parent.addView(ph, k.fullTop(6));
        hintViews.put(-1, ph);
        parent.addView(k.ghostBtn("选择整机件", () -> openSn(true, -1)), k.fullTop(6));
        p.addView(parent, k.full(12));

        // 子件行
        p.addView(k.sectionHeader("子件明细", "BOM 组成 / 拆出件"), k.full(4));
        for (int i = 0; i < fLines.size(); i++) {
            final int idx = i;
            final Line ln = fLines.get(i);
            LinearLayout card = k.card();
            LinearLayout head = k.row();
            head.setGravity(Gravity.CENTER_VERTICAL);
            head.addView(k.strong("子件 " + (i + 1), Kit.T_CAP, th.SUB),
                new LinearLayout.LayoutParams(0, -2, 1f));
            head.addView(k.textBtn("移除", th.DANGER, () -> {
                fLines.remove(idx);
                if (fLines.isEmpty()) fLines.add(new Line());
                render(null);
            }));
            card.addView(head, k.full(2));
            card.addView(k.ghostBtn(ln.productId > 0 ? ln.name : "请选择子件商品",
                () -> pickProduct(false, idx)), k.full(6));
            final EditText q = k.field("数量");
            q.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
            q.setText(ln.qty);
            bind(q, s -> ln.qty = s);
            card.addView(q, k.fullTop(8));
            TextView lh = k.txt("", Kit.T_MICRO, th.SUB);
            card.addView(lh, k.fullTop(6));
            hintViews.put(i, lh);
            card.addView(k.ghostBtn("选择整机件", () -> openSn(false, idx)), k.fullTop(6));
            p.addView(card, k.full(10));
        }
        p.addView(k.ghostBtn("＋ 添加子件行", () -> { fLines.add(new Line()); render(null); }), k.full(4));

        final EditText note = k.field("备注（选填）");
        note.setText(fNote);
        bind(note, s -> fNote = s);
        p.addView(note, k.full(14));

        p.addView(k.primaryBtn("保存草稿", this::submit), k.fullTop(10));
        p.addView(k.txt("保存后整机件不会立刻回写状态；请到单据详情里「确认过账」。",
            Kit.T_MICRO, th.DIM), k.fullTop(8));
        updateHints();
        return p;
    }

    /** 输入变化只更新几行提示文字，不整页重绘 —— 否则键盘每敲一个字焦点就没了 */
    private void updateHints() {
        for (Map.Entry<Integer, TextView> e : hintViews.entrySet()) {
            int idx = e.getKey();
            TextView v = e.getValue();
            if (v == null) continue;
            if (idx < 0) {
                boolean show = fParentTracked && intQty(fParentQty) > 0;
                v.setText(fParentId <= 0 ? "选择父件后可登记整机件"
                    : !fParentTracked ? "该商品未启用序列号管理，无需选件"
                    : !show ? "填写数量后可选整机件"
                    : "整机件已选 " + fParentSns.size() + " / 需 " + intQty(fParentQty)
                        + " 件（" + ("produce".equals(snMode(fType, true)) ? "产出新件" : "耗用旧件") + "）");
                v.setTextColor(!show || fParentSns.size() == intQty(fParentQty) ? th.SUB : th.WARN);
            } else if (idx < fLines.size()) {
                Line ln = fLines.get(idx);
                boolean show = ln.tracked && ln.productId > 0 && intQty(ln.qty) > 0;
                v.setText(ln.productId <= 0 ? "选择子件后可登记整机件"
                    : !ln.tracked ? "该商品未启用序列号管理，无需选件"
                    : !show ? "填写数量后可选整机件"
                    : "整机件已选 " + ln.sns.size() + " / 需 " + intQty(ln.qty)
                        + " 件（" + ("produce".equals(snMode(fType, false)) ? "产出新件" : "耗用旧件") + "）");
                v.setTextColor(!show || ln.sns.size() == intQty(ln.qty) ? th.SUB : th.WARN);
            }
        }
    }

    /** 商品选择器：自写而非 h.pickEntity —— 需要显示 serial_tracked 决定要不要选件 */
    private void pickProduct(final boolean isParent, final int lineIdx) {
        LinearLayout c = k.col();
        final LinearLayout box = k.col();
        c.addView(k.searchBox("搜索商品名称 / 物料码", new Kit.SimpleWatcher() {
            @Override public void afterTextChanged(android.text.Editable e) {
                String s = e.toString().trim();
                if (s.length() >= 2 || s.isEmpty()) listProducts(box, s, isParent, lineIdx);
            }
        }), k.full(12));
        c.addView(box, k.full(0));
        h.showSheet("选择商品", isParent ? "父件" : ("子件行 " + (lineIdx + 1)), c);
        listProducts(box, "", isParent, lineIdx);
    }

    private void listProducts(final LinearLayout box, final String kw,
                              final boolean isParent, final int lineIdx) {
        box.removeAllViews();
        box.addView(k.txt("加载中…", Kit.T_SM, th.DIM));
        String q;
        try { q = kw.isEmpty() ? "" : URLEncoder.encode(kw, "UTF-8"); }
        catch (Exception e) { q = ""; }
        final String path = "/api/products?pageSize=80" + (q.isEmpty() ? "" : "&q=" + q);
        h.bg(() -> {
            JSONArray a = null;
            String err = null;
            try { a = Api.get(h, path).optJSONArray("rows"); } catch (Exception e) { err = e.getMessage(); }
            final JSONArray aa = a;
            final String ee = err;
            h.ui(() -> {
                box.removeAllViews();
                if (ee != null) { box.addView(k.txt(ee, Kit.T_SM, th.DANGER)); return; }
                if (aa == null || aa.length() == 0) {
                    box.addView(k.emptyState(Ico.SEARCH, "没有找到商品", "换个关键词再试。", null, null));
                    return;
                }
                for (int i = 0; i < aa.length(); i++) {
                    final JSONObject o = aa.optJSONObject(i);
                    if (o == null) continue;
                    final long pid = o.optLong("id");
                    final String nm = Mob.dash(Mob.str(o, "name"));
                    final boolean tracked = o.optInt("serial_tracked", 0) == 1;
                    String sub = Mob.dash(Mob.str(o, "material_code"))
                        + "　库存 " + o.optInt("total_qty", 0)
                        + (tracked ? "　·　序列号管理" : "");
                    box.addView(k.listRow(Ico.BOX, th.ACC, nm, sub, null, () -> {
                        if (isParent) {
                            if (fParentId != pid) fParentSns.clear();
                            fParentId = pid; fParentName = nm; fParentTracked = tracked;
                        } else if (lineIdx >= 0 && lineIdx < fLines.size()) {
                            Line ln = fLines.get(lineIdx);
                            if (ln.productId != pid) ln.sns.clear();
                            ln.productId = pid; ln.name = nm; ln.tracked = tracked;
                        }
                        h.hideSheet();
                        render(null);
                    }));
                    box.addView(k.divider());
                }
            });
        });
    }

    // ============================================================
    //  整机件弹层（产出手输 / 耗用勾选，绝不混用）
    // ============================================================

    private void openSn(final boolean isParent, final int lineIdx) {
        Line ln = isParent ? null : (lineIdx >= 0 && lineIdx < fLines.size() ? fLines.get(lineIdx) : null);
        boolean tracked = isParent ? fParentTracked : (ln != null && ln.tracked);
        long pid = isParent ? fParentId : (ln != null ? ln.productId : 0);
        int need = intQty(isParent ? fParentQty : (ln != null ? ln.qty : ""));
        if (pid <= 0 || need <= 0) { h.toast("请先选择商品并填写数量"); return; }
        if (!tracked) { h.toast("该商品未启用序列号管理，无需选件"); return; }
        snModeCur = snMode(fType, isParent);
        if ("consume".equals(snModeCur) && fWhId <= 0) {
            h.toast("请先选择仓库，才能筛选在库件");
            return;
        }

        snParent = isParent;
        snLineIdx = lineIdx;
        snNeed = need;
        snProductId = pid;
        snSelected.clear();
        snSelected.addAll(isParent ? fParentSns : ln.sns);
        snAvailable.clear();
        snAvailableLoaded = false;
        snBox = null;
        snEditText = null;

        LinearLayout c = k.col();
        snCountView = k.txt("", Kit.T_SM, th.TXT);
        if ("consume".equals(snModeCur)) {
            c.addView(k.txt("从本仓在库件中逐件勾选（最多 " + need + " 件）。也可用扫码枪扫入，"
                + "但只认这份在库清单里的件。", Kit.T_SM, th.SUB), k.full(10));
            snBox = k.col();
            c.addView(snBox, k.full(8));
        } else {
            c.addView(k.txt("录入 " + need + " 个新序列号（每行一个，或用逗号 / 空格分隔）。"
                + "产出件不能与已有序列号撞号，也不能从在库件里挑。", Kit.T_SM, th.SUB), k.full(10));
            snEditText = k.field("新序列号，如 ASM-2026-001");
            snEditText.setSingleLine(false);
            snEditText.setMinLines(4);
            snEditText.setGravity(Gravity.TOP);
            snEditText.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE
                | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
            snEditText.setText(joinSns(snSelected, "\n"));
            snEditText.addTextChangedListener(new Kit.SimpleWatcher() {
                @Override public void afterTextChanged(android.text.Editable e) { refreshSnCount(); }
            });
            c.addView(snEditText, k.full(10));
        }
        c.addView(snCountView, k.fullTop(8));
        c.addView(k.primaryBtn("确定（需 " + need + " 件）", this::confirmSn), k.fullTop(10));
        c.addView(k.textBtn("取消", th.DIM, h::hideSheet), k.fullTop(8));

        String title = (isParent ? "父件" : ("子件行 " + (lineIdx + 1))) + " · "
            + ("consume".equals(snModeCur) ? "耗用旧件" : "产出新件");
        // EDA51 硬件扫码：耗用模式只认候选清单，产出模式追加到输入框
        h.showSheet(title, "已选 / 需 " + need + " 件", c, this::onSnScan);
        refreshSnCount();
        if ("consume".equals(snModeCur)) {
            renderSnList();
            loadAvailable();
        }
    }

    private void loadAvailable() {
        final String path = "/api/serials/available?product_id=" + snProductId
            + "&warehouse_id=" + fWhId + "&status=instock&limit=200";
        h.bg(() -> {
            JSONArray a = null;
            String err = null;
            try { a = Api.get(h, path).optJSONArray("rows"); } catch (Exception e) { err = e.getMessage(); }
            final JSONArray aa = a;
            final String ee = err;
            h.ui(() -> {
                snAvailable.clear();
                for (int i = 0; aa != null && i < aa.length(); i++) {
                    JSONObject o = aa.optJSONObject(i);
                    if (o == null) continue;
                    String sn = o.optString("sn", "").trim().toUpperCase(Locale.ROOT);
                    if (!sn.isEmpty() && !snAvailable.contains(sn)) snAvailable.add(sn);
                }
                snAvailableLoaded = true;
                if (ee != null && snAvailable.isEmpty()) {
                    // 不静默失败：拿不到在库清单时明说，避免用户以为「没件可选」
                    h.toast("在库件加载失败：" + ee);
                }
                renderSnList();
            });
        });
    }

    private void renderSnList() {
        if (snBox == null) return;
        snBox.removeAllViews();
        if (!snAvailableLoaded) {
            snBox.addView(k.loadingRow("在库件加载中…"));
            return;
        }
        if (snAvailable.isEmpty()) {
            snBox.addView(k.emptyState(Ico.TAG, "该仓没有在库整机件",
                "请确认仓库与商品是否正确；已售 / 已耗用的件不会被列出。", null, null));
            return;
        }
        for (int i = 0; i < snAvailable.size(); i++) {
            final String sn = snAvailable.get(i);
            final boolean on = snSelected.contains(sn);
            snBox.addView(k.listRow(on ? Ico.CHECK_C : Ico.TAG, on ? th.OK : th.DIM,
                sn, on ? "已勾选 · 再点取消" : "在库 · 点击勾选", on ? "已选" : null,
                () -> toggleSn(sn)));
            snBox.addView(k.divider());
        }
    }

    private void toggleSn(String sn) {
        if (snSelected.contains(sn)) snSelected.remove(sn);
        else {
            if (snSelected.size() >= snNeed) { h.toast("最多选 " + snNeed + " 件"); return; }
            snSelected.add(sn);
        }
        renderSnList();
        refreshSnCount();
    }

    private void refreshSnCount() {
        if (snCountView == null) return;
        int n = "consume".equals(snModeCur)
            ? snSelected.size()
            : (snEditText == null ? 0 : normSns(snEditText.getText().toString()).size());
        snCountView.setText("已选 " + n + " / 需 " + snNeed + " 件"
            + (n == snNeed ? "　✓ 已配平" : "　（未配平不能确定）"));
        snCountView.setTextColor(n == snNeed ? th.OK : th.WARN);
    }

    private void onSnScan(String code) {
        String sn = code == null ? "" : code.trim().toUpperCase(Locale.ROOT);
        if (sn.isEmpty()) return;
        if ("consume".equals(snModeCur)) {
            if (!snAvailable.contains(sn)) { h.toast("该件不在本仓在库清单里：" + sn); return; }
            if (!snSelected.contains(sn)) toggleSn(sn);
        } else if (snEditText != null) {
            String cur = snEditText.getText().toString().trim();
            if (normSns(cur).contains(sn)) { h.toast("该序列号已在清单里：" + sn); return; }
            snEditText.setText(cur.isEmpty() ? sn : cur + "\n" + sn);
            snEditText.setSelection(snEditText.getText().length());
            refreshSnCount();
        }
    }

    private void confirmSn() {
        List<String> picked;
        if ("consume".equals(snModeCur)) {
            picked = new ArrayList<>(snSelected);
            if (picked.size() != snNeed) {
                h.toast("需选 " + snNeed + " 件，当前 " + picked.size() + " 件");
                return;
            }
        } else {
            String raw = snEditText == null ? "" : snEditText.getText().toString();
            picked = normSns(raw);
            if (picked.size() != snNeed) {
                h.toast("需录入 " + snNeed + " 件，当前 " + picked.size() + " 件（重复会自动去重）");
                return;
            }
        }
        if (snParent) {
            fParentSns.clear();
            fParentSns.addAll(picked);
        } else if (snLineIdx >= 0 && snLineIdx < fLines.size()) {
            Line ln = fLines.get(snLineIdx);
            ln.sns.clear();
            ln.sns.addAll(picked);
        }
        h.hideSheet();
        render(null);
    }

    // ============================================================
    //  提交（只建草稿）
    // ============================================================

    private int serialShort() {
        int n = 0;
        if (fParentTracked && intQty(fParentQty) > 0 && fParentSns.size() != intQty(fParentQty)) n++;
        for (Line l : fLines) {
            if (l.tracked && l.productId > 0 && intQty(l.qty) > 0 && l.sns.size() != intQty(l.qty)) n++;
        }
        return n;
    }

    private void submit() {
        if (fWhId <= 0) { h.toast("请选择作业仓库"); return; }
        if (fParentId <= 0) { h.toast("请选择父件商品"); return; }
        if (!(numOf(fParentQty) > 0)) { h.toast("父件数量必须大于 0"); return; }
        int shortCnt = serialShort();
        if (shortCnt > 0) {
            h.toast("有 " + shortCnt + " 项追踪件的整机件数与数量不一致，请逐项点「选择整机件」补齐");
            return;
        }
        final List<Line> valid = new ArrayList<>();
        Set<Long> seen = new LinkedHashSet<>();
        for (Line l : fLines) {
            if (l.productId <= 0 || !(numOf(l.qty) > 0)) continue;
            if (l.productId == fParentId) { h.toast("父件不能同时作为子件"); return; }
            if (!seen.add(l.productId)) { h.toast("子件商品不能重复"); return; }
            valid.add(l);
        }
        if (valid.isEmpty()) { h.toast("请至少添加一条子件明细"); return; }

        try {
            JSONObject body = new JSONObject();
            body.put("type", fType);
            body.put("warehouse_id", fWhId);
            body.put("parent_product_id", fParentId);
            body.put("parent_qty", numOf(fParentQty));
            body.put("note", fNote.trim());
            if (fParentTracked) body.put("parent_serial_nos", new JSONArray(fParentSns));
            JSONArray items = new JSONArray();
            for (Line l : valid) {
                JSONObject it = new JSONObject();
                it.put("product_id", l.productId);
                it.put("qty", numOf(l.qty));
                if (l.tracked) it.put("serial_nos", new JSONArray(l.sns));
                items.put(it);
            }
            body.put("items", items);
            h.bg(() -> {
                JSONObject res = null;
                Exception err = null;
                try { res = Api.post(h, "/api/assemble-orders", body); } catch (Exception e) { err = e; }
                final JSONObject rr = res;
                final Exception ee = err;
                h.ui(() -> {
                    if (ee != null) { h.toastErr(ee); return; }
                    creating = false;
                    h.toast("草稿已保存：" + (rr == null ? "" : rr.optString("code", ""))
                        + "　整机件要等「确认过账」才回写");
                    load();
                    if (rr != null && rr.optLong("id", 0) > 0) detail(rr.optLong("id", 0));
                });
            });
        } catch (Exception e) {
            h.toast("明细组装失败，请重试");
        }
    }

    // ============================================================
    //  小工具
    // ============================================================

    private void bind(EditText et, Consumer<String> setter) {
        et.addTextChangedListener(new Kit.SimpleWatcher() {
            @Override public void afterTextChanged(android.text.Editable e) {
                setter.accept(e.toString());
                updateHints();
            }
        });
    }

    private static double numOf(String s) {
        try { return Double.parseDouble(s == null ? "" : s.trim()); } catch (Exception e) { return 0; }
    }

    private static int intQty(String s) { return (int) Math.round(numOf(s)); }

    private static String trim(double v) {
        if (Math.abs(v - Math.rint(v)) < 0.005) return String.valueOf((long) Math.rint(v));
        return String.format(Locale.CHINA, "%.2f", v);
    }

    private static String time(long ms) {
        if (ms <= 0) return "";
        try { return new SimpleDateFormat("MM-dd HH:mm", Locale.CHINA).format(new Date(ms)); }
        catch (Exception e) { return ""; }
    }

    private static String snText(JSONArray a) {
        if (a == null || a.length() == 0) return "未指定";
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < a.length(); i++) {
            if (i > 0) sb.append("、");
            sb.append(a.optString(i, ""));
        }
        return sb.toString();
    }

    private static String joinSns(List<String> a, String sep) {
        StringBuilder sb = new StringBuilder();
        for (String s : a) {
            if (sb.length() > 0) sb.append(sep);
            sb.append(s);
        }
        return sb.toString();
    }
}
