#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""小莓ERP · 线上收款 效果图生成器（可复现）

用法：
    python3 gen_fpq_poster.py out.svg out.png [2]        # 对外版（通道用「聚合」中性表述）
    VARIANT=live python3 gen_fpq_poster.py out.svg out.png 2   # 实景版（通道名与 App 一致，仅限内部）

依赖：rsvg-convert（brew install librsvg）；中文用系统 PingFang SC。
产出：1600x1200 画布 × zoom，@2x = 3200x2400，矢量无损。

❗合规：对外物料（商店截图/描述）禁出现第三方消费品牌字样与图形，
  默认 variant 已把支付通道中性化；实景版仅供内部参考，勿对外。
"""
无第三方消费品牌字样/图形；支付通道以「聚合」中性表述。"""
import subprocess, sys, os

W, H = 1600, 1200
FONT = "PingFang SC, Hiragino Sans GB, Heiti SC, Helvetica Neue, Arial, sans-serif"

# ---------- palette (ocean theme，与 ERP 系统一致) ----------
BLUE      = "#2563EB"
BLUE_HI   = "#3B82F6"
BLUE_DEEP = "#1D4ED8"
BLUE_TINT = "#EFF6FF"
BLUE_LINE = "#DBEAFE"
NAVY      = "#0B1220"
INK       = "#1E293B"
MUTED     = "#64748B"
FAINT     = "#94A3B8"
LINE      = "#E2E8F0"
CARD      = "#FFFFFF"
FIELD     = "#F8FAFC"
PAGE      = "#F6F8FC"
GREEN     = "#10B981"
GREEN_DK  = "#047857"
GREEN_MD  = "#059669"
GREEN_TINT= "#ECFDF5"
GREEN_LINE= "#A7F3D0"

S = []


def add(x):
    S.append(x)


def esc(t):
    return (t.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;"))


def txt(x, y, s, size=14, fill=INK, weight="400", anchor="start", opacity=None, ls=None):
    a = f' text-anchor="{anchor}"' if anchor != "start" else ""
    o = f' opacity="{opacity}"' if opacity else ""
    l = f' letter-spacing="{ls}"' if ls else ""
    add(f'<text x="{x}" y="{y}" font-family="{FONT}" font-size="{size}" font-weight="{weight}" fill="{fill}"{a}{o}{l}>{esc(s)}</text>')


def rect(x, y, w, h, rx=0, fill=CARD, stroke=None, sw=1, filt=None, extra=""):
    f = f' filter="url(#{filt})"' if filt else ""
    st = f' stroke="{stroke}" stroke-width="{sw}"' if stroke else ""
    add(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" fill="{fill}"{st}{f}{extra}/>')


def circ(cx, cy, r, fill, stroke=None, sw=1, filt=None):
    f = f' filter="url(#{filt})"' if filt else ""
    st = f' stroke="{stroke}" stroke-width="{sw}"' if stroke else ""
    add(f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="{fill}"{st}{f}/>')


def line(x1, y1, x2, y2, stroke=LINE, sw=1):
    add(f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="{stroke}" stroke-width="{sw}"/>')


# ---------- fake QR pattern (decorative mockup, 不可扫描) ----------
def qr(x0, y0, m, n=24, color=NAVY):
    """确定性伪随机模块图；含三个定位角。"""
    total = m * n
    out = [f'<rect x="{x0}" y="{y0}" width="{total}" height="{total}" fill="#FFFFFF"/>']

    def finder(fx, fy):
        o = m * 7
        out.append(f'<rect x="{fx}" y="{fy}" width="{o}" height="{o}" rx="{m*0.8}" fill="{color}"/>')
        out.append(f'<rect x="{fx+ m}" y="{fy+ m}" width="{o-2*m}" height="{o-2*m}" rx="{m*0.4}" fill="#FFFFFF"/>')
        out.append(f'<rect x="{fx+2*m}" y="{fy+2*m}" width="{o-4*m}" height="{o-4*m}" rx="{m*0.3}" fill="{color}"/>')

    zones = [(0, 0), (n - 7, 0), (0, n - 7)]
    finder(x0, y0)
    finder(x0 + (n - 7) * m, y0)
    finder(x0, y0 + (n - 7) * m)

    def in_finder(i, j):
        for (zi, zj) in zones:
            if zi - 1 <= i <= zi + 7 and zj - 1 <= j <= zj + 7:
                return True
        return False

    seed = 20260912
    for j in range(n):
        for i in range(n):
            if in_finder(i, j):
                continue
            seed = (seed * 1103515245 + 12345) & 0x7FFFFFFF
            if (seed >> 16) & 1:
                out.append(f'<rect x="{x0+i*m}" y="{y0+j*m}" width="{m}" height="{m}" fill="{color}"/>')
    add("".join(out))


def phone(px, py, shadow="sh-lg"):
    """机身（深色中框 + 浅色屏幕）"""
    rect(px, py, 300, 620, 40, fill="#1E293B", filt=shadow)
    rect(px + 9, py + 9, 282, 602, 32, fill=PAGE)
    # punch-hole
    circ(px + 150, py + 26, 5, "#0F172A")


def statusbar(px, py, label="9:41"):
    """状态栏：时间 + 信号 + 电量（严格约束在屏幕安全区内）"""
    sl, sr = px + 9, px + 291          # 屏幕左右边界
    txt(sl + 18, py + 30, label, 12, NAVY, "700")
    bx = sr - 29                        # 电量右缘留 14px 安全边距
    for k, hh in enumerate([4, 6, 8, 10]):
        add(f'<rect x="{sr-58+k*5}" y="{py+30-hh}" width="3" height="{hh}" rx="1" fill="{NAVY}"/>')
    rect(bx, py + 22, 15, 8, 2.5, fill="none", stroke=NAVY, sw=1.2)
    add(f'<rect x="{bx+2}" y="{py+24}" width="9" height="4" rx="1" fill="{NAVY}"/>')


def check(cx, cy, r=17):
    circ(cx, cy, r, GREEN)
    add(f'<path d="M {cx-7} {cy} l 5 5 l 9 -10" stroke="#FFFFFF" stroke-width="3" '
        f'fill="none" stroke-linecap="round" stroke-linejoin="round"/>')


# =====================================================================
# 0. defs
# =====================================================================
add(f'''<defs>
  <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#F9FBFF"/><stop offset="1" stop-color="#E7F0FE"/>
  </linearGradient>
  <linearGradient id="brand" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#3B82F6"/><stop offset="1" stop-color="#1D4ED8"/>
  </linearGradient>
  <linearGradient id="btn" x1="0" y1="0" x2="1" y2="0">
    <stop offset="0" stop-color="#3B82F6"/><stop offset="1" stop-color="#2563EB"/>
  </linearGradient>
  <pattern id="dots" width="34" height="34" patternUnits="userSpaceOnUse">
    <circle cx="2" cy="2" r="1.6" fill="#2563EB" opacity="0.10"/>
  </pattern>

  <filter id="sh-sm" x="-40%" y="-40%" width="180%" height="180%">
    <feGaussianBlur in="SourceAlpha" stdDeviation="4" result="b"/>
    <feOffset in="b" dx="0" dy="3" result="o"/>
    <feFlood flood-color="#1E3A8A" flood-opacity="0.10" result="c"/>
    <feComposite in="c" in2="o" operator="in" result="s"/>
    <feMerge><feMergeNode in="s"/><feMergeNode in="SourceGraphic"/></feMerge>
  </filter>
  <filter id="sh-lg" x="-30%" y="-30%" width="160%" height="160%">
    <feGaussianBlur in="SourceAlpha" stdDeviation="16" result="b"/>
    <feOffset in="b" dx="0" dy="12" result="o"/>
    <feFlood flood-color="#1E3A8A" flood-opacity="0.16" result="c"/>
    <feComposite in="c" in2="o" operator="in" result="s"/>
    <feMerge><feMergeNode in="s"/><feMergeNode in="SourceGraphic"/></feMerge>
  </filter>
  <filter id="soft" x="-60%" y="-60%" width="220%" height="220%">
    <feGaussianBlur stdDeviation="60"/>
  </filter>
</defs>''')

# =====================================================================
# 1. background
# =====================================================================
rect(0, 0, W, H, 0, fill="url(#bg)")
add(f'<circle cx="1470" cy="70" r="300" fill="#2563EB" opacity="0.10" filter="url(#soft)"/>')
add(f'<circle cx="120" cy="1105" r="270" fill="#3B82F6" opacity="0.08" filter="url(#soft)"/>')
rect(0, 0, W, H, 0, fill="url(#dots)")

# =====================================================================
# 2. header
# =====================================================================
rect(76, 68, 64, 64, 18, fill="url(#brand)", filt="sh-sm")
txt(108, 113, "莓", 34, "#FFFFFF", "700", "middle")
txt(162, 105, "小莓ERP", 38, NAVY, "700")
txt(316, 105, "· 线上收款", 38, BLUE, "700")
txt(162, 147, "远程收款链接 · 客户不在场也能收 · 支付即核销", 19, "#475569", "400")

rect(1316, 80, 208, 44, 22, fill="#FFFFFF", stroke=BLUE_LINE, sw=1.5, filt="sh-sm")
circ(1342, 102, 5, BLUE)
txt(1358, 108, "erp.mbbm.asia", 15, BLUE, "600")
line(76, 178, 1524, 178)

# =====================================================================
# 3. step labels
# =====================================================================
STEPS = [("1", 142, "录入金额 · 发起收款"), ("2", 716, "生成链接 · 发给客户"), ("3", 1290, "客户扫码 · 付款成功")]
for num, cx, label in STEPS:
    circ(cx, 216, 13, BLUE)
    txt(cx, 221, num, 14.5, "#FFFFFF", "700", "middle")
    txt(cx + 22, 222, label, 16, INK, "600")

# =====================================================================
# 4. phone A —— 商户端 · 发起收款
# =====================================================================
PAX, PAY = 76, 254
phone(PAX, PAY)
statusbar(PAX, PAY)
txt(103, 336, "发起收款", 22, NAVY, "700")
txt(103, 358, "生成收款链接，发给客户扫码支付", 11.5, MUTED)
rect(99, 374, 254, 388, 18, fill=CARD, stroke=LINE, filt="sh-sm")
txt(117, 402, "收款金额", 12, MUTED)
rect(115, 412, 222, 52, 12, fill=FIELD, stroke=LINE)
txt(131, 447, "¥", 16, BLUE, "700")
txt(149, 448, "1,280.00", 25, NAVY, "700")
txt(117, 490, "备注（选填）", 12, MUTED)
rect(115, 500, 222, 42, 12, fill=FIELD, stroke=LINE)
txt(131, 527, "工程机械配件 · 液压泵总成", 12.5, "#475569")
txt(117, 572, "收款通道", 12, MUTED)

# 通道文案：默认走「聚合」中性表述（可用于一切对外物料）；
# VARIANT=live 时改用与 App 实际界面一致的通道名（仅限内部参考）。
LIVE = os.environ.get("VARIANT", "neutral") == "live"
CHIPS = ([("聚合主扫", True), ("聚合被扫", False), ("银行卡", False), ("数字人民币", False)]
         if not LIVE else
         [("微信", True), ("支付宝", False), ("银联", False), ("翼支付", False)])
for i, (name, on) in enumerate(CHIPS):
    cx = 115 + (i % 2) * 115
    cy = 582 + (i // 2) * 40
    if on:
        rect(cx, cy, 107, 32, 10, fill=BLUE)
        txt(cx + 53.5, cy + 21, name, 12.5, "#FFFFFF", "600", "middle")
    else:
        rect(cx, cy, 107, 32, 10, fill=FIELD, stroke=LINE)
        txt(cx + 53.5, cy + 21, name, 12.5, "#475569", "500", "middle")

rect(115, 674, 222, 48, 14, fill="url(#btn)", filt="sh-sm")
txt(226, 704, "生成收款链接", 16, "#FFFFFF", "700", "middle")
txt(226, 742, "支付结果自动核销到既有收款项", 11, FAINT, "400", "middle")
rect(115, 788, 222, 44, 12, fill=BLUE_TINT, stroke=BLUE_LINE)
txt(226, 815, "收款链接可复制 / 分享给客户", 11.5, BLUE, "600", "middle")

# =====================================================================
# 5. phone B —— 链接已生成 · 等待支付
# =====================================================================
PBX, PBY = 650, 254
phone(PBX, PBY)
statusbar(PBX, PBY)
txt(677, 336, "发起收款", 20, NAVY, "700")
txt(925, 336, "自动查询中", 12, BLUE, "600", "end")
rect(673, 360, 254, 430, 18, fill=CARD, stroke=LINE, filt="sh-sm")

rect(691, 378, 78, 22, 11, fill=BLUE_TINT)
txt(730, 393, "链接已生成", 11, BLUE, "600", "middle")
txt(800, 442, "¥1,280.00", 32, NAVY, "700", "middle")
txt(800, 468, CHIPS[0][0] + " 收款 · 客户扫码付款", 11.5, MUTED, "400", "middle")

rect(752, 486, 96, 96, 12, fill="#FFFFFF", stroke=LINE)
qr(752, 486, 4, 24)

rect(691, 598, 218, 36, 10, fill=FIELD, stroke=LINE)
txt(705, 621, "erp.mbbm.asia/pay.html?o=…", 11, "#475569")

rect(691, 644, 140, 40, 12, fill="url(#btn)", filt="sh-sm")
txt(761, 669, "复制收款链接", 12.5, "#FFFFFF", "600", "middle")
rect(839, 644, 70, 40, 12, fill=BLUE_TINT, stroke=BLUE_LINE)
txt(874, 669, "分享", 12.5, BLUE, "600", "middle")

rect(691, 692, 218, 36, 12, fill=FIELD, stroke=LINE)
txt(800, 715, "浏览器打开", 12.5, "#475569", "500", "middle")

circ(700, 752, 4.5, BLUE)
txt(712, 757, "等待支付…", 12.5, BLUE, "600")
txt(909, 757, "每 4 秒自动查询", 10.5, FAINT, "400", "end")

rect(673, 812, 254, 44, 12, fill=GREEN_TINT, stroke=GREEN_LINE)
txt(800, 839, "付款后自动核销，无需人工对账", 11.5, GREEN_DK, "600", "middle")

# =====================================================================
# 6. phone C —— 客户端公开收款页（付款成功）
# =====================================================================
PCX, PCY = 1224, 254
phone(PCX, PCY)
statusbar(PCX, PCY)
rect(1249, 312, 30, 30, 9, fill="url(#brand)")
txt(1264, 334, "莓", 16, "#FFFFFF", "700", "middle")
txt(1289, 335, "小莓ERP", 17, NAVY, "700")
txt(1499, 335, "收款", 13, MUTED, "400", "end")

rect(1247, 356, 254, 440, 18, fill=CARD, stroke=LINE, filt="sh-sm")
txt(1374, 392, "收款金额", 12, MUTED, "400", "middle")
txt(1374, 433, "¥1,280.00", 34, NAVY, "700", "middle")
rect(1336, 448, 76, 24, 12, fill=BLUE_TINT, stroke=BLUE_LINE)
txt(1374, 465, CHIPS[0][0], 11, BLUE, "600", "middle")

rect(1310, 486, 128, 128, 14, fill="#FFFFFF", stroke=LINE)
qr(1314, 490, 5, 24)

txt(1374, 640, "请扫码完成付款 · 支付结果实时同步", 12, MUTED, "400", "middle")
line(1275, 660, 1473, 660)

rect(1275, 676, 198, 104, 16, fill=GREEN_TINT, stroke=GREEN_LINE)
check(1374, 704)
txt(1374, 742, "收款成功", 18, GREEN_DK, "700", "middle")
txt(1374, 764, "本笔收款已到账并自动核销", 11.5, GREEN_MD, "500", "middle")
txt(1374, 826, "支付凭据不落库 · 服务端环境变量注入", 10.5, FAINT, "400", "middle")

# =====================================================================
# 7. flow arrows
# =====================================================================
for cx, label in [(513, "复制 / 分享给客户"), (1087, "客户扫码支付")]:
    circ(cx, 566, 23, "#FFFFFF", stroke=BLUE_LINE, sw=1.5, filt="sh-sm")
    txt(cx, 575, "→", 21, BLUE, "700", "middle")
    txt(cx, 620, label, 12.5, BLUE, "600", "middle")

# =====================================================================
# 8. feature strip
# =====================================================================
txt(76, 946, "线上收款能力", 19, NAVY, "700")
txt(1524, 946, "小莓ERP · 经营决策 → 在线收款", 13, MUTED, "400", "end")

FEATS = [
    ("扫", "主扫收款", "顾客扫商户收款码", "异步通知自动核销"),
    ("收", "被扫收款", "收银端扫付款码", "实时返回支付结果"),
    ("链", "远程收款链接", "发给客户，异地也能", "扫码完成付款"),
    ("核", "支付即核销", "挂销售单累加已收", "无需手工对账"),
    ("单", "订单查询 / 关单", "状态以主动查询为准", "未支付订单可关闭"),
    ("退", "退款 / 撤销", "支持全额或多次", "部分退款"),
]
for i, (g, title, d1, d2) in enumerate(FEATS):
    x = 76 + i * 244
    rect(x, 974, 228, 112, 16, fill=CARD, stroke=LINE, filt="sh-sm")
    rect(x + 18, 992, 34, 34, 10, fill=BLUE_TINT)
    txt(x + 35, 1016, g, 17, BLUE, "700", "middle")
    txt(x + 62, 1011, title, 14.5, NAVY, "700")
    txt(x + 18, 1046, d1, 11.5, MUTED)
    txt(x + 18, 1064, d2, 11.5, MUTED)

line(76, 1114, 1524, 1114)
txt(76, 1148, "小莓ERP系统 · erp.mbbm.asia", 12, FAINT)
txt(1524, 1148, "MBBM 生态 · 数据自主可控", 12, FAINT, "400", "end")

# =====================================================================
svg = (f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" '
       f'viewBox="0 0 {W} {H}">' + "".join(S) + "</svg>")

out_svg = sys.argv[1] if len(sys.argv) > 1 else "poster.svg"
out_png = sys.argv[2] if len(sys.argv) > 2 else "poster.png"
scale = sys.argv[3] if len(sys.argv) > 3 else "2"
open(out_svg, "w", encoding="utf-8").write(svg)
subprocess.run(["rsvg-convert", "-z", scale, out_svg, "-o", out_png], check=True)
print(f"OK  {out_svg}  ->  {out_png}  ({os.path.getsize(out_svg)}B svg)")
