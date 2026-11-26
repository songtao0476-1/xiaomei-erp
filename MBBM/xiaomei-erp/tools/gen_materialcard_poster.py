#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""小莓ERP · 物料卡（v3.36 精修）效果图：深色红黑 / 商务蓝白 双主题对照。
依赖 rsvg-convert。用法：python3 gen_materialcard_poster.py out.svg out.png 2"""
import subprocess, sys, os

W, H = 1600, 1400
FONT = "PingFang SC, Hiragino Sans GB, Heiti SC, Helvetica Neue, Arial, sans-serif"
S = []


def add(x): S.append(x)


def esc(t): return str(t).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def txt(x, y, s, size=13, fill="#0F172A", weight="400", anchor="start", op=None):
    a = f' text-anchor="{anchor}"' if anchor != "start" else ""
    o = f' opacity="{op}"' if op else ""
    add(f'<text x="{x}" y="{y}" font-family="{FONT}" font-size="{size}" font-weight="{weight}" '
        f'fill="{fill}"{a}{o}>{esc(s)}</text>')


def rect(x, y, w, h, rx=0, fill="#fff", stroke=None, sw=1, filt=None):
    st = f' stroke="{stroke}" stroke-width="{sw}"' if stroke else ""
    f = f' filter="url(#{filt})"' if filt else ""
    add(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" fill="{fill}"{st}{f}/>')


def circ(cx, cy, r, fill):
    add(f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="{fill}"/>')


def line(x1, y1, x2, y2, stroke, sw=1):
    add(f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="{stroke}" stroke-width="{sw}"/>')


# ---------------- 主题（取 app 内 8 套主题里的两套真实色值） ----------------
THEMES = {
    "ocean": dict(
        label="商务蓝白 ocean（浅）", bg="#F1F5F9", panel="#FFFFFF", panel2="#F8FAFC", line="#E2E8F0",
        txt="#0F172A", txt2="#475569", txt3="#94A3B8", acc="#2563EB", accHi="#3B82F6",
        soft="rgba(37,99,235,0.10)", akline="rgba(37,99,235,0.35)", ok="#16A34A", grad="mcgrad",
        warn="#D97706", danger="#DC2626", inset="rgba(15,23,42,0.04)", grad2="#BFDBFE",
        topbar="#FFFFFF", shadow="sh-lg"),
    "dark": dict(
        label="暗夜红黑 dark（默认）", bg="#0A0B0E", panel="#171A21", panel2="#1E222B", line="#262B36",
        txt="#EDEFF4", txt2="#A2A9B8", txt3="#6B7280", acc="#E53935", accHi="#FF5A52",
        soft="rgba(229,57,53,0.16)", akline="rgba(229,57,53,0.40)", ok="#22C55E", grad="mcgradD",
        warn="#F59E0B", danger="#EF4444", inset="rgba(255,255,255,0.05)", grad2="rgba(229,57,53,0.18)",
        topbar="#111318", shadow="sh-lg"),
}

# ---------------- 假数据（与 jsdom 验收同一套） ----------------
G = dict(name="液压泵总成", code="WX-2024-0187", model="PC200-8", unit="件",
         whs=[("渭南主仓", 36), ("西安中转仓", 8), ("渭南备件库", 0)],
         total=44, safe=20, cost=860.0, sale=1280.0, gp=420.0, gpr="32.8%")
KV1 = [("物料编码", G["code"], "acc"), ("商品名称", G["name"], ""), ("规格", "HP-220 · 铸铁", ""),
       ("机型 / 型号", "PC200-8", ""), ("SKU", G["code"], ""), ("条形码", "6971234567890", ""),
       ("分类", "液压件", ""), ("计量单位", "件", ""), ("多单位换算", "1 箱 = 12 件", ""),
       ("批次管理", "启用", ""), ("保质期", "730 天（提前 60 天）", ""), ("备注", "PC200-8 / PC210 回路", "")]
KV2 = [("进价（成本）", "¥860.00", ""), ("售价", "¥1,280.00", "acc"),
       ("单位毛利", "¥420.00", "ok"), ("毛利率", G["gpr"], "")]
ALTS = [("液压泵总成（副厂）", "WX-2024-0188", "PC200-8", 12, "¥980.00", "¥640.00"),
        ("液压泵修理包", "WX-2024-0190", "—", 0, "¥160.00", "¥90.00")]


def chip(x, y, text, T, kind="soft", pad=9, size=12.5, h=24, r=8):
    """小标签：soft=主色浅底 / solid=主色实底 / ghost=中性"""
    w = len(text) * size + pad * 2
    if kind == "solid":
        rect(x, y, w, h, r, fill=T["acc"]); c, bg = "#fff", T["acc"]
    elif kind == "ghost":
        rect(x, y, w, h, r, fill=T["panel2"], stroke=T["line"]); c = T["txt2"]
    else:
        rect(x, y, w, h, r, fill=T["soft"], stroke=T["akline"], sw=1); c = T["acc"]
    txt(x + w / 2, y + h / 2 + 4.4, text, size, c, "700", "middle")
    return w


def btn(x, y, label, T, kind="ghost", h=36, size=12.5, pad=14):
    w = len(label) * size + pad * 2
    if kind == "primary":
        rect(x, y, w, h, 10, fill=T["acc"]); c = "#fff"
    else:
        rect(x, y, w, h, 10, fill=T["panel2"], stroke=T["line"]); c = T["txt2"]
    txt(x + w / 2, y + h / 2 + 4.4, label, size, c, "600", "middle")
    return w


def section(x, y, title, T, note="", right=None):
    rect(x, y - 11, 3, 15, 1.5, fill=T["acc"])
    txt(x + 9, y, title, 13, T["txt"], "800")
    if note:
        txt(x + 9 + len(title) * 13 + 8, y, note, 11, T["txt3"], "600")
    if right:
        rx = x  # 由调用方定位
    return


def panel(px, py, w, h, T):
    """一整套「物料卡」界面：商品管理入口行 + 弹窗。
    弹窗按**真实 max-width:560px** 绘制（内宽 516px），故 KPI 四列 / KV 三列。"""
    rect(px, py, w, h, 18, fill=T["bg"])
    # —— 顶栏 ——
    rect(px, py, w, 46, 18, fill=T["topbar"])
    rect(px, py + 28, w, 18, 0, fill=T["topbar"])
    line(px, py + 46, px + w, py + 46, T["line"])
    txt(px + 18, py + 29, "小莓ERP", 15, T["txt"], "800")
    txt(px + 96, py + 29, "商品管理", 13, T["txt2"], "600")
    txt(px + w - 18, py + 29, T["label"], 12, T["txt3"], "600", "end")
    # —— 入口行 ——
    ry = py + 60
    rect(px + 14, ry, w - 28, 46, 11, fill=T["panel2"], stroke=T["line"])
    txt(px + 30, ry + 29, G["name"], 13.5, T["txt"], "700")
    txt(px + 168, ry + 29, G["code"], 12, T["txt3"])
    txt(px + 286, ry + 29, "在库 44 件", 12, T["txt2"], "600")
    btn(px + w - 14 - 92, ry + 5, "物料卡", T, "primary", 36, 12.5, 16)

    # —— 弹窗 ——
    cw = 560
    pad = 22
    iw = cw - pad * 2                     # 516
    cx = px + (w - cw) / 2
    bodyH = (18 + 132 + 16 + 74 + 20      # 卡头 + KPI
             + 12 + 40 + 22               # 库存分布
             + 12 + 46 * 4 + 22           # 基本信息（3 列 × 4 行）
             + 12 + 46 + 22               # 价格与核算
             + 12 + 74)                   # 可互换替代件
    ch = 52 + 5 + bodyH + 56
    cy = ry + 60
    rect(cx, cy, cw, ch, 16, fill=T["panel"], stroke=T["line"], filt=T["shadow"])
    txt(cx + 18, cy + 33, "物料卡", 16, T["txt"], "800")
    txt(cx + cw - 20, cy + 33, "×", 20, T["txt3"], "400", "middle")
    line(cx, cy + 52, cx + cw, cy + 52, T["line"])
    add(f'<rect x="{cx}" y="{cy+52}" width="{cw}" height="5" fill="url(#{T["grad"]})"/>')

    bx = cx + pad
    y = cy + 52 + 5 + 18

    # ---- 卡头（缩略图 / 名称+标签 / 操作）----
    rect(bx, y, 88, 88, 14, fill='url(#accgrad)')
    txt(bx + 44, y + 56, G["name"][0], 34, "#fff", "800", "middle")
    tx = bx + 88 + 16
    txt(tx, y + 24, G["name"], 19, T["txt"], "800")
    cs = tx
    cs += chip(cs, y + 34, "物料编码 " + G["code"], T, "solid", 8, 12, 23, 8) + 6
    cs += chip(cs, y + 34, G["model"], T, "soft", 8, 12, 23, 8) + 6
    chip(cs, y + 34, "液压件", T, "ghost", 8, 12, 23, 8)
    txt(tx, y + 80, "条码 / SKU：6971234567890", 12, T["txt3"])
    # 「操作条」独立一行右对齐：560px 弹窗下 thumb+信息块+3 按钮会 flex-wrap 换行，此处按真实行为绘制
    a1, a2, a3 = "打印物料卡", "标签打印", "编辑商品"
    widths = [len(a1) * 12.5 + 28, len(a2) * 12.5 + 28, len(a3) * 12.5 + 28]
    ax = cx + cw - pad - (sum(widths) + 16)
    ay = y + 96
    nx = ax + btn(ax, ay, a1, T, "primary", 36, 12.5, 14) + 8
    nx += btn(nx, ay, a2, T, "ghost", 36, 12.5, 14) + 8
    btn(nx, ay, a3, T, "ghost", 36, 12.5, 14)
    y += 132 + 16

    # ---- KPI 四宫格 ----
    kpis = [("在库合计", "44", " 件", T["ok"], "3 个仓库"),
            ("安全库存", "20", " 件", T["acc"], "库存充足"),
            ("售价", "¥1,280.00", "", T["acc"], "进价 ¥860.00"),
            ("单位毛利", "¥420.00", "", T["ok"], "毛利率 32.8%")]
    gap = 10
    kw = (iw - gap * 3) / 4
    for i, (k, v, u, vc, sx) in enumerate(kpis):
        kx = bx + i * (kw + gap)
        rect(kx, y, kw, 74, 12, fill=T["panel2"], stroke=T["line"])
        txt(kx + 11, y + 22, k, 11, T["txt3"])
        txt(kx + 11, y + 52, v, 18, vc, "800")
        if u:
            txt(kx + 11 + len(v) * 10.8 + 2, y + 52, u, 11, T["txt3"], "600")
        txt(kx + 11, y + 67, sx, 11, T["txt3"])
    y += 74 + 20

    # ---- 库存分布 ----
    section(bx, y, "库存分布", T, "按仓库")
    rb = btn(cx + cw - pad - 106, y - 20, "出入库流水", T, "ghost", 30, 11, 11)
    btn(cx + cw - pad - 106 + rb + 8, y - 20, "调整库存", T, "ghost", 30, 11, 11)
    y += 12
    wgap = 8
    ww = (iw - wgap * 2) / 3
    for i, (nm, q) in enumerate(G["whs"]):
        wx = bx + i * (ww + wgap)
        rect(wx, y, ww, 40, 11, fill=T["panel2"], stroke=T["line"])
        txt(wx + 12, y + 26, nm, 12.5, T["txt2"], "600")
        c = T["txt3"] if q == 0 else T["txt"]
        txt(wx + ww - 12, y + 26, f"{q} 件", 14, c, "800", "end")
    y += 40 + 22

    # ---- 基本信息（3 列 × 4 行）----
    section(bx, y, "基本信息", T)
    y += 12
    cols, rows, ch2 = 3, 4, 46
    cw2 = iw / cols
    rect(bx, y, iw, ch2 * rows, 12, fill=T["panel"], stroke=T["line"])
    for i in range(1, cols):
        line(bx + cw2 * i, y, bx + cw2 * i, y + ch2 * rows, T["line"])
    for r in range(1, rows):
        line(bx, y + ch2 * r, bx + iw, y + ch2 * r, T["line"])
    for idx, (k, v, cls) in enumerate(KV1):
        r, c = divmod(idx, cols)
        kx = bx + c * cw2
        ky = y + r * ch2
        txt(kx + 11, ky + 17, k, 11, T["txt3"])
        txt(kx + 11, ky + 35, v, 12.5, (T["acc"] if cls == "acc" else T["txt"]), "600")
    y += ch2 * rows + 22

    # ---- 价格与核算（4 列 1 行）----
    section(bx, y, "价格与核算", T)
    y += 12
    cw3 = iw / 4
    rect(bx, y, iw, 46, 12, fill=T["panel"], stroke=T["line"])
    for i in range(1, 4):
        line(bx + cw3 * i, y, bx + cw3 * i, y + 46, T["line"])
    for idx, (k, v, cls) in enumerate(KV2):
        kx = bx + idx * cw3
        txt(kx + 11, y + 17, k, 11, T["txt3"])
        txt(kx + 11, y + 35, v, 12.5, {"acc": T["acc"], "ok": T["ok"]}.get(cls, T["txt"]), "600")
    y += 46 + 22

    # ---- 可互换替代件 ----
    section(bx, y, "可互换替代件", T)
    btn(cx + cw - pad - 90, y - 20, "管理互换", T, "ghost", 30, 11, 11)
    y += 12
    agap = 8
    aw = (iw - agap) / 2
    for i, (nm, code, fit, q, sp, cp) in enumerate(ALTS):
        ax2 = bx + i * (aw + agap)
        rect(ax2, y, aw, 74, 11, fill=T["panel2"], stroke=T["line"])
        txt(ax2 + 11, y + 20, nm, 13, T["txt"], "700")
        txt(ax2 + 11, y + 36, code + " · 可适配 " + fit, 11, T["txt3"])
        qc = T["ok"] if q > 0 else T["danger"]
        qs = f"在库 {q} 件" if q > 0 else "缺货"
        txt(ax2 + 11, y + 60, qs, 12.5, qc, "800")
        txt(ax2 + 11 + len(qs) * 8 + 12, y + 60, sp, 12, T["txt2"], "600")
        txt(ax2 + 11 + len(qs) * 8 + 12 + len(sp) * 7 + 12, y + 60, cp, 12, T["txt3"], "600")
    y += 74

    # ---- 弹窗底栏 ----
    fy = cy + ch - 56
    line(cx, fy, cx + cw, fy, T["line"])
    txt(cx + pad, fy + 34, "数据取自当前账套实时档案", 11.5, T["txt3"])
    labels = ["复制编码", "复制条码", "打印物料卡"]
    ws_ = [len(t) * 12.5 + 28 for t in labels]
    fx = cx + cw - pad - (sum(ws_) + 16)
    fx += btn(fx, fy + 11, labels[0], T, "ghost", 36, 12.5, 14) + 8
    fx += btn(fx, fy + 11, labels[1], T, "ghost", 36, 12.5, 14) + 8
    btn(fx, fy + 11, labels[2], T, "primary", 36, 12.5, 14)


# ===================== defs =====================
add(f'''<defs>
  <linearGradient id="accgrad" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#3B82F6"/><stop offset="1" stop-color="#1D4ED8"/></linearGradient>
  <linearGradient id="mcgrad" x1="0" y1="0" x2="1" y2="0">
    <stop offset="0" stop-color="#2563EB"/><stop offset="0.52" stop-color="#3B82F6"/>
    <stop offset="1" stop-color="#BFDBFE"/></linearGradient>
  <linearGradient id="mcgradD" x1="0" y1="0" x2="1" y2="0">
    <stop offset="0" stop-color="#E53935"/><stop offset="0.52" stop-color="#FF5A52"/>
    <stop offset="1" stop-color="rgba(229,57,53,0.18)"/></linearGradient>
  <pattern id="dots" width="34" height="34" patternUnits="userSpaceOnUse">
    <circle cx="2" cy="2" r="1.6" fill="#2563EB" opacity="0.08"/></pattern>
  <filter id="sh-lg" x="-30%" y="-30%" width="160%" height="160%">
    <feGaussianBlur in="SourceAlpha" stdDeviation="7" result="b"/>
    <feOffset in="b" dx="0" dy="8" result="o"/>
    <feFlood flood-color="#0F172A" flood-opacity="0.20" result="c"/>
    <feComposite in="c" in2="o" operator="in" result="s"/>
    <feMerge><feMergeNode in="s"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
  <filter id="soft" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="70"/></filter>
</defs>''')

rect(0, 0, W, H, 0, fill="#EEF3FB")
add('<circle cx="1500" cy="40" r="290" fill="#2563EB" opacity="0.07" filter="url(#soft)"/>')
add('<circle cx="80" cy="1380" r="260" fill="#3B82F6" opacity="0.06" filter="url(#soft)"/>')
rect(0, 0, W, H, 0, fill="url(#dots)")

# ===================== 标题 =====================
rect(60, 46, 62, 62, 17, fill="url(#accgrad)", filt="sh-sm")
txt(91, 90, "莓", 32, "#fff", "800", "middle")
txt(140, 82, "小莓ERP · 物料卡", 34, "#0B1220", "800")
txt(140, 116, "v3.36 精修：主题自适应 · 库存分布上屏 · KPI 宫格 · 低库存预警 · 操作闭环", 16.5, "#475569")
rect(1180, 58, 360, 42, 21, fill="#fff", stroke="#DBEAFE", sw=1.5)
circ(1206, 79, 5, "#2563EB")
txt(1222, 85, "同一份代码 · 8 套主题自动换色", 14.5, "#2563EB", "600")

# ===================== 双主题面板 =====================
PANEL_Y, PANEL_H = 170, 972
panel(60, PANEL_Y, 700, PANEL_H, THEMES["ocean"])
panel(840, PANEL_Y, 700, PANEL_H, THEMES["dark"])


# ===================== 底部：精修要点 =====================
rect(60, 1176, 1480, 1, 0, fill="#D8E3F5")
txt(60, 1222, "本次精修要点（5 项）", 18, "#0B1220", "800")
txt(1540, 1222, "验证：15/15 内联脚本语法通过 · jsdom 渲染断言 29/29", 13, "#475569", "400", "end")
POINTS = [("主题自适应", "旧版硬编码 6 处蓝色，深色主题下撞色；现全走语义变量"),
          ("库存分布上屏", "此前取回却从未渲染，现按仓展示并标预警"),
          ("KPI 四宫格", "在库 / 安全库存 / 售价 / 单位毛利一屏掌握"),
          ("低库存预警", "低于安全库存时插警示条 + 数值转危险色"),
          ("操作闭环", "直达出入库流水、库存调整、标签打印与编辑")]
px = 60
for i, (t, d) in enumerate(POINTS):
    x = 60 + i * 300
    rect(x, 1242, 280, 86, 14, fill="#fff", stroke="#E2E8F0", filt="sh-sm")
    rect(x + 14, 1258, 30, 30, 9, fill="#EFF6FF")
    txt(x + 29, 1280, str(i + 1), 15, "#2563EB", "800", "middle")
    txt(x + 54, 1270, t, 13.5, "#0B1220", "700")
    txt(x + 14, 1300, d[:22], 11, "#64748B")
    if len(d) > 22:
        txt(x + 14, 1316, d[22:], 11, "#64748B")

svg = (f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">'
       + "".join(S) + "</svg>")
out_svg = sys.argv[1] if len(sys.argv) > 1 else "mc.svg"
out_png = sys.argv[2] if len(sys.argv) > 2 else "mc.png"
scale = sys.argv[3] if len(sys.argv) > 3 else "2"
open(out_svg, "w", encoding="utf-8").write(svg)
subprocess.run(["rsvg-convert", "-z", scale, out_svg, "-o", out_png], check=True)
print(f"OK {out_svg} -> {out_png} ({os.path.getsize(out_svg)}B)")
