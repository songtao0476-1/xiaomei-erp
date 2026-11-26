package com.xiaomei.erp;

import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.net.URLEncoder;
import java.util.ArrayList;
import java.util.List;

/**
 * AI 一句话开单 · v1.9.8
 *
 * 定位：把 v3.42 起已在网页端上线的「AI 一句话开单」搬进手机端 —— 站在客户面前时，
 * 最自然的开单方式就是「说一句」，而不是在手机上逐项挑商品、敲数量。
 *
 * 后端三段链路（契约逐字段对齐 worker/src/aiorder.js）：
 *   ① POST /api/ai/order-draft            自然语言 → 草稿预览（只解析匹配，不落库）
 *   ② POST /api/ai/order-draft/commit     确认草稿 → 生成 draft 单（复用 createSale / createPurchase）
 *   ③ POST /api/ai/order-draft/quick-create + POST /api/ai/aliases  就地建档与别名自学习
 *
 * 三条后端口径，界面如实呈现、不粉饰：
 *   ① 解析分两级：**规则解析优先，规则解不出明细才调 Workers AI 兜底**（后端 aiorder.js 顶部注释
 *      明写「避免每句话都烧一次模型推理；AI 失败时静默回落规则结果」）。故「引擎」徽标必须区分
 *      rule / ai —— 让用户知道自己这句话是被规则还是被模型读懂的；
 *   ② 明细行三态：matched（已对上档案）/ ambiguous（多候选待挑）/ missing（库里没有）。
 *      后两种必须当场可修（挑候选 / 就地建档），否则用户只能干看着草稿发呆；
 *   ③ 落库产物是 **draft 草稿**：未确认前不影响库存与账目。确认出库仍需另行完成 ——
 *      商品若启用序列号追踪，确认时会要求逐件指定序列号，届时引导到开单页挂 SN。
 *
 * 顺带做一件「越用越准」的事：用户挑完候选 / 建完档，把口述原名记成别名（/api/ai/aliases），
 * 下次同一句口述直接命中 —— 这是后端 v3.43 就备好的闭环，手机端不接等于白做。
 */
public class ScreenAiOrder {

    private final MainActivity h;
    private final Kit k;
    private final XTheme th;

    /** 输入区 */
    private EditText textEt;
    /** 类型胶囊容器：单独重建，避免整页重绘把用户已输入的内容冲掉 */
    private LinearLayout typeChips;
    /** 结果区容器：每次重绘整体重建 */
    private LinearLayout resultBox;

    /** 单据类型："" 跟随自动识别 | "sale" | "purchase" */
    private String type = "";
    /** 本次解析的原文（就地建档 / 别名自学习要带上，作为「老板原话」留痕） */
    private String rawText = "";
    private boolean parsed = false;

    // ==================== 草稿态（可编辑） ====================
    private long whId = 0;
    private String whName = "";
    private long partyId = 0;
    private String partyName = "";
    /** 口述里的往来单位名（用于候选挑选与别名学习） */
    private String partyQuery = "";
    private JSONArray partyCands = new JSONArray();
    private String note = "";
    private final List<JSONObject> lines = new ArrayList<>();
    private JSONArray warns = new JSONArray();
    private String engine = "";
    private String source = "";
    private String repeatLabel = "";

    public static View build(MainActivity h) {
        return new ScreenAiOrder(h).assemble();
    }

    private ScreenAiOrder(MainActivity host) { h = host; k = host.k; th = host.th; }

    // ============================================================
    //  骨架
    // ============================================================

    private View assemble() {
        LinearLayout root = k.page();
        root.setPadding(k.dp(16), k.dp(12), k.dp(16), k.dp(14));

        // —— 标题卡 ——
        LinearLayout hero = k.card();
        LinearLayout hr = k.row();
        LinearLayout.LayoutParams bp = new LinearLayout.LayoutParams(k.dp(40), k.dp(40));
        bp.rightMargin = k.dp(12);
        hr.addView(IconView.badge(h, Ico.SPARKLES, th.ACC, th.accSoft(), 40, 0.52f), bp);
        LinearLayout hc = k.col();
        hc.addView(k.strong("AI 一句话开单", Kit.T_H3, th.TXT));
        hc.addView(k.txt("说一句人话，自动配商品、算数量、带价格", Kit.T_MICRO, th.DIM));
        hr.addView(hc, new LinearLayout.LayoutParams(0, -2, 1f));
        hero.addView(hr);
        hero.addView(k.divider(), k.fullTop(12));
        TextView eg = k.txt("例：「给甲机械厂开单：2个滤芯 单价50，4件轴承6204」", Kit.T_MICRO, th.SUB);
        eg.setPadding(0, k.dp(10), 0, 0);
        hero.addView(eg);
        TextView eg2 = k.txt("或：「照上次来一遍」（按该客户上一张已确认单原样复购）", Kit.T_MICRO, th.SUB);
        eg2.setPadding(0, k.dp(4), 0, 0);
        hero.addView(eg2);
        root.addView(hero, k.full(12));

        // —— 单据类型 ——
        root.addView(k.sectionHeader("单据类型", "默认自动识别「采购/销售」语气"), k.full(6));
        typeChips = k.row();
        root.addView(typeChips, k.full(12));
        renderTypeChips();

        // —— 输入 ——
        root.addView(k.sectionHeader("开单内容", "越具体越准：带上数量、单价、客户名"), k.full(6));
        LinearLayout icard = k.card();
        textEt = k.field("例如：给甲机械厂开单，2个滤芯 单价50，4件轴承6204");
        textEt.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE);
        textEt.setMinLines(3);
        textEt.setGravity(Gravity.TOP | Gravity.START);
        icard.addView(textEt, k.full(10));
        // 常用说法一键填入：降低「不知道能怎么说」的门槛
        LinearLayout schips = k.row();
        schips.addView(k.chip("给甲机械厂 2个滤芯", false, () -> fill("给甲机械厂开单，2个滤芯 单价50")));
        schips.addView(k.chip("照上次来一遍", false, () -> fill("照上次来一遍")));
        schips.addView(k.chip("采购 20套密封圈", false, () -> fill("向华东轴承采购20套密封圈")));
        root.addView(schips, k.fullTop(10));
        root.addView(icard, k.full(12));

        root.addView(k.primaryBtn("✦ 解析成草稿", this::doParse), k.full(12));

        // —— 结果区 ——
        resultBox = k.col();
        root.addView(resultBox, k.full(0));
        renderResult();

        return k.scroll(root);
    }

    private void renderTypeChips() {
        if (typeChips == null) return;
        typeChips.removeAllViews();
        typeChips.addView(k.chip("自动识别", type.isEmpty(), () -> setType("")));
        typeChips.addView(k.chip("销售出库", "sale".equals(type), () -> setType("sale")));
        typeChips.addView(k.chip("采购入库", "purchase".equals(type), () -> setType("purchase")));
    }

    /**
     * 切类型只重建胶囊条（整页重绘会把用户已输入的内容与已解析的草稿一起冲掉）。
     * 已解析过则自动重解析 —— 否则会出现「销售的语气配着采购的单头」这种自相矛盾的草稿。
     */
    private void setType(String t) {
        if (t.equals(type)) return;
        type = t;
        renderTypeChips();
        if (parsed && textEt != null && !textEt.getText().toString().trim().isEmpty()) doParse();
    }

    private void fill(String s) {
        if (textEt != null) textEt.setText(s);
    }

    // ============================================================
    //  ① 解析
    // ============================================================

    private void doParse() {
        final String text = textEt == null ? "" : textEt.getText().toString().trim();
        if (text.isEmpty()) { h.toast("请先输入开单内容"); return; }
        rawText = text;
        h.bg(() -> {
            try {
                JSONObject body = new JSONObject();
                body.put("text", text);
                if (!type.isEmpty()) body.put("type", type);
                final JSONObject r = Api.post(h, "/api/ai/order-draft", body);
                h.ui(() -> {
                    loadDraft(r);
                    h.toast(r.optString("engine").equals("ai") ? "已由 AI 解析成草稿" : "已按规则解析成草稿");
                });
            } catch (Exception e) {
                h.ui(() -> h.toast(explain(e)));
            }
        });
    }

    /** 把后端草稿灌进本地可编辑态（不直接引用返回对象，避免改到缓存） */
    private void loadDraft(JSONObject r) {
        parsed = true;
        engine = r.optString("engine", "rule");
        source = r.optString("source", "");
        warns = r.optJSONArray("warnings") == null ? new JSONArray() : r.optJSONArray("warnings");
        note = r.optString("note", "");
        partyQuery = r.optString("party_query", "");
        partyCands = r.optJSONArray("party_candidates") == null ? new JSONArray() : r.optJSONArray("party_candidates");

        JSONObject party = r.optJSONObject("party");
        partyId = party == null ? 0 : party.optLong("id");
        partyName = party == null ? "" : party.optString("name");

        JSONObject wh = r.optJSONObject("warehouse");
        whId = wh == null ? 0 : wh.optLong("id");
        whName = wh == null ? "" : wh.optString("name");

        // 若前端显式选了类型，就以用户选的为准（后端按文本推断，用户可覆盖）
        String t = r.optString("type", "sale");
        if (!type.isEmpty()) t = type;
        type = t;

        repeatLabel = "";
        JSONObject rep = r.optJSONObject("repeat");
        if (rep != null) {
            repeatLabel = "照上次单 " + rep.optString("code", "")
                + "（" + rep.optInt("days_ago", 0) + " 天前）";
        }

        lines.clear();
        JSONArray its = r.optJSONArray("items");
        if (its != null) {
            for (int i = 0; i < its.length(); i++) {
                JSONObject o = its.optJSONObject(i);
                if (o == null) continue;
                JSONObject ln = new JSONObject();
                try {
                    ln.put("pid", o.optLong("product_id"));
                    // name = 用户口述的说法；pname = 实际对上的档案名。两者都要留：
                    // 只显示口述名，用户无法核验这行到底挂到了哪个商品（尤其口述是「滤芯」这类简称时）。
                    ln.put("name", o.optString("name", ""));
                    ln.put("pname", o.optString("product_name", ""));
                    ln.put("alias", o.optBoolean("alias_hit", false));
                    ln.put("qty", Math.max(1, o.optInt("qty", 1)));
                    ln.put("price", o.optDouble("price", 0));
                    ln.put("unit", o.optString("unit", "个"));
                    ln.put("spec", o.optString("product_spec", ""));
                    ln.put("sku", o.optString("sku", ""));
                    ln.put("status", o.optString("status", "matched"));
                    ln.put("src", o.optString("price_source", ""));
                    ln.put("cands", o.optJSONArray("candidates") == null ? new JSONArray() : o.optJSONArray("candidates"));
                } catch (Exception ignore) { }
                lines.add(ln);
            }
        }
        renderResult();
    }

    // ============================================================
    //  ② 结果渲染
    // ============================================================

    private void renderResult() {
        if (resultBox == null) return;
        resultBox.removeAllViews();
        if (!parsed) {
            resultBox.addView(k.emptyState(Ico.SPARKLES, "还没有草稿",
                "输入一句开单内容，点「解析成草稿」；解析只做匹配，不会直接落库。", null, null));
            return;
        }

        // —— 引擎 / 来源徽标 ——
        LinearLayout badgeRow = k.row();
        boolean ai = "ai".equals(engine);
        badgeRow.addView(k.badge(ai ? "AI 解析" : "规则解析", ai ? th.BLUE : th.OK));
        if ("last_order".equals(source)) badgeRow.addView(k.badge("照上次复购", th.ACC));
        if ("repeat_empty".equals(source)) badgeRow.addView(k.badge("无历史单", th.WARN));
        badgeRow.addView(k.tag("草稿 · 未落库", th.DIM));
        resultBox.addView(badgeRow, k.full(10));

        // —— 警告（后端如实说明「哪句话没读懂」，不要吞掉） ——
        if (warns.length() > 0) {
            LinearLayout wc = k.card();
            wc.setBackground(k.softBlock(th.WARN, Kit.R_CARD));
            for (int i = 0; i < warns.length(); i++) {
                String w = warns.optString(i, "");
                if (w.isEmpty()) continue;
                TextView wt = k.txt("· " + w, Kit.T_MICRO, th.WARN);
                wt.setPadding(0, k.dp(2), 0, k.dp(2));
                wc.addView(wt);
            }
            resultBox.addView(wc, k.full(10));
        }
        if (!repeatLabel.isEmpty()) {
            TextView rt = k.txt("已按「" + repeatLabel + "」生成，数量与价格均可改。", Kit.T_MICRO, th.SUB);
            resultBox.addView(rt, k.full(8));
        }

        // —— 单头 ——
        resultBox.addView(k.sectionHeader("单据信息", "点行可改"), k.full(6));
        LinearLayout head = k.card();
        head.addView(headRow(Ico.SWAP, "单据类型",
            "purchase".equals(type) ? "采购入库（点击切换）" : "销售出库（点击切换）", false, this::toggleType), k.full(0));
        head.addView(k.divider());
        head.addView(headRow(Ico.WAREHOUSE, "仓库", whName.isEmpty() ? "必选，点击选择" : whName, whId == 0,
            this::pickWarehouse), k.full(0));
        head.addView(k.divider());
        String pv = partyId != 0 ? partyName
            : (partyQuery.isEmpty() ? "散客 / 不记名（点击选择）" : "「" + partyQuery + "」未对上档案，点击选择");
        head.addView(headRow(Ico.USER, "purchase".equals(type) ? "供应商" : "客户", pv, false, this::pickParty), k.full(0));
        head.addView(k.divider());
        head.addView(headRow(Ico.EDIT, "备注", note.isEmpty() ? "选填" : note, false, this::editNote), k.full(0));
        resultBox.addView(head, k.full(12));

        // —— 口述单位有多个候选 → 当场挑，挑完记别名 ——
        if (partyId == 0 && !partyQuery.isEmpty() && partyCands.length() > 0) {
            resultBox.addView(k.sectionHeader("「" + partyQuery + "」匹配到多个档案", "选一个，下次直接命中"), k.full(6));
            LinearLayout pc = k.card();
            for (int i = 0; i < partyCands.length(); i++) {
                final JSONObject o = partyCands.optJSONObject(i);
                if (o == null) continue;
                pc.addView(k.listRow(Ico.USER, th.BLUE, o.optString("name"), "点击选为本次" +
                    ("purchase".equals(type) ? "供应商" : "客户"), null,
                    () -> pickPartyCandidate(o.optLong("id"), o.optString("name"))), k.full(0));
            }
            resultBox.addView(pc, k.full(12));
        }

        // —— 明细 ——
        int need = 0;
        for (JSONObject ln : lines) if (ln.optLong("pid") == 0) need++;
        resultBox.addView(k.sectionHeader("明细 " + lines.size() + " 项",
            need > 0 ? "有 " + need + " 项待确认商品" : "点行可改价改量"), k.full(6));
        if (lines.isEmpty()) {
            resultBox.addView(k.emptyState(Ico.BOX, "没有解析出商品",
                "换一种说法再试，或点右上角「表单开单」逐项录入。", null, null));
        } else {
            for (int i = 0; i < lines.size(); i++) {
                final int idx = i;
                resultBox.addView(lineCard(idx), k.full(8));
            }
        }

        // —— 合计 + 提交 ——
        double total = 0;
        for (JSONObject ln : lines) total += ln.optDouble("price", 0) * ln.optInt("qty", 1);
        LinearLayout tr = k.row();
        tr.addView(k.txt("合计金额", Kit.T_SM, th.SUB), new LinearLayout.LayoutParams(0, -2, 1f));
        tr.addView(k.num(k.money(total), 22f, th.ACC, true));
        resultBox.addView(tr, k.fullTop(14));

        boolean ok = whId != 0 && !lines.isEmpty() && need == 0;
        TextView btn = k.primaryBtn("生成草稿单", this::doCommit);
        btn.setAlpha(ok ? 1f : 0.55f);
        btn.setEnabled(ok);
        resultBox.addView(btn, k.full(10));
        if (!ok) {
            String why = whId == 0 ? "请先选择仓库" : (lines.isEmpty() ? "明细为空" : "还有 " + need + " 项商品未确认");
            resultBox.addView(k.txt("暂不可提交：" + why, Kit.T_MICRO, th.WARN), k.full(2));
        }
        resultBox.addView(k.txt("生成的是 draft 草稿，未确认前不影响库存与账目。", Kit.T_MICRO, th.DIM), k.full(6));
        resultBox.addView(k.textBtn("清空重来", th.DIM, () -> {
            parsed = false; lines.clear(); rawText = ""; repeatLabel = "";
            whId = 0; whName = ""; partyId = 0; partyName = ""; partyQuery = ""; note = "";
            partyCands = new JSONArray(); warns = new JSONArray();
            if (textEt != null) textEt.setText("");
            renderResult();
        }), k.fullTop(10));
    }

    private View headRow(String icon, String label, String value, boolean warn, Runnable r) {
        LinearLayout row = k.row();
        row.setPadding(k.dp(2), k.dp(11), k.dp(2), k.dp(11));
        LinearLayout.LayoutParams bp = new LinearLayout.LayoutParams(k.dp(30), k.dp(30));
        bp.rightMargin = k.dp(10);
        row.addView(IconView.badge(h, icon, warn ? th.WARN : th.DIM,
            XTheme.alpha(warn ? th.WARN : th.DIM, th.light ? 0.12f : 0.17f), 30, 0.5f), bp);
        row.addView(k.txt(label, Kit.T_SM, th.SUB), new LinearLayout.LayoutParams(k.dp(64), -2));
        TextView v = k.strong(value, Kit.T_SM, warn ? th.WARN : th.TXT);
        v.setSingleLine(true);
        v.setEllipsize(android.text.TextUtils.TruncateAt.END);
        row.addView(v, new LinearLayout.LayoutParams(0, -2, 1f));
        row.addView(IconView.of(h, Ico.CHEV_R, th.DIM, k.dp(16)));
        k.tap(row, Kit.R_CTRL, r);
        return row;
    }

    private void toggleType() {
        type = "purchase".equals(type) ? "sale" : "purchase";
        renderResult();
    }

    // ============================================================
    //  ③ 明细行（三态）
    // ============================================================

    private View lineCard(final int idx) {
        final JSONObject ln = lines.get(idx);
        final String st = ln.optString("status", "matched");
        LinearLayout card = k.card();
        card.setPadding(k.dp(14), k.dp(12), k.dp(14), k.dp(12));

        // 行头：名称 + 状态标
        // matched 行主显「档案名」而非口述名 —— 让用户一眼核验这行挂到了哪个商品；
        // 口述说法另起一行保留（口述名 != 档案名时才显示），既是核对依据也是别名学习来源。
        final String spoken = ln.optString("name", "（未命名）");
        final String archive = ln.optString("pname", "");
        final boolean matched = !"ambiguous".equals(st) && !"missing".equals(st);
        final String title = (matched && !archive.isEmpty()) ? archive : spoken;
        LinearLayout top = k.row();
        TextView nm = k.strong(title, Kit.T_SM, th.TXT);
        nm.setSingleLine(true);
        nm.setEllipsize(android.text.TextUtils.TruncateAt.END);
        top.addView(nm, new LinearLayout.LayoutParams(0, -2, 1f));
        if ("ambiguous".equals(st)) top.addView(k.badge("待挑选", th.WARN));
        else if ("missing".equals(st)) top.addView(k.badge("未建档", th.DANGER));
        else {
            if (ln.optBoolean("alias", false)) top.addView(k.badge("别名命中", th.BLUE));
            if (!ln.optString("sku").isEmpty()) top.addView(k.tag(ln.optString("sku"), th.DIM));
        }
        card.addView(top);

        if (matched && !archive.isEmpty() && !archive.equals(spoken)) {
            TextView said = k.txt("口述「" + spoken + "」→ 已对上档案", Kit.T_MICRO, th.DIM);
            said.setPadding(0, k.dp(3), 0, 0);
            card.addView(said);
        }

        // 规格 / 数量 × 单价
        if (!ln.optString("spec").isEmpty()) {
            TextView sp = k.txt(ln.optString("spec"), Kit.T_MICRO, th.DIM);
            sp.setPadding(0, k.dp(3), 0, 0);
            card.addView(sp);
        }
        int qty = ln.optInt("qty", 1);
        double price = ln.optDouble("price", 0);
        LinearLayout meta = k.row();
        meta.setPadding(0, k.dp(6), 0, 0);
        meta.addView(k.txt(qty + " " + ln.optString("unit", "个") + " × " + k.money(price)
            + "　= " + k.money(price * qty), Kit.T_MICRO, th.SUB),
            new LinearLayout.LayoutParams(0, -2, 1f));
        String srcLabel = priceSourceLabel(ln.optString("src", ""));
        if (!srcLabel.isEmpty()) meta.addView(k.tag(srcLabel, th.BLUE));
        card.addView(meta);

        // 三态动作
        if ("ambiguous".equals(st)) {
            JSONArray cs = ln.optJSONArray("cands");
            LinearLayout box = k.col();
            box.setPadding(0, k.dp(10), 0, 0);
            if (cs != null) {
                for (int i = 0; i < cs.length(); i++) {
                    final JSONObject c = cs.optJSONObject(i);
                    if (c == null) continue;
                    String sub = c.optString("spec", "");
                    if (sub.isEmpty()) sub = c.optString("sku", "");
                    box.addView(k.listRow(Ico.BOX, th.WARN, c.optString("name"),
                        sub.isEmpty() ? "点击确认为此商品" : sub, null,
                        () -> chooseProduct(idx, c.optLong("id"), c.optString("name"), 0)), k.full(0));
                }
            }
            card.addView(box);
        } else if ("missing".equals(st)) {
            LinearLayout ops = k.row();
            ops.setPadding(0, k.dp(10), 0, 0);
            ops.addView(k.textBtn("＋ 就地建档", th.ACC, () -> quickCreate(idx)),
                new LinearLayout.LayoutParams(0, -2, 1f));
            ops.addView(k.textBtn("从商品库挑选", th.BLUE, () -> browseProduct(idx)),
                new LinearLayout.LayoutParams(0, -2, 1f));
            card.addView(ops);
            card.addView(k.txt("建档会顺手把「" + ln.optString("name") + "」记成别名，下次同一说法直接命中。",
                Kit.T_MICRO, th.DIM), k.fullTop(6));
        } else {
            LinearLayout ops = k.row();
            ops.setPadding(0, k.dp(10), 0, 0);
            TextView ei = k.strong("改价 / 改量", Kit.T_MICRO, th.ACC_HI);
            ei.setBackground(k.softPill(th.ACC));
            ei.setPadding(k.dp(11), k.dp(6), k.dp(11), k.dp(6));
            k.tap(ei, Kit.R_PILL, () -> editLine(idx));
            ops.addView(ei);
            ops.addView(new View(h), new LinearLayout.LayoutParams(0, 1, 1f));
            TextView del = k.txt("移除此行", Kit.T_MICRO, th.DANGER);
            k.tap(del, Kit.R_CTRL, () -> { lines.remove(idx); renderResult(); });
            ops.addView(del);
            card.addView(ops);
        }
        return card;
    }

    private String priceSourceLabel(String src) {
        if (src == null) return "";
        switch (src) {
            case "user":            return "口述价";
            case "tier_price":      return "客户价";
            case "sale_price":      return "售价";
            case "cost_price":      return "成本价";
            case "last_shipment":   return "上次出货价";
            default:                return "";
        }
    }

    /** 改价改量：现场议价是刚需 */
    private void editLine(final int idx) {
        final JSONObject ln = lines.get(idx);
        LinearLayout c = k.col();
        c.addView(k.txt(ln.optString("name"), Kit.T_SM, th.SUB), k.full(12));
        final EditText qe = k.field("数量");
        qe.setInputType(InputType.TYPE_CLASS_NUMBER);
        qe.setText(String.valueOf(ln.optInt("qty", 1)));
        final EditText pe = k.field("单价（元）");
        pe.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        pe.setText(String.valueOf(ln.optDouble("price", 0)));
        c.addView(k.strong("数量", Kit.T_CAP, th.SUB), k.full(6));
        c.addView(qe, k.full(12));
        c.addView(k.strong("单价", Kit.T_CAP, th.SUB), k.full(6));
        c.addView(pe, k.full(16));
        c.addView(k.primaryBtn("保存修改", () -> {
            try {
                int q = (int) Double.parseDouble(orZero(qe.getText().toString()));
                double p = Double.parseDouble(orZero(pe.getText().toString()));
                if (q < 1) { h.toast("数量至少为 1"); return; }
                if (p < 0) { h.toast("单价不能为负"); return; }
                ln.put("qty", q);
                ln.put("price", p);
                ln.put("src", "user");           // 人工改过 → 价源标注如实变成「口述价/手工价」
            } catch (Exception ignore) { }
            h.hideSheet();
            renderResult();
        }), k.full(0));
        h.showSheet("修改明细", "提货量与成交单价", c);
    }

    private static String orZero(String s) {
        return s == null || s.trim().isEmpty() ? "0" : s.trim();
    }

    // ============================================================
    //  ④ 未对上档案：挑候选 / 就地建档 / 检索商品库
    // ============================================================

    /** 用户从候选里选定商品 → 回填该行 + 记住别名 */
    private void chooseProduct(final int idx, long pid, String name, double price) {
        final JSONObject ln = lines.get(idx);
        final String spoken = ln.optString("name", "");
        try {
            ln.put("pid", pid);
            ln.put("name", name);
            if (price > 0) ln.put("price", price);
            ln.put("status", "matched");
            ln.put("cands", new JSONArray());
        } catch (Exception ignore) { }
        h.hideSheet();
        renderResult();
        if (!spoken.isEmpty() && !spoken.equals(name)) learnAlias("product", pid, spoken);
    }

    /** 找不到就跳去商品页新建的路子被砍掉：直接在草稿里建档并回填 */
    private void quickCreate(final int idx) {
        final JSONObject ln = lines.get(idx);
        final String name = ln.optString("name", "").trim();
        if (name.isEmpty()) { h.toast("商品名称为空，无法建档"); return; }
        h.bg(() -> {
            try {
                JSONObject b = new JSONObject();
                b.put("scope", "product");
                b.put("name", name);
                b.put("alias", name);
                b.put("raw", rawText);
                b.put("type", type);
                b.put("unit", ln.optString("unit", "个"));
                b.put("price", ln.optDouble("price", 0));
                final JSONObject r = Api.post(h, "/api/ai/order-draft/quick-create", b);
                h.ui(() -> {
                    try {
                        ln.put("pid", r.optLong("id"));
                        ln.put("name", r.optString("name", name));
                        ln.put("unit", r.optString("unit", ln.optString("unit", "个")));
                        double p = "purchase".equals(type) ? r.optDouble("cost_price", 0) : r.optDouble("sale_price", 0);
                        if (ln.optDouble("price", 0) <= 0 && p > 0) ln.put("price", p);
                        ln.put("status", "matched");
                        ln.put("cands", new JSONArray());
                    } catch (Exception ignore) { }
                    renderResult();
                    h.toast(r.optBoolean("created") ? "✓ 已建档：" + name
                        + (r.optBoolean("alias_saved") ? "（已记住该说法）" : "")
                        : "已复用同名档案：" + name);
                });
            } catch (Exception e) {
                h.ui(() -> h.toast(explain(e)));
            }
        });
    }

    /** 从商品库检索（带上口述名做初筛，命中率高；用户也可清空重搜） */
    private void browseProduct(final int idx) {
        final JSONObject ln = lines.get(idx);
        final String q = enc(ln.optString("name", ""));
        h.pickEntity("选择商品", "/api/products?pageSize=60&q=" + q, "name", "sku",
            0, false, null, (id, name) -> {
                final String spoken = ln.optString("name", "");
                try {
                    ln.put("pid", id);
                    ln.put("name", name);
                    ln.put("status", "matched");
                    ln.put("cands", new JSONArray());
                } catch (Exception ignore) { }
                renderResult();
                if (!spoken.isEmpty() && !spoken.equals(name)) learnAlias("product", id, spoken);
            });
    }

    /** 别名自学习：记住「老板的口述名 → 档案」。失败静默 —— 记忆是增强，不该拦住开单。 */
    private void learnAlias(String scope, long refId, String alias) {
        try {
            JSONObject b = new JSONObject();
            b.put("scope", scope);
            b.put("ref_id", refId);
            b.put("alias", alias);
            b.put("raw", rawText);
            h.bg(() -> {
                try {
                    JSONObject r = Api.post(h, "/api/ai/aliases", b);
                    if (r.optBoolean("ok")) h.ui(() -> h.toast("已记住「" + alias + "」→ 该" +
                        ("product".equals(scope) ? "商品" : "单位") + "，下次直接命中"));
                } catch (Exception ignore) { }
            });
        } catch (Exception ignore) { }
    }

    // ============================================================
    //  ⑤ 单头编辑
    // ============================================================

    private void pickWarehouse() {
        h.pickEntity("选择仓库", "/api/warehouses", "name", "location", whId, false, null,
            (id, name) -> { whId = id; whName = name; renderResult(); });
    }

    private void pickParty() {
        boolean pur = "purchase".equals(type);
        h.pickEntity(pur ? "选择供应商" : "选择客户", pur ? "/api/suppliers" : "/api/customers",
            "name", "phone", partyId, !pur, "散客 / 不记名", (id, name) -> {
                partyId = id; partyName = name;
                renderResult();
                // 口述名与所选档案不同 → 记住这次对应关系（下次同一说法直接命中）
                if (id != 0 && !partyQuery.isEmpty() && !partyQuery.equals(name)) {
                    learnAlias(pur ? "supplier" : "customer", id, partyQuery);
                }
            });
    }

    private void pickPartyCandidate(long id, String name) {
        partyId = id;
        partyName = name;
        renderResult();
        boolean pur = "purchase".equals(type);
        if (!partyQuery.isEmpty() && !partyQuery.equals(name)) {
            learnAlias(pur ? "supplier" : "customer", id, partyQuery);
        }
    }

    private void editNote() {
        LinearLayout c = k.col();
        final EditText ne = k.field("备注：收货信息、约定等");
        ne.setText(note);
        c.addView(ne, k.full(14));
        c.addView(k.primaryBtn("保存", () -> {
            note = ne.getText().toString().trim();
            h.hideSheet();
            renderResult();
        }), k.full(0));
        h.showSheet("备注", null, c);
    }

    // ============================================================
    //  ⑥ 落库
    // ============================================================

    private void doCommit() {
        if (whId == 0) { h.toast("请先选择仓库"); return; }
        if (lines.isEmpty()) { h.toast("明细为空"); return; }
        for (JSONObject ln : lines) {
            if (ln.optLong("pid") == 0) { h.toast("还有商品未确认：" + ln.optString("name")); return; }
        }
        h.bg(() -> {
            try {
                JSONObject b = new JSONObject();
                b.put("type", type);
                b.put("warehouse_id", whId);
                if (partyId != 0) b.put("party_id", partyId);
                if (!note.isEmpty()) b.put("note", note);
                JSONArray items = new JSONArray();
                for (JSONObject ln : lines) {
                    JSONObject it = new JSONObject();
                    it.put("product_id", ln.optLong("pid"));
                    it.put("qty", ln.optInt("qty", 1));
                    it.put("price", ln.optDouble("price", 0));
                    it.put("unit", ln.optString("unit", ""));
                    items.put(it);
                }
                b.put("items", items);
                final JSONObject r = Api.post(h, "/api/ai/order-draft/commit", b);
                h.ui(() -> afterCommit(r));
            } catch (Exception e) {
                h.ui(() -> h.toast(explain(e)));
            }
        });
    }

    private void afterCommit(JSONObject r) {
        final long id = r.optLong("id");
        final String code = r.optString("code", "");
        final boolean pur = "purchase".equals(r.optString("type", type));
        LinearLayout c = k.col();
        LinearLayout card = k.card();
        card.addView(k.kvRow("草稿单号", code.isEmpty() ? ("#" + id) : code));
        card.addView(k.kvRow("类型", pur ? "采购入库" : "销售出库"));
        card.addView(k.kvRow("明细", lines.size() + " 项"));
        card.addView(k.kvRow("金额", k.money(r.optDouble("total", 0))));
        c.addView(card, k.full(12));
        c.addView(k.txt("这是 draft 草稿，尚未影响库存与账目。", Kit.T_MICRO, th.WARN), k.full(12));
        c.addView(k.primaryBtn(pur ? "立即确认入库" : "立即确认出库", () -> {
            h.hideSheet();
            confirmOrder(id, pur);
        }), k.full(0));
        c.addView(k.ghostBtn("稍后处理（到网页端确认）", () -> {
            h.hideSheet();
            parsed = false; lines.clear(); renderResult();
            h.toast("草稿单 " + (code.isEmpty() ? ("#" + id) : code) + " 已保留");
        }), k.fullTop(10));
        h.showSheet("草稿单已生成", code, c);
    }

    /**
     * 立即确认：直接复用网页端同一套确认接口。
     * 注意：若商品启用了序列号追踪，后端会回 serial_required —— 这不是 bug，是数据完整性设计，
     * 如实告知并引导到「开单页」逐件挂序列号，绝不悄悄 force 绕过。
     */
    private void confirmOrder(final long id, final boolean pur) {
        h.bg(() -> {
            try {
                // v3.99：AI 开单确认同样要读回执告警（件未回写等），否则用户以为整单已彻底结清
                final String warn = Api.receiptWarn(pur
                    ? Api.postNoBody(h, "/api/purchases/" + id + "/confirm")
                    : Api.postNoBody(h, "/api/sales/" + id + "/confirm"));
                h.ui(() -> {
                    parsed = false; lines.clear(); renderResult();
                    if (warn != null) h.toast(warn);
                    else h.toast(pur ? "✓ 已确认入库" : "✓ 已确认出库");
                });
            } catch (Exception e) {
                h.ui(() -> h.toast(pur
                    ? ("确认入库失败：" + explain(e))
                    : ("确认出库失败：" + explain(e))));
            }
        });
    }

    // ============================================================
    //  字典 / 工具
    // ============================================================

    /** 常见的后端错误码 → 人话。已含中文的消息原样透传。 */
    private String explain(Exception e) {
        String m = e == null || e.getMessage() == null ? "" : e.getMessage();
        switch (m) {
            case "workspace_not_opened": return "账套尚未开通，请先到网页端完成初始化";
            case "no_permission":        return "当前账号没有该操作权限";
            case "workspace_required":   return "请先选择账套";
            case "serial_required":      return "该商品启用了序列号追踪，请到「开单页」逐件挂序列号后再出库";
            case "insufficient":         return "库存不足，无法出库";
            default:                     return m.isEmpty() ? "操作失败，请重试" : m;
        }
    }

    private static String enc(String s) {
        try { return URLEncoder.encode(s == null ? "" : s, "UTF-8"); } catch (Exception e) { return ""; }
    }
}
