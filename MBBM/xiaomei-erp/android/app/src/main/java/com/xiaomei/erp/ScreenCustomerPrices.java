package com.xiaomei.erp;

import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 客户专属价目表 · 选客户 / 查价 / 改价 / 删价 / 新增（v3.109）
 *
 * 后端 v3.73（迁移 034）已提供客户专属价，Web 端挂在「客户关系 → 客户价目」tab 里；
 * 手机端此前零入口 —— 柜台给客户报价时只能凭记忆或翻网页，最容易报错的就是这一环。
 * 销售开单会读这套价（`by-customer` → 价格带里优先级最高），所以手机上能看能改价值最高。
 *
 *   GET    /api/customer-prices/by-customer?customer_id=   { rows:[{id, product_id, price,
 *                                                            product_name, product_code, updated_at}], map }
 *   POST   /api/customer-prices   { customer_id, rows:[{ product_id, price }] }   UPSERT 整行
 *   DELETE /api/customer-prices/:id
 *
 * 口径（与 store.js / web crmRenderPrices 一致）：
 *   · 专属价优先于零售 / 批发 / 默认三档，无专属价则回落默认档
 *   · 对比基准是商品**默认售价 sale_price**（不是 retail_price；Web 同样取 pp.sale_price）
 *   · 专属价必须 > 0（后端只挡 < 0，端上按 Web 口径收紧到 > 0）
 *   · 价格带高低配色跟 Web 一致：高于默认售价＝绿、低于＝红（对商家是「卖得更好/更差」）
 *
 * 权限：POST 需 `crm/create`、DELETE 需 `crm/delete`。端上按后端 RBAC 内置矩阵判断 ——
 * 🔴 只有 viewer 是纯只读（builtinGrantedActions：'viewer' → 'view'），owner/admin/operator
 * 全动作；自定义角色的授权存在 rbac_perms 里，端上无法精确判断 ⇒ 非 viewer 一律出按钮，
 * 真没权限时后端 403 兜底并提示（不出现「点了没反应」）。
 * 🔴 刻意不去抄 Web / 审批屏里的 `'editor'` 角色键：schema 里成员角色只有
 * owner|admin|operator|viewer，`editor` 根本不存在（后端三处 `!== 'editor'` 是死条件）。
 */
public class ScreenCustomerPrices {

    private final MainActivity h;
    private final Kit k;
    private final XTheme th;

    private FrameLayout hostBox;
    private LinearLayout rootCol;
    private LinearLayout listBox;
    private TextView custBtn;
    private boolean loading = false;

    private long custId = 0;
    private String custName = "";

    private final List<JSONObject> rows = new ArrayList<>();
    /** 商品 id → 商品对象，用于取默认售价 sale_price 做对比（懒加载，失败下次重试） */
    private final Map<Long, JSONObject> prodMap = new LinkedHashMap<>();
    private boolean prodLoaded = false;

    public static View build(MainActivity h, Object arg) {
        return new ScreenCustomerPrices(h).assemble();
    }

    private ScreenCustomerPrices(MainActivity h) {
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
        renderNoCustomer();
        return hostBox;
    }

    // ============ 顶部：说明 + 客户选择（构建一次，不重建） ============

    private View buildTopBar() {
        LinearLayout box = k.col();
        LinearLayout top = k.row();
        top.setGravity(Gravity.CENTER_VERTICAL);
        top.setPadding(0, k.dp(2), 0, k.dp(6));
        top.addView(k.txt("开单选客户后自动带出专属价", Kit.T_CAP, th.DIM),
            new LinearLayout.LayoutParams(0, -2, 1f));
        top.addView(k.textBtn("刷新", th.ACC, this::load));
        box.addView(top);

        LinearLayout row = k.row();
        custBtn = k.chip("选择客户 ▾", false, this::pickCustomer);
        row.addView(custBtn, new LinearLayout.LayoutParams(-2, -2));
        box.addView(row, k.full(8));

        box.addView(k.txt("专属价优先于零售 / 批发 / 默认三档；没有专属价的商品按默认档取值。",
            Kit.T_MICRO, th.DIM), k.full(6));
        return box;
    }

    private void updateCustBtn() {
        if (custBtn == null) return;
        custBtn.setText(custId > 0 ? ("客户：" + custName + " ▾") : "选择客户 ▾");
        custBtn.setBackground(custId > 0 ? k.solid(th.ACC, Kit.R_PILL)
            : k.roundStroke(Kit.R_PILL, th.PANEL2, th.hairline(), 1f));
        custBtn.setTextColor(custId > 0 ? k.onAccent() : th.SUB);
    }

    private void pickCustomer() {
        h.pickEntity("选择客户", "/api/customers", "name", "phone", custId, false, null,
            (id, name) -> {
                custId = id;
                custName = name == null ? "" : name;
                updateCustBtn();
                load();
            });
    }

    // ============ 数据加载 ============

    private void load() {
        if (custId <= 0) { renderNoCustomer(); return; }
        if (loading) return;
        loading = true;
        h.bg(() -> {
            JSONArray data = null;
            Exception err = null;
            try {
                JSONObject o = Api.get(h, "/api/customer-prices/by-customer?customer_id=" + custId);
                data = o.optJSONArray("rows");
            } catch (Exception e) { err = e; }
            if (!prodLoaded) loadProductsQuietly();
            final JSONArray d = data;
            final Exception e2 = err;
            h.ui(() -> {
                loading = false;
                renderList(d, e2);
                h.doneRefresh();
            });
        });
    }

    /** 商品表只拉一次（用于「对比默认售价」）；失败不打断主流程，下次进入再试 */
    private void loadProductsQuietly() {
        try {
            JSONObject p = Api.get(h, "/api/products?pageSize=500");
            JSONArray arr = p.optJSONArray("rows");
            Map<Long, JSONObject> m = new LinkedHashMap<>();
            for (int i = 0; arr != null && i < arr.length(); i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o != null) m.put(o.optLong("id"), o);
            }
            if (!m.isEmpty()) {
                prodMap.clear();
                prodMap.putAll(m);
                prodLoaded = true;
            }
        } catch (Exception ignore) { }
    }

    // ============ 渲染 ============

    private void renderNoCustomer() {
        listBox.removeAllViews();
        listBox.addView(k.emptyState(Ico.USER, "请先选择客户",
            "选中客户后即可查看、修改他的专属价；销售开单会按这套价自动带出。",
            "选择客户", this::pickCustomer), k.full(10));
    }

    private void renderList(JSONArray data, Exception err) {
        rows.clear();
        listBox.removeAllViews();

        if (err != null || data == null) {
            listBox.addView(k.emptyState(Ico.ALERT, "专属价加载失败",
                err instanceof Api.ApiException ? err.getMessage() : "请检查网络后下拉重试",
                "重新加载", this::load), k.full(10));
            return;
        }

        for (int i = 0; i < data.length(); i++) {
            JSONObject o = data.optJSONObject(i);
            if (o != null) rows.add(o);
        }

        LinearLayout head = k.row();
        head.setGravity(Gravity.CENTER_VERTICAL);
        head.addView(k.txt(rows.size() + " 条专属价 · 保存后立即生效", Kit.T_CAP, th.DIM),
            new LinearLayout.LayoutParams(0, -2, 1f));
        if (canWrite()) head.addView(k.textBtn("＋ 新增", th.ACC, this::openAdd));
        listBox.addView(head, k.full(8));

        if (rows.isEmpty()) {
            listBox.addView(k.emptyState(Ico.TAG, "该客户暂无专属价",
                "点右上角「＋ 新增」给该客户单独定价；不设专属价则按默认销售价结算。",
                canWrite() ? "新增专属价" : null, canWrite() ? this::openAdd : null), k.full(10));
            return;
        }

        // 无写权限时明确说明，避免「看不到按钮以为坏了」
        if (!canWrite()) {
            listBox.addView(k.txt("当前角色（" + MainActivity.roleLabel(h.activeRole)
                    + "）为只读，不能改价；如需维护请用老板 / 管理员账号。",
                Kit.T_MICRO, th.DIM), k.fullTop(2));
        }

        for (int i = 0; i < rows.size(); i++) {
            listBox.addView(priceCard(rows.get(i)), k.full(10));
        }
    }

    private View priceCard(final JSONObject x) {
        final long pid = x.optLong("product_id");
        final double price = x.optDouble("price", 0);
        final JSONObject pp = prodMap.get(pid);
        final double def = pp != null ? pp.optDouble("sale_price", 0) : 0;

        LinearLayout card = k.card();
        LinearLayout row = k.row();
        row.setGravity(Gravity.CENTER_VERTICAL);

        LinearLayout mid = k.col();
        String name = x.optString("product_name", "");
        if (name == null || name.isEmpty()) name = pp != null ? pp.optString("name", "") : ("#" + pid);
        TextView nm = k.strong(name, Kit.T_BODY, th.TXT);
        nm.setSingleLine(true);
        nm.setEllipsize(android.text.TextUtils.TruncateAt.END);
        mid.addView(nm);

        String sku = x.optString("product_code", "");
        if (sku == null || sku.isEmpty()) sku = pp != null ? pp.optString("sku", "") : "";
        if (sku != null && !sku.isEmpty()) {
            mid.addView(k.txt(sku, Kit.T_MICRO, th.DIM), k.fullTop(2));
        }

        LinearLayout cmp = k.row();
        cmp.setGravity(Gravity.CENTER_VERTICAL);
        cmp.addView(k.txt(def > 0 ? ("默认 " + k.money(def)) : "默认售价 —", Kit.T_MICRO, th.SUB));
        if (def > 0) {
            double diff = price - def;
            if (Math.abs(diff) >= 0.005) {
                TextView d = k.txt((diff > 0 ? "+" : "−") + k.money(Math.abs(diff)), Kit.T_MICRO,
                    diff > 0 ? th.OK : th.DANGER);
                d.setPadding(k.dp(8), 0, 0, 0);
                cmp.addView(d);
            }
        }
        mid.addView(cmp, k.fullTop(3));
        row.addView(mid, new LinearLayout.LayoutParams(0, -2, 1f));

        row.addView(k.num(k.money(price), Kit.T_H3, th.ACC, true));
        card.addView(row);

        if (canWrite()) {
            final String dispName = name;
            LinearLayout acts = k.row();
            acts.setPadding(0, k.dp(10), 0, 0);
            TextView edit = k.ghostBtn("改价", () -> openEdit(x, price, def, dispName));
            TextView del = k.ghostBtn("删除", () -> confirmDelete(x.optLong("id"), dispName));
            del.setTextColor(th.DANGER);
            LinearLayout.LayoutParams lp1 = new LinearLayout.LayoutParams(0, -2, 1f);
            lp1.rightMargin = k.dp(8);
            acts.addView(edit, lp1);
            acts.addView(del, new LinearLayout.LayoutParams(0, -2, 1f));
            card.addView(acts);
        }
        return card;
    }

    // ============ 改价 / 新增 / 删除 ============

    private void openEdit(final JSONObject x, double price, final double def, final String name) {
        final long pid = x.optLong("product_id");
        LinearLayout c = k.col();
        LinearLayout info = k.card();
        info.addView(k.kvRow("商品", name));
        if (def > 0) info.addView(k.kvRow("默认售价", k.money(def)));
        c.addView(info, k.full(10));

        c.addView(k.txt("专属价（必须大于 0）", Kit.T_CAP, th.DIM), k.full(6));
        final android.widget.EditText priceEt = k.field("如 128");
        priceEt.setInputType(android.text.InputType.TYPE_CLASS_NUMBER
            | android.text.InputType.TYPE_NUMBER_FLAG_DECIMAL);
        priceEt.setText(trimNum(price));
        c.addView(priceEt, k.full(8));

        c.addView(k.primaryBtn("保存专属价", () -> {
            double v = parsePrice(priceEt);
            if (v <= 0) { h.toast("专属价需大于 0"); return; }
            savePrice(pid, v);
        }), k.fullTop(6));
        c.addView(k.ghostBtn("取消", h::hideSheet), k.fullTop(8));
        h.showSheet("修改专属价", name, c);
    }

    private void openAdd() {
        if (custId <= 0) { h.toast("请先选择客户"); return; }
        h.pickEntity("选择商品", "/api/products?pageSize=100", "name", "sku", 0, false, null,
            (id, name) -> { if (id > 0) openAddPrice(id, name); });
    }

    private void openAddPrice(final long pid, String name) {
        final JSONObject pp = prodMap.get(pid);
        final double def = pp != null ? pp.optDouble("sale_price", 0) : 0;

        LinearLayout c = k.col();
        LinearLayout info = k.card();
        info.addView(k.kvRow("客户", custName));
        info.addView(k.kvRow("商品", name == null ? String.valueOf(pid) : name));
        if (def > 0) info.addView(k.kvRow("默认售价", k.money(def)));
        c.addView(info, k.full(10));

        c.addView(k.txt("专属价（必须大于 0）", Kit.T_CAP, th.DIM), k.full(6));
        final android.widget.EditText priceEt = k.field("如 128");
        priceEt.setInputType(android.text.InputType.TYPE_CLASS_NUMBER
            | android.text.InputType.TYPE_NUMBER_FLAG_DECIMAL);
        if (def > 0) priceEt.setText(trimNum(def));
        c.addView(priceEt, k.full(8));

        c.addView(k.primaryBtn("保存专属价", () -> {
            double v = parsePrice(priceEt);
            if (v <= 0) { h.toast("专属价需大于 0"); return; }
            savePrice(pid, v);
        }), k.fullTop(6));
        c.addView(k.ghostBtn("取消", h::hideSheet), k.fullTop(8));
        h.showSheet("新增专属价", custName, c);
    }

    /** 后端是 UPSERT（owner+customer+product 唯一），改价与新增走同一个接口 */
    private void savePrice(final long pid, final double price) {
        h.bg(() -> {
            Exception err = null;
            try {
                JSONArray arr = new JSONArray();
                JSONObject row = new JSONObject();
                row.put("product_id", pid);
                row.put("price", price);
                arr.put(row);
                JSONObject body = new JSONObject();
                body.put("customer_id", custId);
                body.put("rows", arr);
                Api.post(h, "/api/customer-prices", body);
            } catch (Exception e) { err = e; }
            final Exception e2 = err;
            h.ui(() -> {
                if (e2 != null) { h.toastErr(e2); return; }
                h.toast("已保存");
                h.hideSheet();
                load();
            });
        });
    }

    private void confirmDelete(final long id, final String name) {
        LinearLayout c = k.col();
        c.addView(k.txt("删除后该商品恢复按默认档计价，已经开出的单据不受影响。",
            Kit.T_CAP, th.SUB), k.full(10));
        LinearLayout info = k.card();
        info.addView(k.kvRow("客户", custName));
        info.addView(k.kvRow("商品", name));
        c.addView(info, k.full(10));
        TextView go = k.primaryBtn("确认删除", () -> doDelete(id));
        go.setTextColor(k.onAccent());
        c.addView(go, k.fullTop(8));
        c.addView(k.ghostBtn("取消", h::hideSheet), k.fullTop(8));
        h.showSheet("删除专属价", null, c);
    }

    private void doDelete(final long id) {
        h.bg(() -> {
            Exception err = null;
            try { Api.del(h, "/api/customer-prices/" + id); }
            catch (Exception e) { err = e; }
            final Exception e2 = err;
            h.ui(() -> {
                if (e2 != null) { h.toastErr(e2); return; }
                h.toast("已删除");
                h.hideSheet();
                load();
            });
        });
    }

    // ============ 口径与工具 ============

    /**
     * 写权限：后端 RBAC 内置矩阵里只有 viewer 是纯只读（'viewer' → 'view'），
     * owner/admin/operator 都是全动作；自定义角色由 rbac_perms 决定，端上判不了，
     * 一律交给后端兜底（403 → toastErr 展示原因）。
     */
    private boolean canWrite() {
        String r = h.activeRole == null ? "" : h.activeRole;
        return !"viewer".equals(r);
    }

    private static double parsePrice(android.widget.EditText et) {
        try {
            return Double.parseDouble(et.getText().toString().trim());
        } catch (Exception e) {
            return 0;
        }
    }

    private static String trimNum(double v) {
        if (Math.abs(v - Math.rint(v)) < 0.005) return String.valueOf((long) Math.rint(v));
        return String.format(java.util.Locale.CHINA, "%.2f", v);
    }
}
