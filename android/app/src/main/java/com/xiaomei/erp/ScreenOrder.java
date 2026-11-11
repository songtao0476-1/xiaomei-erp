package com.xiaomei.erp;

import android.graphics.Rect;
import android.text.InputType;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.EditorInfo;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * 开单页 · 移动销售开单
 *
 * 三条设计改进：
 *   ① 单头用「步骤化」卡片（① 仓库 → ② 客户 → ③ 备注），必填项高亮提示，减少漏填；
 *   ② 明细行点击即可改价改量，而不是只能加减数量；
 *   ③ 底栏结算金额吸底常驻，任何时候都能看到合计与提交按钮。
 * 草稿挂在 Activity 上，切页不丢单。
 *
 * 扫码连扫增强：
 *   ④ 单头下方常驻「扫码连扫」输入条，进入页面自动聚焦且不弹软键盘（优先适配扫码枪 HID），
 *      扫完自动回车命中即加车、输入框自清可连扫，命中短震 + 行高亮，未命中红字提示 + 双震；
 *   ⑤ 每行后台并行拉取互换件清单，行内提示「可替代」徽标，点击抽屉即可「改用此件」；
 *   ⑥ 命中/加减数量/改价只做局部 UI 更新（数量文本 + 底部合计），避免整屏重绘，提升连扫手感。
 */
import java.util.function.Consumer;

public class ScreenOrder {

    private final MainActivity h;
    private final Kit k;
    private final XTheme th;

    private LinearLayout linesBox, footBar;
    /** 明细区标题（含条数）。局部追加新行时要同步刷新它，否则条数会停在旧值 */
    private TextView linesHd;
    private TextView totalTv, submitBtn, countTv;

    // ==================== 扫码连扫 ====================
    private EditText scanField;
    private TextView scanErr;

    // ==================== 行局部更新映射 ====================
    /** 行 JSONObject → 卡片（命中高亮用） */
    private final Map<JSONObject, View> lineCards = new HashMap<>();
    /** 行 JSONObject → 数量 TextView（加减数量只用 setText，避免整屏重绘） */
    private final Map<JSONObject, TextView> qtyViews = new HashMap<>();
    /** 行 JSONObject → 金额行 meta TextView（“单价 × 数量 = 小计”） */
    private final Map<JSONObject, TextView> metaViews = new HashMap<>();
    /** 行 JSONObject → 行内替代信息区容器 */
    private final Map<JSONObject, LinearLayout> altBoxes = new HashMap<>();

    // ==================== 序列号选件（v1.9.8） ====================
    /**
     * v3.49 起后端支持「行上锁定序列号」：sales_items.serial_nos 存该行实际发出的件，
     * 确认出库时逐件跃迁为 sold（checkSaleSerials 校验 / commitSaleSerials 执行）。
     * 手机端此前完全没接这条链 —— 整机、批号件、贵重件的现场出库因此只能在网页端做。
     */
    /** 正在挂序列号的行 */
    private JSONObject snLine;
    /** 本次挂载的候选（已勾选） */
    private JSONArray snPicked = new JSONArray();
    /** 该商品在该仓的可选出库件缓存 */
    private JSONArray snAvail = new JSONArray();
    /** 抽屉内手动补录序列号的输入框 */
    private EditText snManual;
    /** 可选件是否仍在加载（避免「加载中」被误显示成「暂无在库件」） */
    private boolean snLoading;

    public static View build(MainActivity h) {
        return new ScreenOrder(h).assemble();
    }

    private ScreenOrder(MainActivity host) { h = host; k = host.k; th = host.th; }

    private View assemble() {
        LinearLayout col = k.page();
        col.setPadding(k.dp(16), k.dp(12), k.dp(16), k.dp(14));

        // ==================== 单头 ====================
        LinearLayout head = k.card();
        LinearLayout hd = k.row();
        hd.addView(k.strong("单据信息", Kit.T_H3, th.TXT), new LinearLayout.LayoutParams(0, -2, 1f));
        hd.addView(k.tag("销售出库", th.ACC));
        head.addView(hd, k.full(10));

        head.addView(pickRow(Ico.WAREHOUSE, "仓库 / 网点", h.draft.whId == 0 ? "必选，出库仓库" : h.draft.whName,
            h.draft.whId == 0, h::showWarehousePicker));
        head.addView(k.divider());
        // v3.111 价目已套用时在单头明示，避免用户以为开单价是随手填的
        final boolean hasCp = h.draft.custPriceFor == h.draft.custId && !h.draft.custPrice.isEmpty();
        final String custSub = h.draft.custId == 0 ? "散客 / 不记名（可不填）"
            : h.draft.custName + (hasCp ? " · 客户价 " + h.draft.custPrice.size() + " 项" : "");
        head.addView(pickRow(Ico.USER, "客户", custSub, false, h::showCustomerPicker));
        head.addView(k.divider());
        head.addView(pickRow(Ico.EDIT, "备注", h.draft.note.isEmpty() ? "选填：收货信息、约定等" : h.draft.note,
            false, this::editNote));
        head.addView(k.divider());
        // v1.15.0 手写签字：进全屏签名页，保存为 PNG + base64 附单据
        head.addView(pickRow(Ico.EDIT, "签字",
            h.draft.signPath.isEmpty() ? "客户手写签字（选填）" : "已签字（点此重签）",
            false, () -> h.push("sign", null)));
        col.addView(head, k.full(12));

        // ==================== 离线状态条（v1.15.0） ====================
        final boolean online = h.isOnline();
        final int pend = OfflineDb.get(h).pendingCount();
        LinearLayout offCard = k.card();
        TextView offTv = k.txt((online ? "● 在线" : "● 离线") + (pend > 0 ? " · 待同步 " + pend + " 单" : ""),
            Kit.T_SM, online ? th.OK : th.WARN);
        offCard.addView(offTv, k.full(4));
        if (pend > 0) {
            offCard.addView(k.txt("点击查看离线单据 / 手动同步", Kit.T_MICRO, th.DIM), k.fullTop(3));
        }
        k.tap(offCard, Kit.R_CARD, () -> h.push("offline", null));
        col.addView(offCard, k.full(12));

        // ==================== 扫码连扫条（键盘楔入通道） ====================
        // 不能省：EDA51 出厂默认是「键盘楔入」模式——扫码头把条码当键盘事件打进**当前聚焦的输入框**。
        // 页面若没有焦点输入框，出厂默认模式下扫码将完全无反应（而 Data Intent/SDK 那条路只在
        // 已改配置的机器上生效）。故此处常驻一个不弹软键盘的输入框承接楔入，与硬件扫描键双通道并存。
        col.addView(buildBlindScan(), k.full(12));

        // ==================== AI 一句话开单入口 ====================
        // 与表单开单互补：赶时间就「说一句」，要精确就往下逐项挑。放在单头之下、明细之上，
        // 位置对应「先定单据信息，再决定用什么方式录明细」的真实动作顺序。
        LinearLayout aiCard = k.card();
        aiCard.addView(k.listRow(Ico.SPARKLES, th.ACC, "AI 一句话开单",
            "说一句「给甲机械厂 2个滤芯 单价50」自动成草稿", null,
            () -> h.nav("aiorder")), k.full(0));
        col.addView(aiCard, k.full(12));

        // ==================== 明细 ====================
        linesBox = k.col();
        col.addView(linesBox, k.full(12));

        // ==================== 添加商品 ====================
        LinearLayout addRow = k.row();
        addRow.addView(k.ghostBtn("＋ 添加商品", () -> productPicker(false)),
            new LinearLayout.LayoutParams(0, -2, 1f));
        LinearLayout.LayoutParams scp = new LinearLayout.LayoutParams(0, -2, 1f);
        scp.leftMargin = k.dp(9);
        addRow.addView(k.ghostBtn("扫码添加", () -> productPicker(true)), scp);
        col.addView(addRow, k.full(0));

        renderLines();

        // ==================== 吸底结算栏 ====================
        FrameLayout wrap = new FrameLayout(h);
        ScrollViewHolder holder = new ScrollViewHolder();
        holder.body = k.scroll(col);
        wrap.addView(holder.body, new ViewGroup.LayoutParams(-1, -1));

        footBar = k.col();
        footBar.setBackground(k.roundTop(20f, th.TOP));
        footBar.setPadding(k.dp(16), k.dp(12), k.dp(16), k.dp(12));

        View topLine = new View(h);
        topLine.setBackgroundColor(th.hairline());
        footBar.addView(topLine, new LinearLayout.LayoutParams(-1, Math.max(1, k.dp(1f))));

        LinearLayout fr = k.row();
        fr.setPadding(0, k.dp(10), 0, 0);
        LinearLayout fl = k.col();
        countTv = k.txt("明细 0 项", Kit.T_MICRO, th.DIM);
        fl.addView(countTv);
        LinearLayout amtRow = k.row();
        amtRow.addView(k.txt("合计 ", Kit.T_SM, th.SUB));
        totalTv = k.num("¥0.00", 22f, th.ACC, true);
        amtRow.addView(totalTv);
        fl.addView(amtRow);
        fr.addView(fl, new LinearLayout.LayoutParams(0, -2, 1f));

        submitBtn = k.primaryBtn("提交开单", this::submit);
        LinearLayout.LayoutParams sbp = new LinearLayout.LayoutParams(-2, -2);
        submitBtn.setPadding(k.dp(26), k.dp(14), k.dp(26), k.dp(14));
        fr.addView(submitBtn, sbp);
        footBar.addView(fr);

        FrameLayout.LayoutParams fp = new FrameLayout.LayoutParams(-1, -2);
        fp.gravity = Gravity.BOTTOM;
        // 底栏上方留一条分隔阴影，滚动内容在其下穿过
        View shadow = new View(h);
        shadow.setBackgroundColor(XTheme.alpha(th.LINE2, th.light ? 0.6f : 0.5f));
        FrameLayout.LayoutParams shp = new FrameLayout.LayoutParams(-1, Math.max(1, k.dp(1f)));
        shp.gravity = Gravity.BOTTOM;
        shp.bottomMargin = 0;
        footBar.setElevation(k.dp(8));
        wrap.addView(footBar, fp);

        h.setRefresh(null);
        // 进场自动聚焦盲扫条；setShowSoftInputOnFocus(false) 保证不弹软键盘，避免干扰扫码枪 HID
        if (scanField != null) {
            scanField.setFocusableInTouchMode(true);
            scanField.requestFocus();
        }
        // EDA51 硬件扫描键：注册为开单连扫消费者，按设备扫描键即直接加车
        h.setScanConsumer(this::feedScan);
        return wrap;
    }

    /** 便于后续如需替换为 NestedScrollView */
    private static class ScrollViewHolder { View body; }

    private View pickRow(final String icon, String label, String value, boolean required, final Runnable onClick) {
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
        IconView chev = new IconView(h, Ico.CHEV_R, th.DIM, k.dp(15), 1.1f);
        r.addView(chev, new LinearLayout.LayoutParams(k.dp(15), k.dp(15)));
        k.tap(r, Kit.R_CTRL, onClick);
        return r;
    }

    // ==================== 扫码连扫 ====================

    /** 常驻「扫码连扫」输入条：扫码枪 HID 扫完自动发回车 → 命中即加车，支持连续扫 */
    private View buildBlindScan() {
        LinearLayout wrap = k.col();

        LinearLayout bar = k.row();
        bar.setBackground(k.roundStroke(Kit.R_CTRL, th.PANEL2, th.hairline(), 1f));
        bar.setPadding(k.dp(12), 0, k.dp(8), 0);

        IconView ic = new IconView(h, Ico.SCAN, th.DIM, k.dp(18), 1.1f);
        LinearLayout.LayoutParams icp = new LinearLayout.LayoutParams(k.dp(18), k.dp(18));
        icp.rightMargin = k.dp(8);
        bar.addView(ic, icp);

        scanField = new EditText(h);
        scanField.setHint("扫条码 / SKU，命中自动加车");
        scanField.setTextSize(android.util.TypedValue.COMPLEX_UNIT_SP, Kit.T_BODY);
        scanField.setTextColor(th.TXT);
        scanField.setHintTextColor(XTheme.alpha(th.DIM, 0.85f));
        scanField.setBackground(null);
        scanField.setSingleLine(true);
        scanField.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        scanField.setImeOptions(EditorInfo.IME_ACTION_DONE);
        // 获焦不弹软键盘：扫码枪（HID 键盘模式）直接键入，避免软键盘抢占焦点 / 干扰连扫
        scanField.setShowSoftInputOnFocus(false);
        scanField.setOnEditorActionListener((v, actionId, ev) -> {
            if (actionId == EditorInfo.IME_ACTION_DONE
                || (ev != null && ev.getKeyCode() == KeyEvent.KEYCODE_ENTER
                    && ev.getAction() == KeyEvent.ACTION_DOWN)) {
                blindScan();
                return true;
            }
            return false;
        });
        bar.addView(scanField, new LinearLayout.LayoutParams(0, -2, 1f));

        TextView badge = k.tag("连扫", th.ACC);
        bar.addView(badge, new LinearLayout.LayoutParams(-2, -2));
        wrap.addView(bar);

        // 未命中 / 异常的红字提示（默认隐藏），展示不打断连扫
        scanErr = k.txt("", Kit.T_MICRO, th.DANGER);
        scanErr.setPadding(k.dp(2), k.dp(5), k.dp(2), 0);
        scanErr.setVisibility(View.GONE);
        wrap.addView(scanErr);
        return wrap;
    }

    /** 统一入口：盲扫输入框回车 / EDA51 硬件扫描键结果都走这里；命中即加车 */
    private void feedScan(String rawCode) {
        final String cd = rawCode == null ? "" : rawCode.trim();
        if (cd.isEmpty()) return;
        h.bg(() -> {
            JSONObject p = null;
            String err = null;
            try {
                p = Api.get(h, "/api/products/by-code?code=" + android.net.Uri.encode(cd)).optJSONObject("product");
            } catch (Exception e) { err = e.getMessage(); }
            if (p == null) {
                // v1.16.0 离线扫码回退：断网时按 sku/名称/条码从本地缓存匹配商品，保证离线也能扫码加车
                String cached = OfflineDb.get(h).cacheGet("products");
                if (cached != null && !cached.isEmpty()) {
                    try {
                        JSONArray arr = new JSONArray(cached);
                        for (int i = 0; i < arr.length(); i++) {
                            JSONObject o = arr.optJSONObject(i);
                            if (o == null) continue;
                            String sku = o.optString("sku");
                            String nm = o.optString("name");
                            String bc = o.optString("barcode");
                            if (cd.equals(sku) || cd.equals(nm) || (!bc.isEmpty() && cd.equals(bc))) {
                                p = o;
                                err = null;
                                break;
                            }
                        }
                    } catch (Exception ignore) { }
                }
            }
            final JSONObject pp = p;
            final String ee = err;
            final String code = cd;
            h.ui(() -> {
                if (ee != null) { setScanErr(ee); h.vibrate(false); return; }
                if (pp == null) {
                    setScanErr("未找到编码 " + code);
                    h.vibrate(false);
                    return;
                }
                clearScanErr();
                addLine(pp.optLong("id"), pp.optString("name"),
                    pp.optDouble("sale_price", 0), pp.optInt("machine_model_id", 0) > 0 ? 1 : 0,
                    pp.optInt("total_qty", 0), true, pp.optInt("serial_tracked", 0) == 1);
                if (scanField != null) {
                    scanField.setText("");
                    scanField.requestFocus();
                }
                h.vibrate(true);
            });
        });
    }

    /** 盲扫输入框回车 → 复用 feedScan（兼容外接扫码枪 HID） */
    private void blindScan() {
        if (scanField == null) return;
        // 立刻取走并清空输入：单行 EditText 收到回车时，key 事件与 IME action 可能**各触发一次**，
        // 若等网络回来才清空，第二次处理会拿到同一串码 → 同一件货被加两次（合计莫名翻倍）。
        // 「读到即消费」是这里唯一的正确做法：先消费，再异步查询。
        String cd = scanField.getText().toString().trim();
        if (cd.isEmpty()) return;
        scanField.setText("");
        feedScan(cd);
    }

    private void setScanErr(String s) {
        if (scanErr == null) return;
        scanErr.setText(s);
        scanErr.setVisibility(View.VISIBLE);
    }

    private void clearScanErr() {
        if (scanErr != null) scanErr.setVisibility(View.GONE);
    }

    /** 命中后对行卡片做短暂高亮视觉反馈 */
    private void highlightCard(final JSONObject ln) {
        final View card = lineCards.get(ln);
        if (card == null) return;
        card.setBackground(k.round(Kit.R_CARD, XTheme.alpha(th.ACC, 0.24f)));
        // 顺手把它滚进可视区（并避开吸底结算栏）：扫码加车后新行若落在折叠线以下，
        // 用户看不到任何结果 —— 尤其键盘楔入通道没有顶部横幅，这张卡片就是唯一的视觉回执。
        card.post(() -> {
            if (card.getParent() == null) return;
            int extra = footBar == null ? 0 : footBar.getHeight();
            card.requestRectangleOnScreen(new Rect(0, 0, card.getWidth(), card.getHeight() + extra));
        });
        card.postDelayed(() -> {
            if (card.getParent() != null) card.setBackground(k.cardBg());
        }, 320);
    }

    /** 新行只追加卡片到明细区末尾，不整屏重绘 */
    private void appendLineCard(final JSONObject ln) {
        if (linesBox == null) return;
        // 首件必须整块重绘：renderLines() 在空列表时渲染了「还没有商品」空态，光追加一行不会移除它，
        // 于是出现「底栏写着明细 1 项、明细区却写着还没有商品」的自相矛盾界面。
        if (h.draft.lines.size() <= 1) { renderLines(); return; }
        linesBox.addView(lineCard(ln, h.draft.lines.size() - 1), k.full(9));
        if (linesHd != null) linesHd.setText("明细商品（" + h.draft.lines.size() + "）");
    }

    // ==================== 明细渲染 ====================

    private void renderLines() {
        if (linesBox == null) return;
        linesBox.removeAllViews();
        qtyViews.clear();
        metaViews.clear();
        altBoxes.clear();
        lineCards.clear();

        LinearLayout hd = k.sectionHeader("明细商品" + (h.draft.lines.isEmpty() ? "" : "（" + h.draft.lines.size() + "）"));
        linesHd = hd.getChildCount() > 0 && hd.getChildAt(0) instanceof TextView
            ? (TextView) hd.getChildAt(0) : null;
        linesBox.addView(hd);

        if (h.draft.lines.isEmpty()) {
            linesBox.addView(k.emptyState(Ico.CART, "还没有商品",
                "点下方「添加商品」或「扫码添加」，把客户要的货加进来。", null, null));
        } else {
            for (int i = 0; i < h.draft.lines.size(); i++) {
                final int idx = i;
                linesBox.addView(lineCard(h.draft.lines.get(i), idx), k.full(9));
            }
        }
        updateFoot();
    }

    /** 行内金额文案只有一个出口：整卡 / 加减数量 / 重复扫码三处必须同源，
     *  否则会出现「底栏合计变了、行内却写着旧价」的自相矛盾界面。
     *  v3.111 起客户价目自动带出的行加「客户价」标记，手动改价后标记消失。 */
    private String lineMeta(JSONObject ln) {
        final double price = ln.optDouble("price", 0);
        final int qty = ln.optInt("qty", 1);
        return k.money(price) + " × " + qty + "　= " + k.money(price * qty)
            + (ln.optBoolean("cprice", false) ? "　· 客户价" : "");
    }

    private View lineCard(final JSONObject ln, final int idx) {
        final boolean machine = ln.optInt("mm", 0) == 1;
        final double price = ln.optDouble("price", 0);
        final int qty = ln.optInt("qty", 1);
        double sub = price * qty;

        LinearLayout card = k.card();
        card.setPadding(k.dp(14), k.dp(12), k.dp(14), k.dp(12));

        LinearLayout top = k.row();
        LinearLayout left = k.col();
        TextView nm = k.strong((machine ? "整机 · " : "") + ln.optString("name"), Kit.T_SM, th.TXT);
        nm.setSingleLine(true);
        nm.setEllipsize(android.text.TextUtils.TruncateAt.END);
        left.addView(nm);
        TextView meta = k.txt(lineMeta(ln), Kit.T_MICRO, th.DIM);
        meta.setPadding(0, k.dp(4), 0, 0);
        left.addView(meta);
        // 必须登记：加减数量（bump）与重复扫码（addLine 命中已有行）都靠这两张表就地刷新。
        // 它们此前只有 clear()/get() 而从无 put()，于是行内「数量 / 金额」永远停在旧值，
        // 而底栏合计照常变化 —— 出现「合计 1380，行内却写 ¥690 × 1」的自相矛盾界面。
        metaViews.put(ln, meta);
        top.addView(left, new LinearLayout.LayoutParams(0, -2, 1f));

        TextView del = k.txt("✕", Kit.T_BODY, th.DIM);
        del.setPadding(k.dp(8), k.dp(4), k.dp(2), k.dp(4));
        k.tap(del, 8f, () -> { h.draft.lines.remove(idx); renderLines(); });
        top.addView(del);
        card.addView(top);

        final boolean tracked = ln.optInt("st", 0) == 1;
        LinearLayout ops = k.row();
        ops.setPadding(0, k.dp(10), 0, 0);
        if (tracked) {
            // 逐件追踪：数量由「已挂序列号」决定，故不给加减按钮（给了就会造出「数量与序列号对不上」的单）
            int picked = ln.optJSONArray("sns") == null ? 0 : ln.optJSONArray("sns").length();
            String label = picked > 0 ? ("挂序列号 " + picked + " 件") : "挂序列号（必做）";
            TextView sb = k.strong(label, Kit.T_MICRO, picked > 0 ? th.OK : k.onAccent());
            sb.setBackground(k.solid(picked > 0 ? th.okSoft() : th.ACC, Kit.R_PILL));
            if (picked > 0) sb.setTextColor(th.OK);
            sb.setPadding(k.dp(12), k.dp(7), k.dp(12), k.dp(7));
            k.tap(sb, Kit.R_PILL, () -> snSheet(ln));
            ops.addView(sb);
        } else if (!machine) {
            ops.addView(sqBtn("−", () -> bump(idx, -1)));
            TextView qv = k.num(String.valueOf(qty), Kit.T_H3, th.TXT, true);
            qv.setGravity(Gravity.CENTER);
            ops.addView(qv, new LinearLayout.LayoutParams(k.dp(46), -2));
            qtyViews.put(ln, qv);
            ops.addView(sqBtn("＋", () -> bump(idx, 1)));
        } else {
            TextView mv = k.tag("1 台（整机按台开单）", th.ACC);
            ops.addView(mv);
        }
        ops.addView(new View(h), new LinearLayout.LayoutParams(0, 1, 1f));
        TextView edit = k.strong(tracked ? "改价" : "改价 / 改量", Kit.T_MICRO, th.ACC_HI);
        edit.setBackground(k.softPill(th.ACC));
        edit.setPadding(k.dp(11), k.dp(6), k.dp(11), k.dp(6));
        k.tap(edit, Kit.R_PILL, () -> editLine(idx));
        ops.addView(edit);
        card.addView(ops);

        return card;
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

    private void bump(int idx, int delta) {
        JSONObject ln = h.draft.lines.get(idx);
        int q = ln.optInt("qty", 1) + delta;
        if (q < 1) q = 1;
        try { ln.put("qty", q); } catch (Exception ignore) { }
        // 局部更新：加减数量只刷数量文本、金额行与底部合计，不整屏重绘
        TextView qv = qtyViews.get(ln);
        if (qv != null) qv.setText(String.valueOf(q));
        TextView mv = metaViews.get(ln);
        if (mv != null) mv.setText(lineMeta(ln));
        updateFoot();
    }

    /** 改价改量：现场议价是刚需，不能只给加减数量 */
    private void editLine(final int idx) {
        final JSONObject ln = h.draft.lines.get(idx);
        final boolean tracked = ln.optInt("st", 0) == 1;
        LinearLayout c = k.col();
        c.addView(k.txt(ln.optString("name"), Kit.T_SM, th.SUB), k.full(12));
        final EditText qe = tracked ? null : k.field("数量");
        if (qe != null) {
            qe.setInputType(InputType.TYPE_CLASS_NUMBER);
            qe.setText(String.valueOf(ln.optInt("qty", 1)));
        }
        final EditText pe = k.field("单价（元）");
        pe.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        pe.setText(String.valueOf(ln.optDouble("price", 0)));
        if (tracked) {
            int picked = ln.optJSONArray("sns") == null ? 0 : ln.optJSONArray("sns").length();
            c.addView(k.txt("该商品逐件追踪，数量由已挂序列号决定（当前 " + picked + " 件）；请用行内「挂序列号」增减。",
                Kit.T_MICRO, th.WARN), k.full(12));
        } else {
            c.addView(k.strong("数量", Kit.T_CAP, th.SUB), k.full(6));
            c.addView(qe, k.full(12));
        }
        c.addView(k.strong("单价", Kit.T_CAP, th.SUB), k.full(6));
        c.addView(pe, k.full(16));
        c.addView(k.primaryBtn("保存修改", () -> {
            try {
                double p = Double.parseDouble(orZero(pe.getText().toString()));
                if (p < 0) { h.toast("单价不能为负"); return; }
                if (qe != null) {
                    int q = (int) Double.parseDouble(orZero(qe.getText().toString()));
                    if (q < 1) { h.toast("数量至少为 1"); return; }
                    ln.put("qty", q);
                }
                ln.put("price", p);
                // v3.111 手动改价后不再被「换客户自动回填」覆盖，客户价标记同步撤掉
                ln.put("auto_price", false);
                ln.put("cprice", false);
            } catch (Exception ignore) { }
            h.hideSheet();
            renderLines();
        }), k.full(0));
        c.addView(k.textBtn("从单据中移除该商品", th.DANGER, () -> {
            h.draft.lines.remove(idx);
            h.hideSheet();
            renderLines();
        }), k.fullTop(12));
        h.showSheet("修改明细", "提货量与成交单价", c);
    }

    private static String orZero(String s) {
        return s == null || s.trim().isEmpty() ? "0" : s.trim();
    }

    private void updateFoot() {
        double total = 0;
        for (JSONObject ln : h.draft.lines) total += ln.optDouble("price", 0) * ln.optInt("qty", 1);
        if (totalTv != null) totalTv.setText(k.money(total));
        if (countTv != null) countTv.setText("明细 " + h.draft.lines.size() + " 项");
        if (submitBtn != null) {
            boolean ok = !h.draft.lines.isEmpty() && h.draft.whId != 0;
            submitBtn.setAlpha(ok ? 1f : 0.55f);
        }
    }

    // ==================== 选品抽屉 ====================

    private void productPicker(boolean scanFirst) {
        if (scanFirst) { scanAdd(); return; }
        LinearLayout c = k.col();
        final LinearLayout box = k.col();
        final EditText[] qRef = new EditText[1];
        LinearLayout sb = k.searchBox("搜索商品名称 / 编码", new Kit.SimpleWatcher() {
            @Override public void afterTextChanged(android.text.Editable e) {
                String s = e.toString().trim();
                if (s.length() >= 2 || s.isEmpty()) listProducts(box, s);
            }
        });
        qRef[0] = (EditText) sb.getTag();
        c.addView(sb, k.full(12));
        c.addView(box, k.full(0));
        h.showSheet("添加商品", "搜索或扫码，点击即加入明细", c);
        listProducts(box, "");
        k.showKb(qRef[0]);
    }

    private void listProducts(final LinearLayout box, final String q) {
        box.removeAllViews();
        box.addView(k.loadingRow("加载中…"));
        h.bg(() -> {
            JSONArray rows = null;
            String err = null;
            boolean fromCache = false;
            try {
                String url = "/api/products?pageSize=80" + (q.isEmpty() ? "" : "&q=" + android.net.Uri.encode(q));
                rows = Api.get(h, url).optJSONArray("rows");
                if (rows != null) {
                    // v1.15.0 离线开单选品缓存：每次成功拉取覆盖缓存（带时间戳）
                    OfflineDb.get(h).cachePut("products", rows.toString());
                }
            } catch (Exception e) {
                err = e.getMessage();
                // 网络不可用时回退到最近一次成功拉取的缓存，保证断网也能开单
                String cached = OfflineDb.get(h).cacheGet("products");
                if (cached != null && !cached.isEmpty()) {
                    try {
                        rows = new JSONArray(cached);
                        err = null;
                        fromCache = true;
                    } catch (Exception ignore) { }
                }
            }
            final JSONArray rs = rows; final String ee = err; final boolean fc = fromCache;
            h.ui(() -> {
                box.removeAllViews();
                if (fc) {
                    box.addView(k.txt("网络不可用，已使用缓存商品（可离线开单）", Kit.T_MICRO, th.WARN), k.full(6));
                }
                if (ee != null) { box.addView(k.txt(ee, Kit.T_SM, th.DANGER)); return; }
                if (rs == null || rs.length() == 0) {
                    box.addView(k.emptyState(Ico.SEARCH, "没有找到商品",
                        q.isEmpty() ? "该账套还没有商品档案。" : "换个关键词再试。", null, null));
                    return;
                }
                for (int i = 0; i < rs.length(); i++) {
                    JSONObject p = rs.optJSONObject(i);
                    if (p == null) continue;
                    box.addView(pickRowForProduct(p), k.full(4));
                    box.addView(k.divider());
                }
            });
        });
    }

    private View pickRowForProduct(final JSONObject p) {
        final long pid = p.optLong("id");
        final int mm = p.optInt("machine_model_id", 0) > 0 ? 1 : 0;
        final double price = p.optDouble("sale_price", p.optDouble("price", 0));
        int qty = p.optInt("total_qty", 0);
        int safety = p.optInt("safety_stock", 0);

        LinearLayout r = k.row();
        r.setPadding(k.dp(2), k.dp(10), k.dp(2), k.dp(10));
        r.addView(IconView.badge(h, mm == 1 ? Ico.TRUCK : Ico.BOX,
                mm == 1 ? th.BLUE : th.ACC, mm == 1 ? th.blueSoft() : th.accSoft(), 34, 0.52f),
            new LinearLayout.LayoutParams(k.dp(34), k.dp(34)));
        LinearLayout mid = k.col();
        LinearLayout.LayoutParams mp = new LinearLayout.LayoutParams(0, -2, 1f);
        mp.leftMargin = k.dp(11);
        TextView nm = k.strong(p.optString("name", "—"), Kit.T_SM, th.TXT);
        nm.setSingleLine(true);
        nm.setEllipsize(android.text.TextUtils.TruncateAt.END);
        mid.addView(nm);
        int col = qty <= 0 ? th.DANGER : (qty <= safety ? th.WARN : th.OK);
        // v3.111 列表仍显示默认售价（也是 addLine 的 def_price 入参，不能改），
        // 但把该客户的价目一并列出，避免「列表 ¥10、加入后 ¥8」的困惑。
        final Double cpShow = h.draft.custPrice.get(pid);
        final String cpTag = (cpShow != null && cpShow > 0) ? "　· 客户价 " + k.money(cpShow.doubleValue()) : "";
        mid.addView(k.txt("库存 " + qty + " · " + k.money(price) + cpTag, Kit.T_MICRO, col), k.fullTop(3));
        r.addView(mid, mp);

        final boolean tracked = p.optInt("serial_tracked", 0) == 1;
        if (tracked) {
            // 序列号追踪件：在列表上就标出来，用户点之前就知道「这个要挂序列号」
            TextView snTag = k.tag("逐件", th.ACC);
            snTag.setPadding(k.dp(6), k.dp(4), k.dp(6), k.dp(4));
            LinearLayout.LayoutParams tp = new LinearLayout.LayoutParams(-2, -2);
            tp.rightMargin = k.dp(6);
            r.addView(snTag, tp);
        }
        TextView add = k.strong("加入", Kit.T_MICRO, k.onAccent());
        add.setBackground(k.solid(th.ACC, Kit.R_PILL));
        add.setPadding(k.dp(12), k.dp(6), k.dp(12), k.dp(6));
        k.tap(add, Kit.R_PILL, () -> { addLine(pid, p.optString("name"), price, mm, qty, false, tracked); });
        r.addView(add);

        k.tap(r, Kit.R_CTRL, () -> { addLine(pid, p.optString("name"), price, mm, qty, false, tracked); });
        return r;
    }

    private void addLine(long pid, String name, double price, int mm, int stock, boolean fromScan) {
        addLine(pid, name, price, mm, stock, fromScan, false);
    }

    private void addLine(long pid, String name, double price, int mm, int stock, boolean fromScan,
                         boolean serialTracked) {
        for (JSONObject ln : h.draft.lines) {
            if (ln.optLong("id") == pid && ln.optInt("mm", 0) == mm) {
                if (mm == 1) { h.toast("整机每单按 1 台开单"); return; }
                // 序列号追踪件：数量 = 已挂件数，不能再靠「再扫一次 +1」——
                // 否则数量与序列号数量对不上，确认出库时后端必回 serial_qty_mismatch。
                if (serialTracked || ln.optInt("st", 0) == 1) {
                    h.toast("「" + name + "」需逐件挂序列号，请在行内点「挂序列号」增加件数");
                    snSheet(ln);
                    return;
                }
                final int q = ln.optInt("qty", 1) + 1;
                try { ln.put("qty", q); } catch (Exception ignore) { }
                // 命中已有行：只刷数量文本、金额行与底部合计，不整屏重绘
                TextView qv3 = qtyViews.get(ln);
                if (qv3 != null) qv3.setText(String.valueOf(q));
                TextView mv3 = metaViews.get(ln);
                if (mv3 != null) mv3.setText(lineMeta(ln));
                updateFoot();
                highlightCard(ln);
                h.toast("已增加数量：" + name);
                return;
            }
        }
        // v3.111 客户价目自动带价：price 是商品默认售价，留档为 def_price；
        // 当前客户有价目则按价目带出。auto_price 标记这行仍是「自动价」，换客户才允许被
        // 重新回填（用户在行内手改过价就再也不动）—— 与 Web 口径一致。
        final Double cp = h.draft.custPrice.get(pid);
        final boolean hasCp = cp != null && cp > 0;
        final double usePrice = hasCp ? cp.doubleValue() : price;
        JSONObject ln = new JSONObject();
        try {
            ln.put("id", pid);
            ln.put("name", name);
            ln.put("price", usePrice);
            ln.put("def_price", price);
            ln.put("auto_price", true);
            ln.put("cprice", hasCp);
            // 序列号追踪件：初始 0 件（挂几件就是几件）；普通件按 1 件起
            ln.put("qty", serialTracked ? 0 : 1);
            ln.put("mm", mm);
            ln.put("stock", stock);
            ln.put("st", serialTracked ? 1 : 0);
            if (serialTracked) ln.put("sns", new JSONArray());
        } catch (Exception ignore) { }
        h.draft.lines.add(ln);
        // 新行：卡片只追加到明细区末尾，不整屏重绘
        appendLineCard(ln);
        updateFoot();
        highlightCard(ln);
        if (serialTracked) {
            // 挂序列号是这类商品出库的前置动作，直接送到用户面前，避免「加完就忘 → 提交才报错」
            h.toast("该商品逐件追踪，请挂序列号");
            snSheet(ln);
            return;
        }
        h.toast("已加入：" + name);
        // 后台并行拉取该行替代件（实时替代号提示）
        fetchInterchangeables(ln);
    }

    // ==================== 实时替代号提示 ====================

    /** 行加入后后台并行拉取其互换件；请求返回时若该行已被移除，则忽略不渲染 */
    private void fetchInterchangeables(final JSONObject ln) {
        final long pid = ln.optLong("id", 0);
        if (pid == 0) return;
        h.bg(() -> {
            JSONArray alts = null;
            try {
                alts = Api.get(h, "/api/products/interchangeables?product_id=" + pid).optJSONArray("alternates");
            } catch (Exception ignore) { }
            final JSONArray res = alts == null ? new JSONArray() : alts;
            h.ui(() -> {
                if (!h.draft.lines.contains(ln)) return; // 行已被移除，忽略
                try { ln.put("alts", res); } catch (Exception ignore) { }
                renderAltArea(ln);
            });
        });
    }

    /** 局部刷新某行的替代信息区：有替代件时展示「可替代」徽标，点击弹抽屉 */
    private void renderAltArea(final JSONObject ln) {
        final LinearLayout altBox = altBoxes.get(ln);
        if (altBox == null) return;
        altBox.removeAllViews();
        final JSONArray alts = ln.optJSONArray("alts");
        if (alts == null || alts.length() == 0) { altBox.setVisibility(View.GONE); return; }
        altBox.setVisibility(View.VISIBLE);

        LinearLayout row = k.row();
        row.setPadding(0, k.dp(9), 0, 0);
        row.addView(k.txt("可替代", Kit.T_MICRO, th.DIM));

        final boolean mainOut = ln.optInt("stock", 0) <= 0;
        boolean anyAltIn = false;
        int shown = 0;
        for (int i = 0; i < alts.length() && shown < 3; i++) {
            final JSONObject a = alts.optJSONObject(i);
            if (a == null) continue;
            final int q = a.optInt("total_qty", 0);
            if (q > 0) anyAltIn = true;
            // 库存>0 用 OK 色；替代缺货标红
            TextView tg = k.tag(a.optString("name") + "（" + q + "）", q > 0 ? th.OK : th.DANGER);
            LinearLayout.LayoutParams tp = new LinearLayout.LayoutParams(-2, -2);
            tp.leftMargin = k.dp(6);
            row.addView(tg, tp);
            shown++;
        }
        // 主件缺货但仍可替代 → 警示用替代
        if (mainOut && anyAltIn) {
            TextView warn = k.tag("主件缺货，可改用替代", th.WARN);
            LinearLayout.LayoutParams wp = new LinearLayout.LayoutParams(-2, -2);
            wp.leftMargin = k.dp(6);
            row.addView(warn, wp);
        }
        altBox.addView(row);
        k.tap(altBox, Kit.R_CTRL, () -> showAltDrawer(ln));
    }

    /** 点击替代信息区弹出的替换抽屉：列出全部替代件（名称/SKU/库存/单价），提供「改用此件」 */
    private void showAltDrawer(final JSONObject ln) {
        final JSONArray alts = ln.optJSONArray("alts");
        if (alts == null) return;
        LinearLayout c = k.col();

        LinearLayout cur = k.card();
        cur.addView(k.kvRow("当前物料", ln.optString("name")));
        cur.addView(k.kvRow("库存", String.valueOf(ln.optInt("stock", 0))));
        c.addView(cur, k.full(12));

        for (int i = 0; i < alts.length(); i++) {
            final JSONObject a = alts.optJSONObject(i);
            if (a == null) continue;
            final int q = a.optInt("total_qty", 0);
            final int col = q <= 0 ? th.DANGER : th.OK;
            LinearLayout r = k.row();
            r.setPadding(k.dp(2), k.dp(10), k.dp(2), k.dp(10));
            r.addView(IconView.badge(h, Ico.BOX, col, XTheme.alpha(col, th.light ? 0.12f : 0.17f), 34, 0.52f),
                new LinearLayout.LayoutParams(k.dp(34), k.dp(34)));
            LinearLayout mid = k.col();
            LinearLayout.LayoutParams mp = new LinearLayout.LayoutParams(0, -2, 1f);
            mp.leftMargin = k.dp(11);
            TextView nm = k.strong(a.optString("name", "—"), Kit.T_SM, th.TXT);
            nm.setSingleLine(true);
            nm.setEllipsize(android.text.TextUtils.TruncateAt.END);
            mid.addView(nm);
            mid.addView(k.txt("SKU " + a.optString("sku", "—") + " · 库存 " + q + " · " + k.money(a.optDouble("sale_price", 0)),
                Kit.T_MICRO, q <= 0 ? th.DANGER : th.DIM), k.fullTop(3));
            r.addView(mid, mp);

            final int btnCol = q <= 0 ? th.DANGER : th.ACC;
            TextView use = k.strong("改用此件", Kit.T_MICRO, k.onAccent());
            use.setBackground(k.solid(btnCol, Kit.R_PILL));
            use.setPadding(k.dp(12), k.dp(6), k.dp(12), k.dp(6));
            k.tap(use, Kit.R_PILL, () -> {
                swapLine(ln, a);
                h.hideSheet();
            });
            r.addView(use);
            c.addView(r, k.full(4));
            c.addView(k.divider());
        }
        h.showSheet("可替代件", "把当前商品替换为其它同组物料", c);
    }

    /** 「改用此件」：替换当前行的 物料 id/名称/单价/整机标记 并重新拉取其替代号与库存 */
    private void swapLine(final JSONObject ln, final JSONObject a) {
        final long newPid = a.optLong("id", 0);
        if (newPid == 0) return;
        // v3.111 换成另一件商品＝重新按默认售价 + 当前客户价目带价（行不再是手改价）
        final double def = a.optDouble("sale_price", a.optDouble("price", 0));
        final Double cp = h.draft.custPrice.get(newPid);
        final boolean hasCp = cp != null && cp > 0;
        try {
            ln.put("id", newPid);
            ln.put("name", a.optString("name"));
            ln.put("price", hasCp ? cp.doubleValue() : def);
            ln.put("def_price", def);
            ln.put("auto_price", true);
            ln.put("cprice", hasCp);
            ln.put("mm", a.optInt("machine_model_id", 0) > 0 ? 1 : 0);
            ln.put("stock", a.optInt("total_qty", 0));
            ln.remove("alts"); // 旧替代数据作废，等待重新拉取
        } catch (Exception ignore) { }
        // 卡片整行局部重绘（名称 / 单价 / 整机标记 / 替代区都变了），再重新拉替代号
        rerenderCard(ln);
        updateFoot();
        h.toast("已改用：" + a.optString("name"));
        fetchInterchangeables(ln);
    }

    /** 交换替代后重建该行卡片并插回原位置（序号不变，其余卡片不动） */
    private void rerenderCard(final JSONObject ln) {
        final int idx = h.draft.lines.indexOf(ln);
        if (idx < 0) return;
        final View old = lineCards.get(ln);
        if (old != null && old.getParent() != null) linesBox.removeView(old);
        lineCards.put(ln, null);
        final View card = lineCard(ln, idx);
        lineCards.put(ln, card);
        // linesBox: child 0 为 sectionHeader，其后依次是对应 idx 的行卡片
        linesBox.addView(card, Math.min(1 + idx, linesBox.getChildCount()), k.full(9));
    }

    private void scanAdd() {
        LinearLayout c = k.col();
        c.addView(k.txt("支持霍尼韦尔等扫码枪：扫完自动回车，命中即加入明细。", Kit.T_MICRO, th.DIM), k.full(12));
        final EditText code = k.field("条码 / SKU");
        code.setInputType(InputType.TYPE_CLASS_TEXT);
        code.setSingleLine(true);
        code.setImeOptions(android.view.inputmethod.EditorInfo.IME_ACTION_DONE);
        c.addView(code, k.full(12));
        final LinearLayout res = k.col();
        c.addView(res, k.full(0));
        TextView go = k.primaryBtn("查询并加入", null);
        c.addView(go, k.fullTop(4));
        final Runnable run = () -> {
            String cd = code.getText().toString().trim();
            if (cd.isEmpty()) { h.toast("请输入条码或 SKU"); return; }
            // 读到即消费：回车（HID 扫码枪后缀）可能同时投递 key 事件与 IME action，
            // 若等异步查询回来才清空，第二次处理会用同一串码再加一次。
            code.setText("");
            h.bg(() -> {
                JSONObject p = null; String err = null;
                try {
                    p = Api.get(h, "/api/products/by-code?code=" + android.net.Uri.encode(cd)).optJSONObject("product");
                } catch (Exception e) { err = e.getMessage(); }
                final JSONObject pp = p; final String ee = err;
                h.ui(() -> {
                    res.removeAllViews();
                    if (ee != null) { res.addView(k.txt(ee, Kit.T_SM, th.DANGER)); return; }
                    if (pp == null) {
                        res.addView(k.txt("未找到编码 " + cd, Kit.T_SM, th.DANGER));
                        res.addView(k.txt("可在「货品」页新建该商品后重试。", Kit.T_MICRO, th.DIM), k.fullTop(6));
                        return;
                    }
                    addLine(pp.optLong("id"), pp.optString("name"),
                        pp.optDouble("sale_price", 0), pp.optInt("machine_model_id", 0) > 0 ? 1 : 0,
                        pp.optInt("total_qty", 0), false, pp.optInt("serial_tracked", 0) == 1);
                    res.addView(k.txt("✓ 已加入 " + pp.optString("name"), Kit.T_SM, th.OK));
                });
            });
        };
        go.setOnClickListener(v -> run.run());
        // 霍尼韦尔扫码枪（HID 键盘模式）：扫完自动发回车 → 命中即加入明细，免手点「查询并加入」
        code.setOnEditorActionListener((v, actionId, ev) -> {
            if (actionId == android.view.inputmethod.EditorInfo.IME_ACTION_DONE
                || (ev != null && ev.getKeyCode() == android.view.KeyEvent.KEYCODE_ENTER)) {
                run.run();
                return true;
            }
            return false;
        });
        // 浮层内：硬件扫描键直接填当前条码框并加入明细，避免落回页面级盲扫框（EDA51 无感连扫）
        final Consumer<String> onScan = c2 -> { code.setText(c2); run.run(); };
        h.showSheet("扫码添加", "条码 / SKU 精确匹配", c, onScan);
        k.showKb(code);
    }

    private void editNote() {
        LinearLayout c = k.col();
        final EditText e = k.field("如：送货至渭南工地，王工收");
        e.setText(h.draft.note);
        c.addView(e, k.full(12));
        c.addView(k.primaryBtn("保存", () -> {
            h.draft.note = e.getText().toString().trim();
            h.hideSheet();
            h.render();
        }), k.full(0));
        h.showSheet("销售备注", "会随单据一起保存", c);
        k.showKb(e);
    }

    // ==================== 挂序列号（逐件出库） ====================

    /** 打开某行的序列号抽屉：接管硬件扫码键（扫一件挂一件），并列出该商品可选出库件 */
    private void snSheet(JSONObject ln) {
        snLine = ln;
        snPicked = ln.optJSONArray("sns") == null ? new JSONArray() : ln.optJSONArray("sns");
        renderSnSheet();
        loadSnAvailable();
    }

    private void renderSnSheet() {
        if (snLine == null) return;
        final JSONObject ln = snLine;
        LinearLayout c = k.col();
        c.addView(k.txt("逐件追踪商品：数量 = 已挂序列号数。扫一件挂一件，也可从下面列表勾选。",
            Kit.T_MICRO, th.SUB), k.full(10));

        // 扫描/手输补录（获焦不弹软键盘，让 HID 扫码枪直接键入）
        snManual = new EditText(h);
        snManual.setHint("扫序列号，或手打后回车");
        snManual.setTextSize(android.util.TypedValue.COMPLEX_UNIT_SP, Kit.T_BODY);
        snManual.setTextColor(th.TXT);
        snManual.setHintTextColor(XTheme.alpha(th.DIM, 0.85f));
        snManual.setBackground(k.roundStroke(Kit.R_CTRL, th.PANEL2, th.hairline(), 1f));
        snManual.setPadding(k.dp(12), k.dp(10), k.dp(12), k.dp(10));
        snManual.setSingleLine(true);
        snManual.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        snManual.setImeOptions(EditorInfo.IME_ACTION_DONE);
        snManual.setShowSoftInputOnFocus(false);
        snManual.setOnEditorActionListener((v, actionId, ev) -> {
            if (actionId == EditorInfo.IME_ACTION_DONE
                || (ev != null && ev.getKeyCode() == KeyEvent.KEYCODE_ENTER
                    && ev.getAction() == KeyEvent.ACTION_DOWN)) {
                feedSnScan(snManual.getText().toString());
                return true;
            }
            return false;
        });
        c.addView(snManual, k.full(12));

        // 已挂清单
        int picked = snPicked.length();
        c.addView(k.sectionHeader("已挂 " + picked + " 件", picked > 0 ? "点条目可移除" : "还没有挂载"), k.full(6));
        LinearLayout pickedBox = k.card();
        if (picked == 0) {
            pickedBox.addView(k.txt("尚未挂载序列号。该商品确认出库时，后端会校验数量与序列号一一对应。",
                Kit.T_MICRO, th.WARN));
        } else {
            for (int i = 0; i < picked; i++) {
                final int pi = i;
                final String sn = snPicked.optString(i, "");
                pickedBox.addView(k.listRow(Ico.TAG, th.OK, sn, "已挂载", "移除",
                    () -> { snPicked.remove(pi); renderSnSheet(); }), k.full(0));
            }
        }
        c.addView(pickedBox, k.full(12));

        // 可选出库件
        c.addView(k.sectionHeader("同仓可选的在库件", "点条目挂载 / 取消"), k.full(6));
        LinearLayout availBox = k.card();
        availBox.addView(k.loadingRow("加载中…"));
        c.addView(availBox, k.full(12));

        LinearLayout btnRow = k.row();
        btnRow.addView(k.ghostBtn("清空", () -> { snPicked = new JSONArray(); renderSnSheet(); }),
            new LinearLayout.LayoutParams(0, -2, 1f));
        btnRow.addView(k.primaryBtn("确定挂载 " + picked + " 件", this::confirmSn), k.weightGap(10));
        c.addView(btnRow, k.full(0));

        h.showSheet("挂序列号", ln.optString("name") + " · 逐件出库", c, this::feedSnScan);
        renderSnAvail(availBox);   // 有缓存则直接渲染，否则等 loadSnAvailable 回来
    }

    /** 拉取该商品的可选出库件（在库且同仓；无仓件同样可选，与后端口径一致） */
    private void loadSnAvailable() {
        if (snLine == null) return;
        final long pid = snLine.optLong("id", 0);
        final long wh = h.draft.whId;
        snLoading = true;
        h.bg(() -> {
            JSONArray rows = null;
            String err = null;
            try {
                String url = "/api/serials/available?product_id=" + pid + "&limit=200"
                    + (wh != 0 ? "&warehouse_id=" + wh : "");
                rows = Api.get(h, url).optJSONArray("rows");
            } catch (Exception e) { err = e.getMessage(); }
            final JSONArray rs = rows; final String ee = err;
            h.ui(() -> {
                snLoading = false;
                if (snLine == null) return;
                if (ee != null) { h.toast("拉取可选件失败：" + ee); snAvail = new JSONArray(); }
                else snAvail = rs == null ? new JSONArray() : rs;
                renderSnSheet();   // 重建抽屉以刷新可选列表
            });
        });
    }

    /** 渲染可选件列表（挂到传入容器；若容器已被替换则忽略） */
    private void renderSnAvail(LinearLayout box) {
        if (box == null || box.getParent() == null) return;
        box.removeAllViews();
        if (snLoading) {
            box.addView(k.loadingRow("加载中…"));
            return;
        }
        if (snAvail.length() == 0) {
            box.addView(k.txt("该商品暂无在库件。若刚进货，请先到「采购进货」确认入库，或到「序列号追溯」登记。",
                Kit.T_MICRO, th.DIM));
            return;
        }
        int n = Math.min(snAvail.length(), 60);
        for (int i = 0; i < n; i++) {
            final JSONObject o = snAvail.optJSONObject(i);
            if (o == null) continue;
            final String sn = o.optString("sn", "");
            boolean on = containsSn(sn);
            String sub = o.optString("warehouse_name", "");
            if (o.optString("batch_no", "").isEmpty() == false) sub += " · 批次 " + o.optString("batch_no");
            box.addView(k.listRow(Ico.TAG, on ? th.OK : th.DIM, sn,
                sub.isEmpty() ? "在库" : sub, on ? "已选" : "加入",
                () -> toggleSn(sn)), k.full(0));
        }
        if (snAvail.length() > n) {
            box.addView(k.txt("仅显示前 " + n + " 件，可用上方输入框扫码逐个挂载。", Kit.T_MICRO, th.DIM), k.fullTop(6));
        }
    }

    /** 硬件扫码 / 手输进入：扫一件挂一件；重复扫同一件按取消处理（现场常用「扫错再扫一次」纠正） */
    private void feedSnScan(String raw) {
        String sn = raw == null ? "" : raw.trim();
        if (sn.isEmpty() || snLine == null) return;
        if (containsSn(sn)) {
            removeSn(sn);
            h.toast("已移除：" + sn);
        } else {
            snPicked.put(sn);
            h.toast("已挂载：" + sn);
        }
        if (snManual != null) snManual.setText("");
        renderSnSheet();
        h.vibrate(true);
    }

    private void toggleSn(String sn) {
        if (containsSn(sn)) removeSn(sn); else snPicked.put(sn);
        renderSnSheet();
    }

    private boolean containsSn(String sn) {
        for (int i = 0; i < snPicked.length(); i++) if (sn.equals(snPicked.optString(i, ""))) return true;
        return false;
    }

    private void removeSn(String sn) {
        JSONArray next = new JSONArray();
        for (int i = 0; i < snPicked.length(); i++) {
            String s = snPicked.optString(i, "");
            if (!sn.equals(s)) next.put(s);
        }
        snPicked = next;
    }

    /** 挂载落定：数量直接取已挂件数，两者永远一致（后端 checkSaleSerials 也是这么校验的） */
    private void confirmSn() {
        if (snLine == null) return;
        try {
            snLine.put("sns", snPicked);
            snLine.put("qty", snPicked.length());
        } catch (Exception ignore) { }
        h.hideSheet();
        snLine = null;
        renderLines();
        h.toast("已挂载 " + snPicked.length() + " 件");
    }

    // ==================== 提交 ====================

    private void submit() {
        if (h.draft.whId == 0) { h.toast("请先选择出库仓库"); return; }
        if (h.draft.lines.isEmpty()) { h.toast("明细为空，请先添加商品"); return; }
        // 逐件追踪件必须先挂够序列号：与其等后端 confirm 回 serial_required，不如在这里就拦住
        int missSn = 0;
        String firstMiss = "";
        for (JSONObject ln : h.draft.lines) {
            if (ln.optInt("st", 0) != 1) continue;
            int n = ln.optJSONArray("sns") == null ? 0 : ln.optJSONArray("sns").length();
            if (n == 0) { missSn++; if (firstMiss.isEmpty()) firstMiss = ln.optString("name"); }
        }
        if (missSn > 0) {
            h.toast("有 " + missSn + " 项逐件追踪商品尚未挂序列号（如「" + firstMiss + "」），请点行内「挂序列号」");
            return;
        }
        double total = 0;
        for (JSONObject ln : h.draft.lines) total += ln.optDouble("price", 0) * ln.optInt("qty", 1);

        LinearLayout c = k.col();
        LinearLayout card = k.card();
        card.addView(k.kvRow("出库仓库", h.draft.whName));
        card.addView(k.kvRow("客户", h.draft.custId == 0 ? "散客 / 不记名" : h.draft.custName));
        card.addView(k.kvRow("商品项数", h.draft.lines.size() + " 项"));
        int snLines = 0, snTotal = 0;
        for (JSONObject ln : h.draft.lines) {
            if (ln.optInt("st", 0) != 1) continue;
            snLines++;
            snTotal += ln.optJSONArray("sns") == null ? 0 : ln.optJSONArray("sns").length();
        }
        if (snLines > 0) card.addView(k.kvRow("序列号", snLines + " 项逐件追踪 · 共挂 " + snTotal + " 件"));
        if (!h.draft.note.isEmpty()) card.addView(k.kvRow("备注", h.draft.note));
        c.addView(card, k.full(12));
        LinearLayout tr = k.row();
        tr.addView(k.txt("合计金额", Kit.T_SM, th.SUB), new LinearLayout.LayoutParams(0, -2, 1f));
        tr.addView(k.num(k.money(total), 22f, th.ACC, true));
        c.addView(tr, k.full(14));
        c.addView(k.txt("提交后将立即确认出库并扣减库存，可在网页端撤单回滚。", Kit.T_MICRO, th.DIM), k.full(14));
        c.addView(k.primaryBtn("确认提交", () -> { h.hideSheet(); doSubmit(); }), k.full(0));
        h.showSheet("确认开单", "提交前请核对", c);
    }

    private void doSubmit() {
        final List<JSONObject> snapshot = new ArrayList<>(h.draft.lines);
        final long whId = h.draft.whId;
        final long custId = h.draft.custId;
        final String note = h.draft.note;
        h.bg(() -> {
            JSONObject body = new JSONObject();
            try {
                body.put("warehouse_id", whId);
                if (custId != 0) body.put("customer_id", custId);
                if (!note.isEmpty()) body.put("note", note);
                JSONArray items = new JSONArray();
                for (JSONObject ln : snapshot) {
                    JSONObject it = new JSONObject();
                    it.put("product_id", ln.optLong("id"));
                    it.put("qty", ln.optInt("qty", 1));
                    it.put("price", ln.optDouble("price", 0));
                    // v3.49 行上锁定序列号：后端确认出库时逐件跃迁为 sold
                    JSONArray sns = ln.optJSONArray("sns");
                    if (ln.optInt("st", 0) == 1 && sns != null && sns.length() > 0) {
                        it.put("serial_nos", sns);
                    }
                    items.put(it);
                }
                body.put("items", items);
                JSONObject r = Api.post(h, "/api/sales", body);
                long sid = r.optLong("id");
                if (sid == 0) throw new Api.ApiException("开单失败，请重试");
                // v3.104：信用额度拦截 —— 后端超额时回 credit_exceeded（带额度/未结/超限合计），
                // 安卓此前把它当普通异常吞掉、既无明细也无强制通过入口；这里拦截后弹窗，与 Web 一致。
                try {
                    JSONObject cf = new JSONObject();
                    cf.put("force", false);
                    final JSONObject rr = Api.post(h, "/api/sales/" + sid + "/confirm", cf);
                    final String warn = Api.receiptWarn(rr);
                    h.ui(() -> {
                        h.draft.clear();
                        h.render();
                        showSubmitSuccess(sid, warn);
                    });
                } catch (Api.ApiException ce) {
                    if (Api.isCreditExceeded(ce)) {
                        final JSONObject cb = ce.body;
                        final long csid = sid;
                        h.ui(() -> h.showCreditExceeded(cb, () -> confirmSaleForce(csid)));
                        return; // 不走外层的 toastErr / 离线兜底
                    }
                    throw ce; // 信用外的业务错误（库存不足等）交外层 catch → toastErr
                }
            } catch (Api.ApiException | Api.AuthException e) {
                // 业务/鉴权失败：后端明确拒绝，不入离线队列（避免把无效单存进本地）
                h.ui(() -> h.toastErr(e));
            } catch (Exception e) {
                // v1.15.0 网络不可用：落本地 SQLite 离线队列，联网自动同步
                try {
                    JSONObject payload = new JSONObject();
                    payload.put("body", body);
                    JSONArray summary = new JSONArray();
                    double total = 0;
                    for (JSONObject ln : snapshot) {
                        JSONObject s = new JSONObject();
                        s.put("name", ln.optString("name", "货品"));
                        s.put("qty", ln.optInt("qty", 1));
                        double price = ln.optDouble("price", 0);
                        s.put("price", k.money(price));
                        s.put("sub", k.money(price * ln.optInt("qty", 1)));
                        summary.put(s);
                        total += price * ln.optInt("qty", 1);
                    }
                    payload.put("items_summary", summary);
                    payload.put("customer_name", h.draft.custName);
                    payload.put("note", note);
                    payload.put("total", k.money(total));
                    if (!h.draft.signB64.isEmpty()) payload.put("signature", h.draft.signB64);
                    String no = OfflineDb.get(h).insertOrder(Api.wsName(h), "sales", payload.toString());
                    h.ui(() -> {
                        h.draft.clear();
                        h.render();
                        h.toast("网络不可用，已离线保存（单号 " + no + "），联网后自动同步");
                    });
                } catch (Exception saveErr) {
                    h.ui(() -> h.toastErr(saveErr));
                }
            }
        });
    }

    /** v3.104 信用超限后强制通过：带 force=true 重确认，成功走与原确认相同的开单完成面板 */
    private void confirmSaleForce(final long sid) {
        h.bg(() -> {
            try {
                JSONObject cf = new JSONObject();
                cf.put("force", true);
                final JSONObject rr = Api.post(h, "/api/sales/" + sid + "/confirm", cf);
                final String warn = Api.receiptWarn(rr);
                h.ui(() -> {
                    h.draft.clear();
                    h.render();
                    showSubmitSuccess(sid, warn);
                });
            } catch (Exception e) {
                h.ui(() -> h.toastErr(e));
            }
        });
    }

    /** 开单成功后的动作面板：可继续开单，或一键对该单发起退货（深链接到退货屏，按原单退） */
    private void showSubmitSuccess(final long sid, final String warn) {
        LinearLayout c = k.col();
        c.addView(k.strong("✓ 开单成功", Kit.T_H3, th.OK));
        c.addView(k.txt("单号 #" + sid + " 已确认出库", Kit.T_SM, th.SUB), k.fullTop(4));
        if (warn != null && !warn.isEmpty()) {
            c.addView(k.txt("⚠ " + warn, Kit.T_SM, th.WARN), k.fullTop(6));
        }
        c.addView(k.primaryBtn("退货此单", () -> {
            h.hideSheet();
            h.push("returns", String.valueOf(sid));
        }), k.fullTop(14));
        c.addView(k.ghostBtn("继续开单", () -> h.hideSheet()), k.fullTop(8));
        h.showSheet("开单完成", "单号 #" + sid, c);
    }
}
