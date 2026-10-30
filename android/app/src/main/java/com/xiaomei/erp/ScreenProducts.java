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
 * 货品页 · 商品档案与库存
 *
 * 服务端过滤（关键词 / 低库存）+ 客户端分区（整机 / 配件），滚动加载更多。
 * 附「扫码查货」（/api/products/by-code）与商品库存分布详情，仓库现场盘点场景开箱即用。
 */
import java.util.function.Consumer;

public class ScreenProducts {

    private final MainActivity h;
    private final Kit k;
    private final XTheme th;

    private String q = "";
    private int filter = 0;              // 0 全部 1 低库存 2 整机 3 配件
    private int page = 1;
    private boolean loading = false;
    private boolean noMore = false;
    private final List<JSONObject> rows = new ArrayList<>();
    private int total = 0;

    private LinearLayout listBox, footBox, chipsBox;
    private EditText searchEt;
    private View root;

    /** 筛选胶囊重绘（就地更新选中态，避免整页重建导致状态丢失） */
    private void renderChips() {
        if (chipsBox == null) return;
        chipsBox.removeAllViews();
        String[] names = {"全部", "低库存", "整机", "配件"};
        String[] tips = {"全部商品", "低于安全库存", "整机设备", "配件耗材"};
        for (int i = 0; i < names.length; i++) {
            final int fi = i;
            TextView ch = k.chip(names[i], filter == i, () -> {
                if (filter == fi) return;
                filter = fi;
                page = 1; noMore = false; rows.clear();
                renderChips();
                load(true);
            });
            LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(-2, -2);
            if (i > 0) cp.leftMargin = k.dp(7);
            chipsBox.addView(ch, cp);
        }
        chipsBox.setContentDescription(tips[Math.min(filter, tips.length - 1)]);
    }

    public static View build(MainActivity h, Object arg) {
        ScreenProducts s = new ScreenProducts(h);
        if ("low".equals(arg)) s.filter = 1;
        return s.assemble();
    }

    /** 新增商品抽屉（工作台快捷入口复用） */
    public static void newProductSheet(final MainActivity h) {
        final Kit k = h.k;
        LinearLayout c = k.col();
        EditText nm = k.field("如：液压滤芯 HF-6205");
        EditText sku = k.field("如：P-00123（留空自动生成）");
        EditText price = k.field("售价，如 320");
        price.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        EditText cost = k.field("成本价，如 210");
        cost.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        EditText safety = k.field("安全库存下限，如 5");
        safety.setInputType(InputType.TYPE_CLASS_NUMBER);
        EditText unit = k.field("单位，如 个 / 台 / 套");

        label(k, h, c, "商品名称", nm, 0);
        label(k, h, c, "商品编码", sku, 8);
        label(k, h, c, "单位", unit, 8);
        LinearLayout pr = k.row();
        LinearLayout p1 = k.col(); label(k, h, p1, "售价", price, 0);
        LinearLayout p2 = k.col(); label(k, h, p2, "成本价", cost, 0);
        LinearLayout.LayoutParams pp2 = new LinearLayout.LayoutParams(0, -2, 1f);
        pp2.leftMargin = k.dp(10);
        pr.addView(p1, new LinearLayout.LayoutParams(0, -2, 1f));
        pr.addView(p2, pp2);
        c.addView(pr, k.fullTop(8));
        label(k, h, c, "安全库存（低于此值进入预警）", safety, 8);

        c.addView(k.primaryBtn("创建商品", () -> {
            String name = nm.getText().toString().trim();
            if (name.isEmpty()) { h.toast("请填写商品名称"); return; }
            JSONObject b = new JSONObject();
            try {
                b.put("name", name);
                if (sku.getText().length() > 0) b.put("sku", sku.getText().toString().trim());
                if (unit.getText().length() > 0) b.put("unit", unit.getText().toString().trim());
                b.put("sale_price", num(price));
                b.put("cost_price", num(cost));
                b.put("safety_stock", (int) num(safety));
            } catch (Exception ignore) { }
            h.hideSheet();
            h.bg(() -> {
                try {
                    Api.post(h, "/api/products", b);
                    h.ui(() -> { h.toast("商品已创建"); h.render(); });
                } catch (Exception e) { h.ui(() -> h.toastErr(e)); }
            });
        }), k.fullTop(16));
        c.addView(k.txt("创建后可在网页端补充条码、图片、多单位与适配机型。", Kit.T_MICRO, h.th.DIM), k.fullTop(10));
        h.showSheet("新增商品", "手机快速建档，字段可留空后补", c);
    }

    /** 扫码查货（无初始码，等价于手动打开查货面板） */
    public static void scanSheet(final MainActivity h) { scanSheet(h, null); }

    /** 扫码查货（带初始码：EDA51 硬件扫描键直达，填入即查） */
    public static void scanSheetWithCode(final MainActivity h, final String code) { scanSheet(h, code); }

    /** 扫码查货：手输 / 扫码后按条码或 SKU 精确命中，直接给出库存与售价 */
    private static void scanSheet(final MainActivity h, final String initCode) {
        final Kit k = h.k;
        LinearLayout c = k.col();
        c.addView(k.txt("输入或粘贴商品条码 / SKU 后查询，支持扫码枪与手机扫码键盘。", Kit.T_MICRO, h.th.DIM), k.full(12));
        final EditText code = k.field("条码 / SKU");
        code.setInputType(InputType.TYPE_CLASS_TEXT);
        c.addView(code, k.full(12));
        final LinearLayout result = k.col();
        c.addView(result, k.full(0));
        final Runnable run = () -> {
            String cd = code.getText().toString().trim();
            if (cd.isEmpty()) { h.toast("请输入条码或 SKU"); return; }
            result.removeAllViews();
            result.addView(k.txt("查询中…", Kit.T_SM, h.th.DIM));
            h.bg(() -> {
                JSONObject p = null; String err = null;
                try {
                    JSONObject o = Api.get(h, "/api/products/by-code?code=" + android.net.Uri.encode(cd));
                    p = o.optJSONObject("product");
                } catch (Exception e) { err = e.getMessage(); }
                final JSONObject pp = p; final String ee = err;
                h.ui(() -> {
                    result.removeAllViews();
                    if (ee != null) { result.addView(k.txt(ee, Kit.T_SM, h.th.DANGER)); return; }
                    if (pp == null) {
                        result.addView(k.emptyState(Ico.SEARCH, "未找到该条码", "请确认商品编码是否正确，或先在商品页新建。", null, null));
                        return;
                    }
                    LinearLayout card = k.card();
                    card.addView(k.strong(pp.optString("name"), Kit.T_H3, h.th.TXT));
                    card.addView(k.txt("SKU " + dash(pp.optString("sku")) + "　条码 " + dash(pp.optString("barcode")),
                        Kit.T_MICRO, h.th.DIM), k.fullTop(4));
                    LinearLayout r = k.row();
                    r.setPadding(0, k.dp(10), 0, 0);
                    r.addView(mini(k, "售价", k.money(pp.optDouble("sale_price", 0)), h.th.ACC), weight(k));
                    r.addView(mini(k, "库存", String.valueOf(pp.optInt("total_qty", 0)), h.th.TXT), weight(k));
                    r.addView(mini(k, "单位", dash(pp.optString("unit")), h.th.SUB), weight(k, false));
                    card.addView(r);
                    final long pid = pp.optLong("id");
                    card.addView(k.ghostBtn("查看库存分布", () -> detailSheet(h, pid, pp.optString("name"))), k.fullTop(12));
                    result.addView(card);
                });
            });
        };
        c.addView(k.primaryBtn("查询", run), k.fullTop(4));
        code.setSingleLine(true);
        code.setImeOptions(android.view.inputmethod.EditorInfo.IME_ACTION_DONE);
        // 霍尼韦尔扫码枪（HID 键盘模式）：扫完自动回车 → 自动查询命中，免手点「查询」
        code.setOnEditorActionListener((v, actionId, ev) -> {
            if (actionId == android.view.inputmethod.EditorInfo.IME_ACTION_DONE
                || (ev != null && ev.getKeyCode() == android.view.KeyEvent.KEYCODE_ENTER)) {
                run.run();
                return true;
            }
            return false;
        });
        // 浮层内：硬件扫描键直接填当前条码框并查询，避免重开浮层（EDA51 无感连扫）
        final Consumer<String> onScan = c2 -> { code.setText(c2); run.run(); };
        h.showSheet("扫码查货", "条码 / SKU 精确匹配", c, onScan);
        if (initCode != null && !initCode.isEmpty()) {
            code.setText(initCode);
            run.run();  // 硬件扫码直达：填入即查，不打断流程
        } else {
            code.requestFocus();
            k.showKb(code);
        }
    }

    /** 商品详情：库存分布 + 关键指标 */
    public static void detailSheet(final MainActivity h, final long pid, String title) {
        final Kit k = h.k;
        LinearLayout c = k.col();
        c.addView(k.loadingRow("加载中…"));
        h.showSheet(title == null || title.isEmpty() ? "商品详情" : title, null, c);
        h.bg(() -> {
            JSONObject p = null;
            try { p = Api.get(h, "/api/products/" + pid); } catch (Exception ignore) { }
            final JSONObject pp = p;
            h.ui(() -> {
                LinearLayout c2 = k.col();
                if (pp == null) { c2.addView(k.txt("加载失败，请重试", Kit.T_SM, h.th.DANGER)); }
                else {
                    LinearLayout kv = k.card();
                    kv.addView(k.kvRow("商品编码", dash(pp.optString("sku"))));
                    kv.addView(k.kvRow("条码", dash(pp.optString("barcode"))));
                    kv.addView(k.kvRow("单位", dash(pp.optString("unit"))));
                    kv.addView(k.kvRow("售价", k.money(pp.optDouble("sale_price", 0))));
                    kv.addView(k.kvRow("成本", k.money(pp.optDouble("cost_price", 0))));
                    kv.addView(k.kvRow("安全库存", String.valueOf(pp.optInt("safety_stock", 0))));
                    double sp = pp.optDouble("sale_price", 0), cp = pp.optDouble("cost_price", 0);
                    if (sp > 0 && cp > 0) {
                        kv.addView(k.kvRow("毛利率", String.format(java.util.Locale.CHINA, "%.1f%%", (sp - cp) / sp * 100)));
                    }
                    c2.addView(kv, k.full(0));

                    c2.addView(k.sectionHeader("库存分布", null, null), k.fullTop(6));
                    JSONArray st = pp.optJSONArray("stock");
                    if (st == null || st.length() == 0) {
                        c2.addView(k.emptyState(Ico.BOX, "暂无库存", "该商品尚未在任何仓库入库。", null, null));
                    } else {
                        LinearLayout box = k.card();
                        int totalQty = 0;
                        for (int i = 0; i < st.length(); i++) {
                            JSONObject s = st.optJSONObject(i);
                            if (s == null) continue;
                            totalQty += s.optInt("qty", 0);
                            box.addView(k.listRow(Ico.WAREHOUSE, h.th.BLUE,
                                s.optString("warehouse_name", "仓库"),
                                "货位 " + dash(s.optString("rack_code")), s.optInt("qty", 0) + " " + dash(pp.optString("unit")), null));
                        }
                        LinearLayout.LayoutParams tp = new LinearLayout.LayoutParams(-1, -2);
                        tp.topMargin = k.dp(6);
                        box.addView(k.divider(), tp);
                        box.addView(k.kvRow("合计", totalQty + " " + dash(pp.optString("unit"))));
                        c2.addView(box);
                    }
                }
                if (h.overlay().getVisibility() == View.VISIBLE) {
                    h.showSheet(title == null || title.isEmpty() ? "商品详情" : title, "库存与价格", c2);
                }
            });
        });
    }

    // ============================================================

    private ScreenProducts(MainActivity host) {
        h = host; k = host.k; th = host.th;
    }

    private View assemble() {
        listBox = k.col();
        footBox = k.col();
        root = k.col();
        load(true);

        LinearLayout col = k.page();
        col.setPadding(k.dp(16), k.dp(12), k.dp(16), k.dp(96));

        // —— 搜索 + 扫码 ——
        LinearLayout bar = k.row();
        LinearLayout sb = k.searchBox("搜索名称 / 编码 / 条码",
            new Kit.SimpleWatcher() {
                @Override public void afterTextChanged(android.text.Editable e) {
                    String nv = e.toString().trim();
                    if (!nv.equals(q)) {
                        q = nv;
                        // 单字符输入不触发请求，避免逐字抖动；清空或 ≥2 字才查
                        if (q.length() == 0 || q.length() >= 2) {
                            page = 1; noMore = false; rows.clear(); load(true);
                        }
                    }
                }
            });
        searchEt = (EditText) sb.getTag();
        bar.addView(sb, new LinearLayout.LayoutParams(0, -2, 1f));
        FrameLayout scan = new FrameLayout(h);
        scan.setBackground(k.roundStroke(Kit.R_CTRL, th.PANEL2, th.hairline(), 1f));
        IconView si = new IconView(h, Ico.SCAN, th.ACC, k.dp(20), 1.05f);
        FrameLayout.LayoutParams sip = new FrameLayout.LayoutParams(k.dp(20), k.dp(20));
        sip.gravity = Gravity.CENTER;
        scan.addView(si, sip);
        LinearLayout.LayoutParams scp = new LinearLayout.LayoutParams(k.dp(46), k.dp(46));
        scp.leftMargin = k.dp(9);
        k.tap(scan, Kit.R_CTRL, () -> scanSheet(h));
        bar.addView(scan, scp);
        col.addView(bar, k.full(12));

        // —— 筛选胶囊 ——
        chipsBox = k.row();
        renderChips();
        col.addView(chipsBox, k.full(12));

        col.addView(listBox, k.full(0));
        col.addView(footBox, k.full(0));

        // —— 悬浮新增按钮 ——
        FrameLayout fab = new FrameLayout(h);
        fab.setBackground(k.heroBgRound());
        IconView fi = new IconView(h, Ico.PLUS, k.onAccent(), k.dp(24), 1.2f);
        FrameLayout.LayoutParams fip = new FrameLayout.LayoutParams(k.dp(24), k.dp(24));
        fip.gravity = Gravity.CENTER;
        fab.addView(fi, fip);
        k.tap(fab, 999f, () -> newProductSheet(h));

        FrameLayout wrap = new FrameLayout(h);
        wrap.addView(k.scroll(col), new ViewGroup.LayoutParams(-1, -1));
        FrameLayout.LayoutParams fabP = new FrameLayout.LayoutParams(k.dp(54), k.dp(54));
        fabP.gravity = Gravity.BOTTOM | Gravity.END;
        fabP.bottomMargin = k.dp(18); fabP.rightMargin = k.dp(18);
        wrap.addView(fab, fabP);

        h.setRefresh(() -> { page = 1; noMore = false; rows.clear(); load(true); });
        // EDA51 硬件扫描键：货品页直达「扫码查货」，填码即查
        h.setScanConsumer(code -> ScreenProducts.scanSheetWithCode(h, code));
        return wrap;
    }

    private int reqSeq = 0;

    private void load(final boolean reset) {
        if (loading) return;
        loading = true;
        final int seq = ++reqSeq;
        final int reqPage = page;
        renderList();   // 先渲染骨架/现状
        h.bg(() -> {
            try {
                StringBuilder url = new StringBuilder("/api/products?page=").append(reqPage).append("&pageSize=60");
                if (!q.isEmpty()) url.append("&q=").append(android.net.Uri.encode(q));
                if (filter == 1) url.append("&lowStock=1");
                JSONObject o = Api.get(h, url.toString());
                final JSONArray rs = o.optJSONArray("rows");
                final int tot = o.optInt("total", 0);
                // 最近一次成功拉取（首页、无筛选）写入本地缓存，供离线开单选品
                if (reqPage == 1 && q.isEmpty() && filter == 0) {
                    try { OfflineDb.get(h).cachePut("products", rs == null ? "[]" : rs.toString()); } catch (Exception ignore) { }
                }
                h.ui(() -> {
                    loading = false;
                    if (h.isFinishing() || seq != reqSeq) return;
                    if (reset) rows.clear();
                    int added = 0;
                    for (int i = 0; rs != null && i < rs.length(); i++) {
                        JSONObject p = rs.optJSONObject(i);
                        if (p != null) { rows.add(p); added++; }
                    }
                    total = tot;
                    noMore = added == 0 || rows.size() >= tot;
                    renderList();
                    h.doneRefresh();
                });
            } catch (Exception e) {
                // 网络异常：回退本地商品缓存（仅当当前列表为空时填充）
                String cached0 = null;
                try { cached0 = OfflineDb.get(h).cacheGet("products"); } catch (Exception ignore) { }
                final String cached = cached0;
                final boolean useCache = cached != null && !cached.isEmpty();
                loading = false;
                h.ui(() -> {
                    if (seq != reqSeq) return;
                    if (useCache && rows.isEmpty()) {
                        try {
                            JSONArray ca = new JSONArray(cached);
                            for (int i = 0; i < ca.length(); i++) {
                                JSONObject p = ca.optJSONObject(i);
                                if (p != null) rows.add(p);
                            }
                            total = rows.size();
                            noMore = true;
                            h.toast("离线模式：已加载本地商品缓存");
                        } catch (Exception ignore) { }
                    } else {
                        h.toastErr(e);
                    }
                    renderList();
                    h.doneRefresh();
                });
            }
        });
    }

    private void renderList() {
        if (listBox == null) return;
        listBox.removeAllViews();
        footBox.removeAllViews();

        // 客户端分区（整机 = 有 machine_model_id）
        List<JSONObject> show = new ArrayList<>();
        for (JSONObject p : rows) {
            int mm = p.optInt("machine_model_id", 0) > 0 ? 1 : 0;
            if (filter == 2 && mm != 1) continue;
            if (filter == 3 && mm != 0) continue;
            show.add(p);
        }

        LinearLayout cnt = k.row();
        TextView c1 = k.txt(filter == 0 ? ("共 " + total + " 个商品") : (filterName(filter) + " · " + show.size() + " 个"),
            Kit.T_CAP, th.DIM);
        cnt.addView(c1, new LinearLayout.LayoutParams(0, -2, 1f));
        if (loading && rows.isEmpty()) cnt.addView(k.loadingRow("加载中…"));
        listBox.addView(cnt, k.full(8));

        if (show.isEmpty() && !loading) {
            listBox.addView(k.emptyState(Ico.BOX,
                q.isEmpty() ? (filter == 1 ? "没有低库存商品" : "还没有商品") : "没有匹配的商品",
                q.isEmpty() ? "点右下角按钮快速建档，或到网页端批量导入。" : "换个关键词或条码再试试。",
                q.isEmpty() ? "新增商品" : null,
                q.isEmpty() ? () -> newProductSheet(h) : null));
            return;
        }

        if (rows.isEmpty() && loading) {
            listBox.addView(k.skeletonCard(), k.full(10));
            listBox.addView(k.skeletonCard(), k.full(10));
            return;
        }

        for (JSONObject p : show) listBox.addView(prodCard(p), k.full(10));

        if (noMore) {
            TextView end = k.txt("— 已加载全部 —", Kit.T_MICRO, th.DIM);
            end.setGravity(Gravity.CENTER);
            end.setPadding(0, k.dp(10), 0, 0);
            footBox.addView(end);
        } else {
            TextView more = k.ghostBtn("加载更多", () -> { page++; load(false); });
            footBox.addView(more, k.fullTop(4));
        }
    }

    private View prodCard(final JSONObject p) {
        final long pid = p.optLong("id");
        String name = p.optString("name", "未命名");
        int qty = p.optInt("total_qty", 0);
        int safety = p.optInt("safety_stock", 0);
        boolean mm = p.optInt("machine_model_id", 0) > 0;
        double price = p.optDouble("sale_price", p.optDouble("price", 0));
        double cost = p.optDouble("cost_price", 0);

        LinearLayout card = k.card();
        card.setPadding(k.dp(15), k.dp(14), k.dp(15), k.dp(14));

        LinearLayout top = k.row();
        LinearLayout left = k.col();
        TextView nm = k.strong(name, Kit.T_H3, th.TXT);
        nm.setSingleLine(true);
        nm.setEllipsize(android.text.TextUtils.TruncateAt.END);
        left.addView(nm);
        String meta = "SKU " + dash(p.optString("sku"));
        if (mm) meta += " · 整机";
        left.addView(k.txt(meta, Kit.T_MICRO, th.DIM), k.fullTop(4));
        top.addView(left, new LinearLayout.LayoutParams(0, -2, 1f));

        // 库存徽标：0 断货 / ≤安全 偏低 / 正常
        int stockColor = qty <= 0 ? th.DANGER : (qty <= safety ? th.WARN : th.OK);
        String stockTxt = qty <= 0 ? "断货" : (qty <= safety ? "偏低" : "充足");
        top.addView(k.tag(stockTxt, stockColor));
        card.addView(top);

        // 库存条
        LinearLayout.LayoutParams bp = new LinearLayout.LayoutParams(-1, k.dp(4));
        bp.topMargin = k.dp(10);
        card.addView(k.stockBar(qty, safety), bp);

        LinearLayout nums = k.row();
        nums.setPadding(0, k.dp(10), 0, 0);
        LinearLayout c1 = k.col();
        c1.addView(k.txt("库存", Kit.T_MICRO, th.DIM));
        TextView qv = k.num(qty + " " + dash(p.optString("unit")), Kit.T_SM, stockColor, true);
        qv.setPadding(0, k.dp(3), 0, 0);
        c1.addView(qv);
        nums.addView(c1, new LinearLayout.LayoutParams(0, -2, 1f));

        LinearLayout c2 = k.col();
        c2.addView(k.txt("售价", Kit.T_MICRO, th.DIM));
        TextView pv = k.num(k.money(price), Kit.T_SM, th.ACC, true);
        pv.setPadding(0, k.dp(3), 0, 0);
        c2.addView(pv);
        nums.addView(c2, new LinearLayout.LayoutParams(0, -2, 1f));

        LinearLayout c3 = k.col();
        c3.addView(k.txt("安全库存", Kit.T_MICRO, th.DIM));
        TextView sv = k.num(safety + "", Kit.T_SM, th.SUB, true);
        sv.setPadding(0, k.dp(3), 0, 0);
        c3.addView(sv);
        nums.addView(c3, new LinearLayout.LayoutParams(0, -2, 1f));

        if (price > 0 && cost > 0) {
            LinearLayout c4 = k.col();
            c4.addView(k.txt("毛利率", Kit.T_MICRO, th.DIM));
            TextView mv = k.num(String.format(java.util.Locale.CHINA, "%.0f%%", (price - cost) / price * 100),
                Kit.T_SM, th.GREEN, true);
            mv.setPadding(0, k.dp(3), 0, 0);
            c4.addView(mv);
            nums.addView(c4, new LinearLayout.LayoutParams(0, -2, 1f));
        }
        card.addView(nums);

        k.tap(card, Kit.R_CARD, () -> detailSheet(h, pid, name));
        return card;
    }

    private String filterName(int f) {
        if (f == 1) return "低库存";
        if (f == 2) return "整机";
        if (f == 3) return "配件";
        return "全部";
    }

    // ==================== 小工具 ====================

    private static void label(Kit k, MainActivity h, LinearLayout parent, String text, EditText field, int top) {
        if (top > 0) k.gap(top);
        TextView l = k.strong(text, Kit.T_CAP, h.th.SUB);
        l.setPadding(k.dp(2), 0, 0, k.dp(6));
        parent.addView(l);
        parent.addView(field, k.full(0));
    }

    private static LinearLayout.LayoutParams weight(Kit k) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, -2, 1f);
        return p;
    }

    private static LinearLayout.LayoutParams weight(Kit k, boolean left) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, -2, 1f);
        if (left) p.rightMargin = k.dp(5); else p.leftMargin = k.dp(5);
        return p;
    }

    private static LinearLayout mini(Kit k, String label, String value, int color) {
        LinearLayout c = k.col();
        c.setGravity(Gravity.CENTER);
        c.addView(k.txt(label, Kit.T_MICRO, k.th.DIM));
        TextView v = k.num(value, Kit.T_SM, color, true);
        v.setPadding(0, k.dp(4), 0, 0);
        c.addView(v);
        return c;
    }

    private static double num(EditText e) {
        try { return e.getText().length() == 0 ? 0 : Double.parseDouble(e.getText().toString()); }
        catch (Exception ex) { return 0; }
    }

    static String dash(String s) { return s == null || s.isEmpty() || "null".equals(s) ? "—" : s; }
}
