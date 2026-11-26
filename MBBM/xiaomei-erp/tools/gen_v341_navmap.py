#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""v3.41 一二级菜单结构图生成器（固定 5 个一级菜单 + 自动归集 + 置顶快速开单）。

与 v3.38 的差别：
  1) 一级菜单改由「功能域注册表 DOMAINS」定义、由 DOMAINS.order 自动排序；
     页面归集字段由 group 改名为 domain，并新增四层自动兜底（domain → feature → mod → misc）。
     故本脚本解析 DOMAINS + PAGES，图永远跟随唯一真相源。
  2) 顶部数据流带改为展示「四层自动归集规则」。
  3) 顶部明确标注：层级只在侧栏一二级菜单表达，顶部横向二级标签条已下线。

用法：python3 tools/gen_v340_navmap.py
"""
import io, os, re, subprocess

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HTML = os.path.join(ROOT, 'web', 'index.html')
OUTDIR = os.path.join(ROOT, 'store-shots', 'v341')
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
BLUE    = '#5B7CFA'
MONO = 'SF Mono, Menlo, monospace'
FONT = 'PingFang SC'


def parse_registry(src):
    """从 web/index.html 解析 DOMAINS（一级）与 PAGES（二级）两张注册表。"""
    di = src.find('const DOMAINS={')
    dj = src.find('const PAGES={', di)
    dblk = src[di:dj]
    pi = dj
    pj = src.find('};', pi)
    pblk = src[pi:pj]

    domains, order = {}, []
    for m in re.finditer(r"^\s*([a-z_]+):\s*\{([^}]*)\},?\s*$", dblk, re.M):
        gid, body = m.group(1), m.group(2)
        lab = re.search(r"label:'([^']*)'", body)
        desc = re.search(r"desc:'([^']*)'", body)
        o = re.search(r"order:(\d+)", body)
        domains[gid] = {
            'id': gid,
            'label': lab.group(1) if lab else gid,
            'desc': desc.group(1) if desc else '',
            'order': int(o.group(1)) if o else 99,
            'top': 'top:true' in body,
            'pages': [],
        }
        order.append(gid)

    pages = {}
    for m in re.finditer(r"^\s*([a-z_]+):\s*\{([^}]*)\},?\s*$", pblk, re.M):
        pid, body = m.group(1), m.group(2)
        g = re.search(r"domain:'([a-z_]+)'", body)
        t = re.search(r"title:'([^']*)'", body)
        o = re.search(r"order:(\d+)", body)
        f = re.search(r"feature:'([^']*)'", body)
        mm = re.search(r"mod:'([^']*)'", body)
        pages[pid] = {
            'id': pid,
            'domain': g.group(1) if g else '',
            'title': t.group(1) if t else pid,
            'order': int(o.group(1)) if o else 99,
            'feature': f.group(1) if f else '',
            'mod': mm.group(1) if mm else '',
            'top': 'top:true' in body,
            'pin': (re.search(r"pin:'([^']*)'", body).group(1) if re.search(r"pin:'([^']*)'", body) else ''),
        }

    for pid, p in pages.items():
        if p['domain'] in domains:
            domains[p['domain']]['pages'].append((pid, p['title'], p['order'], p['feature']))
    out = []
    for gid in sorted(order, key=lambda x: domains[x]['order']):
        g = domains[gid]
        g['pages'].sort(key=lambda x: x[2])
        if not g['pages']:
            continue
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


def build_svg(groups, npages, pins):
    PAD = 60
    W = 1760
    inner = W - PAD * 2
    GAPY = 22

    direct = [g for g in groups if g['top']]
    mains = [g for g in groups if not g['top']]
    n_pages = sum(len(g['pages']) for g in groups)
    n_sub = n_pages - len(direct)          # 二级项（不含直达页）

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
    SRC_H = 196
    DIRECT_H = 108
    PIN_H = 96 if pins else 0
    NOTE_H = 168
    H = int(PAD + HEADER_H + SRC_H + PIN_H + DIRECT_H + GAPY + sum(heights) + GAPY * len(heights) + NOTE_H + PAD)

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
    out.append(f'<text x="{PAD}" y="{y}" font-family="{FONT}" font-size="46" font-weight="700" fill="{TXT}">小莓ERP · 一二级菜单结构（固定 5 个一级菜单 + 自动归集）</text>')
    y += 40
    out.append(f'<text x="{PAD}" y="{y}" font-family="{FONT}" font-size="23" fill="{TXT2}">'
               f'v3.41 一级菜单固定为 5 个 · 层级只在侧栏表达 · 顶部横向标签条已下线 · {npages} 页按功能域自动归集成 {len(mains)} 个一级菜单 / {n_sub} 个二级项 + {len(direct)} 个直达页</text>')
    y += 22
    out.append(f'<rect x="{PAD}" y="{y}" width="{inner}" height="2" fill="url(#rule)"/>')

    # ---------- 功能域自动归集（四层兜底） ----------
    y += 24
    LW = 470
    AW = 190
    RX = PAD + LW + AW
    RW = inner - LW - AW
    sy = y
    out.append(f'<rect x="{PAD}" y="{sy}" width="{LW}" height="{SRC_H - 24}" rx="16" fill="{PANEL2}" stroke="{RED_LINE}"/>')
    out.append(f'<rect x="{PAD}" y="{sy}" width="5" height="{SRC_H - 24}" rx="2.5" fill="{RED}"/>')
    out.append(f'<text x="{PAD + 28}" y="{sy + 44}" font-family="{FONT}" font-size="26" font-weight="700" fill="{TXT}">一级菜单 = 功能域 DOMAINS</text>')
    out.append(f'<text x="{PAD + 28}" y="{sy + 74}" font-family="{FONT}" font-size="18" fill="{RED_HI}">二级菜单 = 域内页面 PAGES</text>')
    steps = ['① PAGES[id].domain 显式声明', '② 否则按功能模块 feature 自动映射',
             '③ 再否则按 RBAC 模块 mod 映射', '④ 仍未命中 → 标题关键词 → 系统管理兜底']
    for i, s in enumerate(steps):
        out.append(f'<text x="{PAD + 28}" y="{sy + 104 + i * 25}" font-family="{FONT}" font-size="16" fill="{TXT2 if i < 3 else TXT3}">{esc(s)}</text>')

    # 箭头 + 派生函数名
    ax0, ax1 = PAD + LW + 22, RX - 22
    aym = sy + (SRC_H - 24) / 2
    out.append(f'<line x1="{ax0}" y1="{aym}" x2="{ax1}" y2="{aym}" stroke="{RED_HI}" stroke-width="2.5" marker-end="url(#arw)"/>')
    out.append(f'<text x="{(ax0 + ax1) / 2}" y="{aym - 16}" font-family="{MONO}" font-size="17" fill="{RED_HI}" text-anchor="middle">syncDerived()</text>')
    out.append(f'<text x="{(ax0 + ax1) / 2}" y="{aym + 30}" font-family="{FONT}" font-size="15" fill="{TXT3}" text-anchor="middle">自动聚合 · 可重跑</text>')

    chips = [
        ('DOMAINS', f'{len(mains) + len(direct)} 个域 · 按 order 自动排序', '一级菜单顺序'),
        ('NAV_GROUPS', f'{len(mains)} 域 · {n_sub} 二级项 + {len(direct)} 直达', '侧栏一二级树'),
        ('PAGE_META', f'{npages} 页 × [标题, 副标题]', '页头标题栏'),
        ('RENDER_MAP', f'{npages} 页 → 渲染函数名', '视图分发'),
        ('PAGE_MOD', f'{npages} 页 → RBAC 模块 key', '菜单权限过滤'),
        ('PAGE_DOMAIN', f'{npages} 页 → 归集域（自动算出）', '菜单归集依据'),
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

    # ---------- 置顶快捷入口（PAGES 中声明 pin 的页，恒在侧栏最顶部） ----------
    if pins:
        out.append(f'<rect x="{PAD}" y="{y}" width="{inner}" height="{PIN_H - 20}" rx="16" fill="{PANEL}" stroke="{RED_LINE}"/>')
        out.append(f'<rect x="{PAD}" y="{y}" width="5" height="{PIN_H - 20}" rx="2.5" fill="{RED_HI}"/>')
        out.append(f'<text x="{PAD + 26}" y="{y + 34}" font-family="{FONT}" font-size="18" fill="{RED_HI}">置顶快捷入口 · PAGES 中声明 pin 的页面（恒在侧栏最顶部，受模块开关约束）</text>')
        pw = (inner - 44 - 24 * (len(pins) - 1)) / max(1, len(pins))
        for k, (pid, pg) in enumerate(pins):
            px = PAD + 22 + k * (pw + 24)
            out.append(f'<rect x="{px:.0f}" y="{y + 46}" width="{pw:.0f}" height="44" rx="11" fill="{RED_SOFT}" stroke="{RED_LINE}"/>')
            out.append(f'<text x="{px + 18:.0f}" y="{y + 74}" font-family="{FONT}" font-size="21" font-weight="700" fill="{TXT}">⚡ {esc(pg["pin"])}</text>')
            out.append(f'<text x="{px + pw - 16:.0f}" y="{y + 74}" font-family="{MONO}" font-size="14" fill="{TXT3}" text-anchor="end">{esc(pid)} · {esc(pg["title"])}</text>')
        y += PIN_H - 20 + GAPY

    # ---------- 直达页 ----------
    dw = (inner - 28 * (len(direct) - 1)) / max(1, len(direct))
    for k, g in enumerate(direct):
        x = PAD + k * (dw + 28)
        out.append(f'<rect x="{x:.0f}" y="{y}" width="{dw:.0f}" height="{DIRECT_H - 20}" rx="16" fill="{RED_SOFT}" stroke="{RED_LINE}"/>')
        out.append(f'<rect x="{x + 20:.0f}" y="{y + 22}" width="44" height="44" rx="12" fill="{RED}"/>')
        out.append(f'<text x="{x + 42:.0f}" y="{y + 51}" font-family="{FONT}" font-size="22" font-weight="700" fill="#fff" text-anchor="middle">直</text>')
        out.append(f'<text x="{x + 80:.0f}" y="{y + 42}" font-family="{FONT}" font-size="27" font-weight="700" fill="{TXT}">{esc(g["label"])}</text>')
        out.append(f'<text x="{x + 80:.0f}" y="{y + 68}" font-family="{FONT}" font-size="19" fill="{TXT2}">直达页 · 无二级 · 常驻侧栏顶部（域 order={g["order"]}）</text>')
    y += DIRECT_H - 20 + GAPY

    # ---------- 一级域卡片（单列通栏） ----------
    for gi, g in enumerate(mains):
        h = heights[gi]
        x = PAD
        out.append(f'<rect x="{x}" y="{y}" width="{inner}" height="{h:.0f}" rx="18" fill="{PANEL}" stroke="{LINE}"/>')
        out.append(f'<rect x="{x + 22}" y="{y + 22}" width="44" height="44" rx="13" fill="{PANEL2}" stroke="{RED_LINE}"/>')
        out.append(f'<text x="{x + 44}" y="{y + 51}" font-family="{FONT}" font-size="22" font-weight="700" fill="{RED_HI}" text-anchor="middle">{g["order"]}</text>')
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
    out.append(f'<rect x="{PAD}" y="{y}" width="{inner}" height="{NOTE_H - 48}" rx="14" fill="{PANEL}" stroke="{LINE}"/>')
    out.append(f'<circle cx="{PAD + 26}" cy="{y + 26}" r="5" fill="{RED}"/>')
    out.append(f'<text x="{PAD + 44}" y="{y + 32}" font-family="{FONT}" font-size="19" fill="{TXT2}">'
               f'每条二级项右侧灰字 = 该页的模块开关 id（feature），与后端模块目录同名；空则不受模块开关限制（—）</text>')
    out.append(f'<text x="{PAD + 44}" y="{y + 60}" font-family="{FONT}" font-size="19" fill="{TXT2}">'
               f'v3.41：一级菜单固定 5 个（进销存/财务/人员/报表/系统），一级/二级菜单只在侧栏呈现（二级项带左侧导轨与缩进）；顶部横向二级标签条 #moduleSubNav 已删除，源码中无 .modsub 样式与 drawModuleNav() 调用</text>')
    out.append(f'<text x="{PAD + 44}" y="{y + 88}" font-family="{FONT}" font-size="19" fill="{TXT2}">'
               f'归集字段由 group 统一改名为 domain；一级菜单顺序由 DOMAINS.order 自动决定，域内二级按页面 order 自动排序，空域自动隐藏</text>')
    out.append(f'<text x="{PAD + 44}" y="{y + 116}" font-family="{FONT}" font-size="19" fill="{TXT3}">'
               f'验收：tools/v341_menu_five_domains.mjs（73 项：固定 5 域 / 四层自动归集 / 置顶快速开单 / 无横向标签 / 前后端白名单交叉 实证）</text>')
    out.append('</svg>')
    return '\n'.join(out)


def main():
    src = io.open(HTML, encoding='utf-8').read()
    groups, pages = parse_registry(src)
    print('解析到功能域：', [(g['id'], g['label'], g['order'], 'top' if g['top'] else 'main', len(g['pages'])) for g in groups])
    print('解析到页面：', len(pages))
    assert len(pages) == 36, '预期 36 页，实际 %d' % len(pages)
    pins = [(pid, p) for pid, p in pages.items() if p.get('pin')]
    print('解析到置顶项：', [(pid, p['pin']) for pid, p in pins])
    svg = build_svg(groups, len(pages), pins)
    svgp = os.path.join(OUTDIR, 'NAV-菜单结构图.svg')
    io.open(svgp, 'w', encoding='utf-8').write(svg)
    pngp = os.path.join(OUTDIR, 'NAV-菜单结构图.png')
    subprocess.run(['rsvg-convert', '-z', '1.6', svgp, '-o', pngp], check=True)
    print('OK ->', pngp)
    subprocess.run(['magick', 'identify', pngp])


if __name__ == '__main__':
    main()
