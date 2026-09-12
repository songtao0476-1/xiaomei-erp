#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""v3.37 菜单结构图生成器。

从 web/index.html 里**真实解析** NAV_GROUPS（不做手工誊抄，避免图与代码不一致），
生成暗夜红黑主题的结构图 SVG，再由 rsvg-convert 栅格化。

用法：python3 tools/gen_v337_navmap.py
"""
import io, os, re, subprocess, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HTML = os.path.join(ROOT, 'web', 'index.html')
OUTDIR = os.path.join(ROOT, 'store-shots', 'v337')
os.makedirs(OUTDIR, exist_ok=True)

# ---------- 暗夜红黑（默认主题）真实色值，取自 index.html [data-theme="dark"] ----------
BG      = '#0A0B0E'
PANEL   = '#171A21'
PANEL2  = '#1E222B'
LINE    = '#262B36'
TXT     = '#EDEFF4'
TXT2    = '#A2A9B8'
TXT3    = '#6B7280'
RED     = '#E53935'
RED_HI  = '#FF5A52'
RED_SOFT = 'rgba(229,57,53,.16)'
RED_LINE = 'rgba(229,57,53,.40)'
FONT = 'PingFang SC'

NEW_PAGES = {'mcard', 'label', 'racklabel', 'output'}


def parse_nav(src):
    i = src.find('const NAV_GROUPS')
    j = src.find('const NAV=', i)
    blk = src[i:j]
    groups = []
    for m in re.finditer(r"\{id:'([a-z]+)',label:'([^']+)'", blk):
        gid, label = m.group(1), m.group(2)
        # 该组块的正文：到下一个 {id:' 或结尾
        nxt = blk.find("{id:'", m.end())
        seg = blk[m.end(): nxt if nxt > 0 else len(blk)]
        head, _, tail = seg.partition('pages:[')
        desc = ''
        dm = re.search(r"desc:'([^']+)'", head)
        if dm:
            desc = dm.group(1)
        pages = [(a, b) for a, b in re.findall(r"\['([a-z]+)','([^']+)'", tail)]
        groups.append({'id': gid, 'label': label, 'desc': desc,
                       'top': 'top:true' in head, 'pages': pages})
    return groups


def esc(s):
    return (s.replace('&', '&amp;').replace('<', '&lt;')
             .replace('>', '&gt;').replace('"', '&quot;'))


def text_w(s, size):
    """粗略中英混排宽度：CJK 1.0em，拉丁 0.56em"""
    w = 0.0
    for ch in s:
        w += 1.0 if ord(ch) > 0x2E80 else 0.56
    return w * size


def build_svg(groups):
    PAD = 60
    W = 1760
    inner = W - PAD * 2
    GAPY = 22

    direct = [g for g in groups if g['top']]
    mains = [g for g in groups if not g['top']]
    n_pages = sum(len(g['pages']) for g in groups)

    # 单列布局：每组一张通栏卡，条目按 4 列铺开 → 编号天然 1..6，上下留白最少
    CH_HDR = 74
    CH_DESC = 30
    CH_TOP = 22
    CH_BOT = 22
    ROWH = 44
    RGAP = 10
    NCOL = 4
    SUBW = (inner - 44 - (NCOL - 1) * 16) / NCOL

    def card_h(g):
        n = len(g['pages'])
        rows = (n + NCOL - 1) // NCOL
        items = rows * ROWH + max(0, rows - 1) * RGAP
        return CH_TOP + CH_HDR + (CH_DESC if g['desc'] else 0) + 12 + items + CH_BOT

    heights = [card_h(g) for g in mains]

    HEADER_H = 168
    DIRECT_H = 108
    NOTE_H = 96
    H = int(PAD + HEADER_H + DIRECT_H + GAPY + sum(heights) + GAPY * len(heights) + NOTE_H + PAD)

    out = []
    out.append(f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">')
    out.append(f'<rect width="{W}" height="{H}" fill="{BG}"/>')
    # 顶部红色氛围光
    out.append('<defs>'
               '<radialGradient id="glow" cx="18%" cy="0%" r="70%">'
               f'<stop offset="0%" stop-color="{RED}" stop-opacity=".22"/>'
               '<stop offset="100%" stop-color="#0A0B0E" stop-opacity="0"/>'
               '</radialGradient>'
               '<linearGradient id="rule" x1="0" y1="0" x2="1" y2="0">'
               f'<stop offset="0%" stop-color="{RED}"/><stop offset="60%" stop-color="{RED_HI}" stop-opacity=".25"/>'
               '<stop offset="100%" stop-color="#0A0B0E" stop-opacity="0"/>'
               '</linearGradient></defs>')
    out.append(f'<rect width="{W}" height="520" fill="url(#glow)"/>')

    # ---------- 标题区 ----------
    y = PAD + 46
    out.append(f'<text x="{PAD}" y="{y}" font-family="{FONT}" font-size="46" font-weight="700" fill="{TXT}">小莓ERP · 一二级菜单结构</text>')
    y += 40
    out.append(f'<text x="{PAD}" y="{y}" font-family="{FONT}" font-size="23" fill="{TXT2}">'
               f'v3.37 按功能归属重新归集 · 2 个直达页 + {len(mains)} 组一级菜单 · 共 {n_pages} 个页面</text>')
    y += 22
    out.append(f'<rect x="{PAD}" y="{y}" width="{inner}" height="2" fill="url(#rule)"/>')

    # ---------- 直达页 ----------
    y += 26
    dw = (inner - 28 * (len(direct) - 1)) / max(1, len(direct))
    for k, g in enumerate(direct):
        x = PAD + k * (dw + 28)
        out.append(f'<rect x="{x:.0f}" y="{y}" width="{dw:.0f}" height="{DIRECT_H - 20}" rx="16" fill="{RED_SOFT}" stroke="{RED_LINE}"/>')
        out.append(f'<rect x="{x + 20:.0f}" y="{y + 22}" width="44" height="44" rx="12" fill="{RED}"/>')
        out.append(f'<text x="{x + 42:.0f}" y="{y + 51}" font-family="{FONT}" font-size="22" font-weight="700" fill="#fff" text-anchor="middle">直</text>')
        out.append(f'<text x="{x + 80:.0f}" y="{y + 42}" font-family="{FONT}" font-size="27" font-weight="700" fill="{TXT}">{esc(g["label"])}</text>')
        out.append(f'<text x="{x + 80:.0f}" y="{y + 68}" font-family="{FONT}" font-size="19" fill="{TXT2}">直达页 · 无二级菜单 · 常驻侧栏顶部</text>')
    y += DIRECT_H - 20 + GAPY

    # ---------- 一级菜单分组卡片（单列通栏） ----------
    for gi, g in enumerate(mains):
        h = heights[gi]
        x = PAD
        out.append(f'<rect x="{x}" y="{y}" width="{inner}" height="{h:.0f}" rx="18" fill="{PANEL}" stroke="{LINE}"/>')
        # 序号块
        out.append(f'<rect x="{x + 22}" y="{y + 22}" width="44" height="44" rx="13" fill="{PANEL2}" stroke="{RED_LINE}"/>')
        out.append(f'<text x="{x + 44}" y="{y + 51}" font-family="{FONT}" font-size="22" font-weight="700" fill="{RED_HI}" text-anchor="middle">{gi + 1}</text>')
        out.append(f'<text x="{x + 80}" y="{y + 43}" font-family="{FONT}" font-size="28" font-weight="700" fill="{TXT}">{esc(g["label"])}</text>')
        out.append(f'<text x="{x + 80}" y="{y + 68}" font-family="{FONT}" font-size="18" fill="{TXT2}">{esc(g["desc"])}</text>')
        # 计数徽标
        out.append(f'<rect x="{x + inner - 92}" y="{y + 28}" width="70" height="32" rx="16" fill="{PANEL2}" stroke="{LINE}"/>')
        out.append(f'<text x="{x + inner - 57}" y="{y + 50}" font-family="{FONT}" font-size="17" fill="{TXT2}" text-anchor="middle">{len(g["pages"])} 项</text>')
        # 二级条目
        iy = y + 22 + CH_HDR + (CH_DESC if g['desc'] else 0) + 12
        for k, (pid, plabel) in enumerate(g['pages']):
            col, row = k % NCOL, k // NCOL
            cx = x + 22 + col * (SUBW + 16)
            cy = iy + row * (ROWH + RGAP)
            new = pid in NEW_PAGES
            out.append(f'<rect x="{cx:.0f}" y="{cy:.0f}" width="{SUBW:.0f}" height="{ROWH}" rx="11" '
                       f'fill="{PANEL2}" stroke="{RED_LINE if new else LINE}"/>')
            if new:
                out.append(f'<rect x="{cx:.0f}" y="{cy:.0f}" width="4" height="{ROWH}" rx="2" fill="{RED}"/>')
                out.append(f'<circle cx="{cx + SUBW - 16:.0f}" cy="{cy + ROWH / 2:.0f}" r="4" fill="{RED}"/>')
            out.append(f'<text x="{cx + 18:.0f}" y="{cy + 28:.0f}" font-family="{FONT}" font-size="20" fill="{TXT}">{esc(plabel)}</text>')
        y += h + GAPY

    # ---------- 脚注 ----------
    y += 4
    out.append(f'<rect x="{PAD}" y="{y}" width="{inner}" height="76" rx="14" fill="{PANEL}" stroke="{LINE}"/>')
    out.append(f'<circle cx="{PAD + 26}" cy="{y + 26}" r="5" fill="{RED}"/>')
    out.append(f'<text x="{PAD + 44}" y="{y + 32}" font-family="{FONT}" font-size="19" fill="{TXT2}">'
               f'红点 = 本轮新增页（物料卡 / 物料标签 / 货位标签 / 输出设置，归入「标签与打印」组）</text>')
    out.append(f'<text x="{PAD + 44}" y="{y + 58}" font-family="{FONT}" font-size="19" fill="{TXT2}">'
               f'归集要点：货位管理 / 机型适配 → 采购与库存　·　在线收款 → 销售与服务　·　数据导出 → 经营分析</text>')
    out.append('</svg>')
    return '\n'.join(out)


def main():
    src = io.open(HTML, encoding='utf-8').read()
    groups = parse_nav(src)
    print('解析到分组：', [(g['id'], g['label'], 'top' if g['top'] else 'main', len(g['pages'])) for g in groups])
    assert len(groups) == 8, '预期 8 组，实际 %d' % len(groups)
    svg = build_svg(groups)
    svgp = os.path.join(OUTDIR, 'NAV-菜单结构图.svg')
    io.open(svgp, 'w', encoding='utf-8').write(svg)
    pngp = os.path.join(OUTDIR, 'NAV-菜单结构图.png')
    subprocess.run(['rsvg-convert', '-z', '1.6', svgp, '-o', pngp], check=True)
    print('OK ->', pngp)
    subprocess.run(['magick', 'identify', pngp])


if __name__ == '__main__':
    main()
