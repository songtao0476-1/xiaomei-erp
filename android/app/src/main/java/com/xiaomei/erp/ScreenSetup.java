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

/**
 * 开账引导 · 三步就绪
 *
 * 原版是两页式向导（仓库 → 商品），中途退出会丢上下文。
 * 现改为单页三段式：① 建仓库（必做）② 录商品（可选）③ 期初库存（可选），
 * 底部常驻「确认开账」，进度随时可见；每完成一段卡片自动打勾。
 */
public class ScreenSetup {

    private static final String[][] STEPS = {
        {"建仓库", "至少一个仓库 / 网点，库存按仓归集"},
        {"录商品", "先建几个常用货品即可开张，后续可批量补录"},
        {"期初库存", "有存量就录，没有可直接开账"}
    };

    private final MainActivity h;
    private final Kit k;
    private final XTheme th;

    private final List<String> pendingProducts = new ArrayList<>();
    private LinearLayout whBox, stepBox;
    private int whCount = 0;

    public static View build(MainActivity h) {
        return new ScreenSetup(h).assemble();
    }

    private ScreenSetup(MainActivity host) { h = host; k = host.k; th = host.th; }

    private View assemble() {
        LinearLayout col = k.page();
        col.setPadding(k.dp(16), k.dp(14), k.dp(16), k.dp(120));

        // ==================== 头部 ====================
        LinearLayout hero = k.col();
        hero.setBackground(k.heroBg());
        hero.setPadding(k.dp(20), k.dp(18), k.dp(20), k.dp(18));
        int fg = k.onAccent();
        hero.addView(k.txt("欢迎使用小莓ERP系统", Kit.T_SM, XTheme.alpha(fg, 0.85f)));
        TextView t = k.strong(h.activeWsName.isEmpty() ? "开账引导" : "「" + h.activeWsName + "」开账引导", 21f, fg);
        t.setPadding(0, k.dp(7), 0, 0);
        hero.addView(t);
        hero.addView(k.txt("开账前先备好一个仓库，随后即可采购、销售、开单。", Kit.T_CAP, XTheme.alpha(fg, 0.82f)),
            k.fullTop(8));
        if (!h.industry.isEmpty()) {
            TextView ind = k.txt("行业：" + h.industry + " · 已按行业预置科目与分类", Kit.T_MICRO,
                XTheme.alpha(fg, 0.78f));
            ind.setPadding(0, k.dp(10), 0, 0);
            hero.addView(ind);
        }
        col.addView(hero, k.full(14));

        // ==================== 进度 ====================
        stepBox = k.col();
        col.addView(stepBox, k.full(14));
        renderSteps();

        // ==================== ① 建仓库 ====================
        LinearLayout whCard = k.card();
        whCard.addView(stepHeader(1, "建立仓库 / 网点", "必做"));
        whCard.addView(k.txt("仓库用于归集进销存库存。连锁或多网点可建多个，之后在网页端可设置中心库与服务站层级。",
            Kit.T_MICRO, th.DIM), k.full(12));
        final EditText whName = k.field("如：总仓 / 一号库 / 渭南服务站");
        whCard.addView(whName, k.full(10));
        TextView add = k.primaryBtn("＋ 新增仓库", null);
        whCard.addView(add, k.full(0));
        whBox = k.col();
        LinearLayout.LayoutParams wp = new LinearLayout.LayoutParams(-1, -2);
        wp.topMargin = k.dp(10);
        whCard.addView(whBox, wp);
        col.addView(whCard, k.full(12));

        add.setOnClickListener(v -> {
            String nm = whName.getText().toString().trim();
            if (nm.isEmpty()) { h.toast("请输入仓库名称"); return; }
            k.hideKb(v);
            h.bg(() -> {
                try {
                    JSONObject b = new JSONObject();
                    b.put("name", nm);
                    Api.post(h, "/api/warehouses", b);
                    h.ui(() -> { whName.setText(""); h.toast("仓库已建立"); loadWarehouses(); });
                } catch (Exception e) { h.ui(() -> h.toastErr(e)); }
            });
        });

        // ==================== ② 录商品 ====================
        LinearLayout pgCard = k.card();
        pgCard.addView(stepHeader(2, "录入商品档案", "可选"));
        pgCard.addView(k.txt("录入最常用的几个货品就能开张；其余可之后在「货品」页或网页端批量导入。",
            Kit.T_MICRO, th.DIM), k.full(12));
        LinearLayout pr = k.row();
        final EditText pn = k.field("商品名，如 液压滤芯 HF-6205");
        final EditText pv = k.field("售价");
        pv.setInputType(android.text.InputType.TYPE_CLASS_NUMBER | android.text.InputType.TYPE_NUMBER_FLAG_DECIMAL);
        pr.addView(pn, new LinearLayout.LayoutParams(0, -2, 2f));
        LinearLayout.LayoutParams pvp = new LinearLayout.LayoutParams(0, -2, 1f);
        pvp.leftMargin = k.dp(9);
        pr.addView(pv, pvp);
        pgCard.addView(pr, k.full(10));
        final LinearLayout pendBox = k.col();
        final Runnable redraw = () -> {
            pendBox.removeAllViews();
            for (String s : pendingProducts) {
                LinearLayout r = k.row();
                r.setPadding(0, k.dp(5), 0, k.dp(5));
                r.addView(new IconView(h, Ico.CHECK, th.OK, k.dp(15), 1.3f),
                    new LinearLayout.LayoutParams(k.dp(15), k.dp(15)));
                TextView tx = k.txt("  " + s, Kit.T_CAP, th.OK);
                r.addView(tx, new LinearLayout.LayoutParams(0, -2, 1f));
                pendBox.addView(r);
            }
        };
        TextView pend = k.ghostBtn("＋ 暂存到待提交清单", null);
        pgCard.addView(pend, k.full(0));
        pgCard.addView(pendBox, k.fullTop(8));
        pend.setOnClickListener(v -> {
            String nm = pn.getText().toString().trim();
            if (nm.isEmpty()) { h.toast("请输入商品名"); return; }
            String price = pv.getText().toString().trim();
            pendingProducts.add(nm + (price.isEmpty() ? "" : "　¥" + price));
            try {
                JSONObject pj = new JSONObject();
                pj.put("name", nm);
                pj.put("sale_price", price.isEmpty() ? 0 : Double.parseDouble(price));
                pendingProductsJson.add(pj);
            } catch (Exception ignore) { }
            pn.setText(""); pv.setText("");
            redraw.run();
        });
        redraw.run();
        col.addView(pgCard, k.full(12));

        // ==================== ③ 期初库存 ====================
        LinearLayout ivCard = k.card();
        ivCard.addView(stepHeader(3, "录入期初库存", "可选"));
        ivCard.addView(k.txt("若仓库里已有现货，建议先在网页端「库存 → 期初录入」批量导入；"
            + "没有存量可以直接开账，之后靠采购入库累计。", Kit.T_CAP, th.SUB), k.full(10));
        LinearLayout tipRow = k.row();
        tipRow.setBackground(k.round(12, th.blueSoft()));
        tipRow.setPadding(k.dp(12), k.dp(11), k.dp(12), k.dp(11));
        tipRow.addView(new IconView(h, Ico.INFO, th.BLUE, k.dp(17), 1.1f),
            new LinearLayout.LayoutParams(k.dp(17), k.dp(17)));
        TextView tip = k.txt(" 期初库存与会计期初建议一次录完再开账，避免开账后补录造成账实不符。",
            Kit.T_MICRO, th.BLUE);
        tip.setLineSpacing(k.dp(2), 1.2f);
        tipRow.addView(tip, new LinearLayout.LayoutParams(0, -2, 1f));
        ivCard.addView(tipRow);
        col.addView(ivCard, k.full(0));

        // ==================== 吸底 ====================
        FrameLayout wrap = new FrameLayout(h);
        wrap.addView(k.scroll(col), new ViewGroup.LayoutParams(-1, -1));

        LinearLayout foot = k.col();
        foot.setBackground(k.roundTop(20f, th.TOP));
        foot.setPadding(k.dp(16), k.dp(12), k.dp(16), k.dp(12));
        foot.setElevation(k.dp(8));
        LinearLayout fr = k.row();
        LinearLayout fl = k.col();
        TextView st = k.strong("尚未就绪", Kit.T_SM, th.WARN);
        fl.addView(st);
        TextView sd = k.txt("至少建立 1 个仓库才可开账", Kit.T_MICRO, th.DIM);
        sd.setPadding(0, k.dp(4), 0, 0);
        fl.addView(sd);
        fr.addView(fl, new LinearLayout.LayoutParams(0, -2, 1f));
        final TextView go = k.primaryBtn("确认开账", null);
        go.setPadding(k.dp(24), k.dp(14), k.dp(24), k.dp(14));
        fr.addView(go);
        foot.addView(fr);
        FrameLayout.LayoutParams fp = new FrameLayout.LayoutParams(-1, -2);
        fp.gravity = Gravity.BOTTOM;
        wrap.addView(foot, fp);

        go.setOnClickListener(v -> confirmOpen());

        statusRefs = new Object[]{st, sd, go};
        loadWarehouses();
        h.setRefresh(() -> loadWarehouses());
        return wrap;
    }

    private final List<JSONObject> pendingProductsJson = new ArrayList<>();
    private Object[] statusRefs;

    private View stepHeader(int no, String title, String badge) {
        LinearLayout r = k.row();
        r.setPadding(0, 0, 0, k.dp(10));
        FrameLayout dot = new FrameLayout(h);
        dot.setBackground(k.round(999f, th.accSoft()));
        TextView n = k.strong(String.valueOf(no), 12f, th.ACC);
        n.setGravity(Gravity.CENTER);
        FrameLayout.LayoutParams np = new FrameLayout.LayoutParams(-2, -2);
        np.gravity = Gravity.CENTER;
        dot.addView(n, np);
        r.addView(dot, new LinearLayout.LayoutParams(k.dp(24), k.dp(24)));
        TextView t = k.strong(title, Kit.T_H3, th.TXT);
        LinearLayout.LayoutParams tp = new LinearLayout.LayoutParams(0, -2, 1f);
        tp.leftMargin = k.dp(10);
        r.addView(t, tp);
        if (badge != null) {
            boolean must = "必做".equals(badge);
            r.addView(k.tag(badge, must ? th.WARN : th.DIM));
        }
        return r;
    }

    private void renderSteps() {
        if (stepBox == null) return;
        stepBox.removeAllViews();
        LinearLayout card = k.card();
        LinearLayout r = k.row();
        for (int i = 0; i < STEPS.length; i++) {
            final boolean done = i == 0 ? whCount > 0 : (i == 1 ? !pendingProducts.isEmpty() : false);
            final boolean active = !done && (i == 0 || (i == 1 && whCount > 0));
            int color = done ? th.OK : (active ? th.ACC : th.DIM);
            LinearLayout cell = k.col();
            cell.setGravity(Gravity.CENTER);
            FrameLayout dot = new FrameLayout(h);
            dot.setBackground(k.round(999f, done ? th.OK : (active ? th.ACC : XTheme.alpha(th.DIM, 0.28f))));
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
            TextView lb = k.txt(STEPS[i][0], 10.5f, color);
            lb.setGravity(Gravity.CENTER);
            lb.setPadding(0, k.dp(6), 0, 0);
            cell.addView(lb);
            r.addView(cell, new LinearLayout.LayoutParams(0, -2, 1f));
            if (i < STEPS.length - 1) {
                View link = new View(h);
                link.setBackgroundColor(done ? th.OK : XTheme.alpha(th.DIM, 0.22f));
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, k.dp(2));
                lp.weight = 0.5f;
                lp.topMargin = k.dp(11);
                r.addView(link, lp);
            }
        }
        card.addView(r);
        TextView d = k.txt(STEPS[whCount > 0 ? (pendingProducts.isEmpty() ? 1 : 2) : 0][1], Kit.T_MICRO, th.DIM);
        d.setGravity(Gravity.CENTER);
        d.setPadding(0, k.dp(12), 0, 0);
        card.addView(d);
        stepBox.addView(card);
    }

    private void loadWarehouses() {
        h.bg(() -> {
            JSONArray rows = null;
            try { rows = Api.get(h, "/api/warehouses").optJSONArray("rows"); } catch (Exception ignore) { }
            final JSONArray rs = rows;
            h.ui(() -> {
                whBox.removeAllViews();
                whCount = rs == null ? 0 : rs.length();
                if (whCount == 0) {
                    whBox.addView(k.txt("（还没有仓库，请在上方新增）", Kit.T_CAP, th.WARN));
                } else {
                    for (int i = 0; i < whCount; i++) {
                        JSONObject w = rs.optJSONObject(i);
                        if (w == null) continue;
                        LinearLayout r = k.row();
                        r.setPadding(0, k.dp(6), 0, k.dp(6));
                        r.addView(new IconView(h, Ico.CHECK_C, th.OK, k.dp(17), 1.1f),
                            new LinearLayout.LayoutParams(k.dp(17), k.dp(17)));
                        String loc = w.optString("location", "");
                        TextView tx = k.txt("  " + w.optString("name") + (loc.isEmpty() || "null".equals(loc) ? "" : " · " + loc),
                            Kit.T_SM, th.TXT);
                        r.addView(tx, new LinearLayout.LayoutParams(0, -2, 1f));
                        String kind = w.optString("kind", "");
                        if (!kind.isEmpty()) r.addView(k.tag(kind, th.BLUE));
                        whBox.addView(r);
                    }
                }
                renderSteps();
                updateStatus();
                h.doneRefresh();
            });
        });
    }

    private void updateStatus() {
        if (statusRefs == null) return;
        TextView st = (TextView) statusRefs[0], sd = (TextView) statusRefs[1], go = (TextView) statusRefs[2];
        if (whCount > 0) {
            st.setText("✓ 已就绪，可以开账");
            st.setTextColor(th.OK);
            sd.setText(whCount + " 个仓库" + (pendingProductsJson.isEmpty() ? "" : " · " + pendingProductsJson.size() + " 个新商品待提交"));
            go.setAlpha(1f);
        } else {
            st.setText("尚未就绪");
            st.setTextColor(th.WARN);
            sd.setText("至少建立 1 个仓库才可开账");
            go.setAlpha(Kit.BTN_DISABLED_ALPHA);
        }
    }

    private void confirmOpen() {
        if (whCount == 0) { h.toast("请先建立至少一个仓库"); return; }
        LinearLayout c = k.col();
        LinearLayout card = k.card();
        card.addView(k.kvRow("账套", h.activeWsName));
        card.addView(k.kvRow("仓库", whCount + " 个"));
        card.addView(k.kvRow("待提交商品", pendingProductsJson.size() + " 个"));
        c.addView(card, k.full(12));
        c.addView(k.txt("开账后将锁定期初设置，正式进入日常经营（采购 / 销售 / 库存）。"
            + "期初库存与科目余额仍可在网页端补录。", Kit.T_CAP, th.SUB), k.full(14));
        c.addView(k.primaryBtn("确认开账启用", () -> {
            h.hideSheet();
            h.bg(() -> {
                try {
                    for (JSONObject pj : pendingProductsJson) {
                        try { Api.post(h, "/api/products", pj); } catch (Exception ignore) { }
                    }
                    Api.postNoBody(h, "/api/workspaces/" + h.activeWsId + "/open");
                    h.ui(() -> {
                        h.needSetup = false;
                        Api.saveWorkspace(h, h.activeWsId, h.activeWsName, h.activeRole, false);
                        h.toast("🎉 开账成功，开始经营！");
                        h.loadMe();
                    });
                } catch (Exception e) { h.ui(() -> h.toastErr(e)); }
            });
        }), k.full(0));
        h.showSheet("确认开账", "开账前请再核对一次", c);
    }
}
