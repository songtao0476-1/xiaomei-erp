#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""v3.38 一二级菜单结构图生成器（单一数据源版）。

与 v3.37 的差别：
  1) v3.37 从手写的 NAV_GROUPS 字面量里解析；v3.38 起菜单改由 PAGES 注册表自动聚合，
     故本脚本改为**解析 GROUPS + PAGES 注册表**——图永远与唯一真相源一致。
  2) 图顶部新增「单一数据源 → 派生表」数据流带，直观说明「菜单是生成的，不是手写的」。

用法：python3 tools/gen_v338_navmap.py
"""
import io, os, re, subprocess

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HTML = os.path.join(ROOT, 'web', 'index.html')
OUTDIR = os.path.join(ROOT, 'store-shots', 'v338')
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
MONO = 'SF Mono, Menlo, monospace'
FONT = 'PingFang SC'


def parse_registry(src):
    """从 web/index.html 解析 GROUPS 与 PAGES 两张注册表（唯一真相源）。"""
    gi = src.find('const GROUPS={')
    gj = src.find('const PAGES={', gi)
    gblk = src[gi:gj]
    pi = gj
    pj = src.find('};', pi)
    pblk = src[pi:pj]

    groups = {}
    order = []
    for m in re.finditer(r"^\s*([a-z_]+):\s*\{([^}]*)\},?\s*$", gblk, re.M):
        gid, body = m.group(1), m.group(2)
        lab = re.search(r"label:'([^']*)'", body)
        desc = re.search(r"desc:'([^']*)'", body)
        groups[gid] = {
            'id': gid,
            'label': lab.group(1) if lab else gid,
            'desc': desc.group(1) if desc else '',
            'top': 'top:true' in body,
            'pages': [],
        }
        order.append(gid)

    pages = {}
    for m in re.finditer(r"^\s*([a-z_]+):\s*\{([^}]*)\},?\s*$", pblk, re.M):
        pid, body = m.group(1), m.group(2)
        g = re.search(r"group:'([a-z_]+)'", body)
        t = re.search(r"title:'([^']*)'", body)
        o = re.search(r"order:(\d+)", body)
        f = re.search(r"feature:'([^']*)'", body)
        mm = re.search(r"mod:'([^']*)'", body)
        pages[pid] = {
            'id': pid,
            'group': g.group(1) if g else '',
            'title': t.group(1) if t else pid,
            'order': int(o.group(1)) if o else 99,
            'feature': f.group(1) if f else '',
            'mod': mm.group(1) if mm else '',
            'top': 'top:true' in body,
        }

    for pid, p in pages.items():
        if p['group'] in groups:
            groups[p['group']]['pages'].append((pid, p['title'], p['order'], p['feature']))
    out = []
    for gid in order:
        g = groups[gid]
        g['pages'].sort(key=lambda x: x[2])
        out.append(g)
    return out, pages


def esc(s):
    return (s.replace('&', '&amp;').replace('<', '&lt;')
             .replace('>', '&gt;').replace('"', '&quot;'))


def text_w(s, size):
    """粗略中英混排宽度：CJK 1.0em，拉丁 0.56em"""
    w = 0.0
    for ch in s:
        w += 1.0 if ord(ch) > 0x2E80 else 0.56
    return w * size


def build_svg(groups, npages):
    PAD = 60
    W = 1760
    inner = W - PAD * 2
    GAPY = 22

    direct = [g for g in groups if g['top']]
    mains = [g for g in groups if not g['top']]
    n_pages = sum(len(g['pages']) for g in groups)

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

    HEADER_H = 158
    SRC_H = 186
    DIRECT_H = 108
    NOTE_H = 132
    H = int(PAD + HEADER_H + SRC_H + DIRECT_H + GAPY + sum(heights) + GAPY * len(heights) + NOTE_H + PAD)

    out = []
    out.append(f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">')
    out.append(f'<rect width="{W}" height="{H}" fill="{BG}"/>')
    out.append('<defs>'
               '<radialGradient id="glow" cx="18%" cy="0%" r="70%">'
               f'<stop offset="0%" stop-color="{RED}" stop-opacity=".22"/>'
               '<stop offset="100%" stop-color="#0A0B0E" stop-opacity="0"/>'
               '</radialGradient>'
               '<linearGradient id="rule" x1="0" y1="0" x2="1" y2="0">'
               f'<stop offset="0%" stop-color="{RED}"/><stop offset="60%" stop-color="{RED_HI}" stop-opacity=".25"/>'
               '<stop offset="100%" stop-color="#0A0B0E" stop-opacity="0"/>'
               '</linearGradient>'
               '<marker id="arw" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">'
               f'<path d="M0 1 L10 5 L0 9 z" fill="{RED_HI}"/></marker>'
               '</defs>')
    out.append(f'<rect width="{W}" height="560" fill="url(#glow)"/>')

    # ---------- 标题区 ----------
    y = PAD + 46
    out.append(f'<text x="{PAD}" y="{y}" font-family="{FONT}" font-size="46" font-weight="700" fill="{TXT}">小莓ERP · 一二级菜单结构（自动生成）</text>')
    y += 40
    out.append(f'<text x="{PAD}" y="{y}" font-family="{FONT}" font-size="23" fill="{TXT2}">'
               f'v3.38 单一数据源驱动 · PAGES 注册表登记 {npages} 页 → 自动聚合出 2 个直达页 + {len(mains)} 组一级菜单 / {n_pages} 个二级项</text>')
    y += 22
    out.append(f'<rect x="{PAD}" y="{y}" width="{inner}" height="2" fill="url(#rule)"/>')

    # ---------- 单一数据源 → 派生表（数据流带） ----------
    y += 24
    LW = 560
    AW = 210
    RX = PAD + LW + AW
    RW = inner - LW - AW
    sy = y
    out.append(f'<rect x="{PAD}" y="{sy}" width="{LW}" height="{SRC_H - 24}" rx="16" fill="{PANEL2}" stroke="{RED_LINE}"/>')
    out.append(f'<rect x="{PAD}" y="{sy}" width="5" height="{SRC_H - 24}" rx="2.5" fill="{RED}"/>')
    out.append(f'<text x="{PAD + 28}" y="{sy + 46}" font-family="{FONT}" font-size="27" font-weight="700" fill="{TXT}">PAGES 注册表</text>')
    out.append(f'<text x="{PAD + 28}" y="{sy + 76}" font-family="{FONT}" font-size="18" fill="{RED_HI}">唯一真相源 · 每页只登记一次</text>')
    out.append(f'<text x="{PAD + 28}" y="{sy + 106}" font-family="{MONO}" font-size="15" fill="{TXT2}">group feature mod title sub</text>')
    out.append(f'<text x="{PAD + 28}" y="{sy + 128}" font-family="{MONO}" font-size="15" fill="{TXT2}">icon render order top inv badge</text>')
    out.append(f'<text x="{PAD + 28}" y="{sy + 154}" font-family="{FONT}" font-size="16" fill="{TXT3}">新增页面 = 加一行；registerPage() 可运行时扩页</text>')

    # 箭头 + 派生函数名
    ax0, ax1 = PAD + LW + 24, RX - 24
    aym = sy + (SRC_H - 24) / 2
    out.append(f'<line x1="{ax0}" y1="{aym}" x2="{ax1}" y2="{aym}" stroke="{RED_HI}" stroke-width="2.5" marker-end="url(#arw)"/>')
    out.append(f'<text x="{(ax0 + ax1) / 2}" y="{aym - 16}" font-family="{MONO}" font-size="17" fill="{RED_HI}" text-anchor="middle">syncDerived()</text>')
    out.append(f'<text x="{(ax0 + ax1) / 2}" y="{aym + 30}" font-family="{FONT}" font-size="15" fill="{TXT3}" text-anchor="middle">自动聚合 · 可重跑</text>')

    chips = [
        ('NAV_GROUPS', f'{len(mains)} 组 + {len(direct)} 直达 / {n_pages} 二级项', '侧栏菜单树'),
        ('PAGE_META', f'{npages} 页 × [标题, 副标题]', '页头标题栏'),
        ('RENDER_MAP', f'{npages} 页 → 渲染函数名', '视图分发'),
        ('PAGE_MOD', f'{npages} 页 → RBAC 模块 key', '菜单权限过滤'),
        ('INV_PAGE_IDS', '库存子导航 5 页（inv:true）', '二级菜单条'),
    ]
    CW = (RW - 16) / 2
    CHH = 40
    for i, (nm, mid, tail) in enumerate(chips):
        col, row = i % 2, i // 2
        cx = RX + col * (CW + 16)
        cy = sy + row * (CHH + 8)
        out.append(f'<rect x="{cx:.0f}" y="{cy:.0f}" width="{CW:.0f}" height="{CHH}" rx="10" fill="{PANEL}" stroke="{LINE}"/>')
        out.append(f'<text x="{cx + 16:.0f}" y="{cy + 25:.0f}" font-family="{MONO}" font-size="16" fill="{RED_HI}">{esc(nm)}</text>')
        out.append(f'<text x="{cx + 16 + text_w(nm, 16) + 14:.0f}" y="{cy + 25:.0f}" font-family="{FONT}" font-size="15" fill="{TXT2}">{esc(mid)}</text>')
        out.append(f'<text x="{cx + CW - 14:.0f}" y="{cy + 25:.0f}" font-family="{FONT}" font-size="14" fill="{TXT3}" text-anchor="end">{esc(tail)}</text>')
    y = sy + SRC_H - 24 + GAPY

    # ---------- 直达页 ----------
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
        out.append(f'<rect x="{x + 22}" y="{y + 22}" width="44" height="44" rx="13" fill="{PANEL2}" stroke="{RED_LINE}"/>')
        out.append(f'<text x="{x + 44}" y="{y + 51}" font-family="{FONT}" font-size="22" font-weight="700" fill="{RED_HI}" text-anchor="middle">{gi + 1}</text>')
        out.append(f'<text x="{x + 80}" y="{y + 43}" font-family="{FONT}" font-size="28" font-weight="700" fill="{TXT}">{esc(g["label"])}</text>')
        out.append(f'<text x="{x + 80}" y="{y + 68}" font-family="{FONT}" font-size="18" fill="{TXT2}">{esc(g["desc"])}</text>')
        out.append(f'<rect x="{x + inner - 92}" y="{y + 28}" width="70" height="32" rx="16" fill="{PANEL2}" stroke="{LINE}"/>')
        out.append(f'<text x="{x + inner - 57}" y="{y + 50}" font-family="{FONT}" font-size="17" fill="{TXT2}" text-anchor="middle">{len(g["pages"])} 项</text>')
        iy = y + 22 + CH_HDR + (CH_DESC if g['desc'] else 0) + 12
        for k, (pid, plabel, porder, pfeat) in enumerate(g['pages']):
            col, row = k % NCOL, k // NCOL
            cx = x + 22 + col * (SUBW + 16)
            cy = iy + row * (ROWH + RGAP)
            out.append(f'<rect x="{cx:.0f}" y="{cy:.0f}" width="{SUBW:.0f}" height="{ROWH}" rx="11" fill="{PANEL2}" stroke="{LINE}"/>')
            out.append(f'<text x="{cx + 18:.0f}" y="{cy + 28:.0f}" font-family="{FONT}" font-size="20" fill="{TXT}">{esc(plabel)}</text>')
            tag = pfeat or '—'
            out.append(f'<text x="{cx + SUBW - 16:.0f}" y="{cy + 28:.0f}" font-family="{MONO}" font-size="14" fill="{TXT3}" text-anchor="end">{esc(tag)}</text>')
        y += h + GAPY

    # ---------- 脚注 ----------
    y += 4
    out.append(f'<rect x="{PAD}" y="{y}" width="{inner}" height="{NOTE_H - 40}" rx="14" fill="{PANEL}" stroke="{LINE}"/>')
    out.append(f'<circle cx="{PAD + 26}" cy="{y + 26}" r="5" fill="{RED}"/>')
    out.append(f'<text x="{PAD + 44}" y="{y + 32}" font-family="{FONT}" font-size="19" fill="{TXT2}">'
               f'每条二级项右侧灰字 = 该页的模块开关 id（feature），与后端模块目录同名；空则不受模块开关限制（—）</text>')
    out.append(f'<text x="{PAD + 44}" y="{y + 60}" font-family="{FONT}" font-size="19" fill="{TXT2}">'
               f'v3.38 起 NAV_GROUPS / PAGE_META / RENDER_MAP / PAGE_MOD / INV_PAGE_IDS 五张表全部派生自 PAGES，源码中已无手写副本</text>')
    out.append(f'<text x="{PAD + 44}" y="{y + 88}" font-family="{FONT}" font-size="19" fill="{TXT3}">'
               f'验收：tools/v338_menu_autogen.mjs（54 项，含「注册一行 → 菜单/元信息/分发/权限/守卫自动生成」实证）</text>')
    out.append('</svg>')
    return '\n'.join(out)


def main():
    src = io.open(HTML, encoding='utf-8').read()
    groups, pages = parse_registry(src)
    print('解析到分组：', [(g['id'], g['label'], 'top' if g['top'] else 'main', len(g['pages'])) for g in groups])
    print('解析到页面：', len(pages))
    assert len(groups) == 8, '预期 8 组，实际 %d' % len(groups)
    assert len(pages) == 34, '预期 34 页，实际 %d' % len(pages)
    svg = build_svg(groups, len(pages))
    svgp = os.path.join(OUTDIR, 'NAV-菜单结构图.svg')
    io.open(svgp, 'w', encoding='utf-8').write(svg)
    pngp = os.path.join(OUTDIR, 'NAV-菜单结构图.png')
    subprocess.run(['rsvg-convert', '-z', '1.6', svgp, '-o', pngp], check=True)
    print('OK ->', pngp)
    subprocess.run(['magick', 'identify', pngp])


if __name__ == '__main__':
    main()
