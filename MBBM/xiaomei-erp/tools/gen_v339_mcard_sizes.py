#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
v3.39 物料卡尺寸体系 —— 版式对比图（离线矢量通道，无需 Chrome）
数据源：web/index.html 的 MCARD_SIZES 注册表（单一数据源），档位/缩放口径与前端 mcardPlan() 同参。
产物：store-shots/v339/MCARD-尺寸体系对比图.svg / .png
结构：A 段「同比例缩略」——9 档按同一比例并排，真实比例关系一眼可见
      B 段「档位与区块对照表」——每档的版式取舍（图/码/列数/区块/分栏）逐项对齐
说明：本图是**版式示意图**（区块取舍 + 比例 + 字号口径），非浏览器像素截图；
     像素级真图请开 store-shots/v339/card-*.html（同一份打印文档）。
"""
import re, os, subprocess, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HTML = os.path.join(ROOT, 'web', 'index.html')
OUT = os.path.join(ROOT, 'store-shots', 'v339')

TIER_COLOR = {'wide': '#1D4ED8', 'mid': '#0F766E', 'narrow': '#C2410C'}
TIER_BG = {'wide': '#EFF6FF', 'mid': '#ECFDF5', 'narrow': '#FFF7ED'}
ESC = lambda t: str(t).replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')


def parse_sizes(src):
    i = src.index('const MCARD_SIZES=[')
    j = src.index('];', i)
    blk = src[i:j]
    pat = (r"\{id:'([^']+)',\s*page:'([^']*)',\s*w:(\d+),\s*h:(\d+),\s*pd:(\d+),\s*grp:'([^']+)',"
           r"\s*name:'([^']+)',\s*use:'([^']*)'")
    rows = []
    for m in re.finditer(pat, blk):
        rows.append(dict(id=m.group(1), page=m.group(2), w=int(m.group(3)), h=int(m.group(4)),
                         pd=int(m.group(5)), grp=m.group(6), name=m.group(7), use=m.group(8)))
    return rows


def plan(s):
    """与前端 mcardPlan() 同口径"""
    pd = s['pd']
    cw, ch = max(40, s['w'] - pd * 2), max(30, s['h'] - pd * 2)
    tier = 'wide' if cw >= 170 else ('mid' if cw >= 112 else 'narrow')
    split = (s['w'] > s['h']) and cw >= 170
    dense = ch < 150
    u = max(0.60, min(1.06, (cw / 186) * (0.94 if (dense or split) else 1)))
    return dict(tier=tier, cw=cw, ch=ch, pd=pd, split=split, u=u,
                tname={'wide': '完整版', 'mid': '紧凑版', 'narrow': '精简版'}[tier],
                base=round(13 * u, 2),
                img={'wide': 88, 'mid': 60, 'narrow': 0}[tier],
                qr={'wide': 62, 'mid': 46, 'narrow': 0}[tier],
                statCols={'wide': 5, 'mid': 3, 'narrow': 2}[tier],
                kvCols={'wide': 2, 'mid': 2, 'narrow': 1}[tier],
                kvFields=7 if tier == 'narrow' else 12,
                wh='chips' if tier == 'narrow' else ('mid' if tier == 'mid' else 'full'),
                alts=(tier == 'wide' or (tier == 'mid' and ch >= 168)))


def txt(x, y, s, size=13, fill='#334155', weight=400, anchor='start', ff='PingFang SC'):
    return ('<text x="%.1f" y="%.1f" font-family="%s" font-size="%.1f" font-weight="%d" fill="%s" '
            'text-anchor="%s">%s</text>' % (x, y, ff, size, weight, fill, anchor, ESC(s)))


def build(sizes):
    PAD = 40
    # —— A 段几何 ——
    GAP = 15
    avail = 1240 - GAP * (len(sizes) - 1)
    mm_sum = sum(s['w'] for s in sizes)
    sc = min(0.80, avail / mm_sum)               # px/mm，同一比例
    a_top = 152
    a_h = max(s['h'] for s in sizes) * sc + 46
    # —— B 段表 ——
    COLS = [('尺寸', 150), ('档位', 92), ('内容区 mm', 116), ('字号', 66), ('商品图', 66), ('二维码', 66),
            ('统计条', 88), ('基本字段', 96), ('库存分布', 104), ('互换件', 66), ('签字栏', 76), ('分栏', 56)]
    TB_W = sum(w for _, w in COLS)
    b_top = a_top + a_h + 52
    ROW = 33
    H = int(b_top + 30 + ROW * (len(sizes) + 1) + 132)
    W = int(PAD * 2 + max(TB_W, 1240))

    o = ['<svg xmlns="http://www.w3.org/2000/svg" width="%d" height="%d" viewBox="0 0 %d %d">' % (W, H, W, H),
         '<rect width="%d" height="%d" fill="#FFFFFF"/>' % (W, H)]
    o.append(txt(PAD, 56, '物料卡尺寸体系 · v3.39', 29, '#0F172A', 800))
    o.append(txt(PAD, 84, '9 档标准纸 + 货架卡 + 自定义 · 按纸面自动切换「完整 / 紧凑 / 精简」三档版式 · 全部尺寸随档位等比缩放', 14.5, '#475569'))
    o.append(txt(PAD, 106, '数据源：web/index.html 的 MCARD_SIZES 注册表（单一数据源，改一处全站生效）· 像素级真图见同目录 card-*.html', 13, '#64748B'))
    lx = W - PAD - 476
    for k, tid, lb in [(0, 'wide', '完整版  内容区 ≥170mm'), (1, 'mid', '紧凑版  ≥112mm'), (2, 'narrow', '精简版  <112mm')]:
        o.append('<rect x="%d" y="44" width="14" height="14" rx="3" fill="%s"/>' % (lx + k * 162, TIER_COLOR[tid]))
        o.append(txt(lx + k * 162 + 20, 56, lb, 12.5, '#475569'))

    # ================= A 段：同比例缩略 =================
    o.append('<line x1="%d" y1="126" x2="%d" y2="126" stroke="#E2E8F0"/>' % (PAD, W - PAD))
    o.append(txt(PAD, 148, 'A · 同比例缩略（同一比例 %.2f px/mm，真实大小关系）' % sc, 15, '#0F172A', 700))
    x = PAD
    for s in sizes:
        P = plan(s)
        pw, ph = s['w'] * sc, s['h'] * sc
        top = a_top + (max(z['h'] for z in sizes) * sc - ph)     # 底对齐
        # 纸面
        o.append('<rect x="%.1f" y="%.1f" width="%.1f" height="%.1f" fill="#F8FBFF" stroke="#94A3B8"/>' % (x, top, pw, ph))
        # 内容区（虚线）
        o.append('<rect x="%.1f" y="%.1f" width="%.1f" height="%.1f" fill="none" stroke="#2563EB" stroke-dasharray="3 2.5" stroke-width="0.8"/>'
                 % (x + P['pd'] * sc, top + P['pd'] * sc, P['cw'] * sc, P['ch'] * sc))
        # 档位色条 + 区块带（示意密度）
        o.append('<rect x="%.1f" y="%.1f" width="%.1f" height="3.2" fill="%s"/>' % (x, top, pw, TIER_COLOR[P['tier']]))
        bands = band_list(P, s)
        tot = sum(b[1] for b in bands)
        fit = min(1.0, P['ch'] / tot) if tot else 1
        by = top + P['pd'] * sc
        for k, (nm, hmm, fill) in enumerate(bands):
            bh = max(1.2, hmm * fit * sc)
            if by + bh > top + ph - P['pd'] * sc:
                break
            o.append('<rect x="%.1f" y="%.1f" width="%.1f" height="%.1f" fill="%s" stroke="#C7DBF7" stroke-width="0.5"/>'
                     % (x + P['pd'] * sc, by, P['cw'] * sc, bh, '#EFF6FF' if k % 2 == 0 else '#F8FBFF'))
            by += bh
        if P['split']:
            o.append('<line x1="%.1f" y1="%.1f" x2="%.1f" y2="%.1f" stroke="%s" stroke-width="0.9" stroke-dasharray="4 2"/>'
                     % (x + P['pd'] * sc + P['cw'] * sc / 2, top + P['pd'] * sc,
                        x + P['pd'] * sc + P['cw'] * sc / 2, top + ph - P['pd'] * sc, TIER_COLOR[P['tier']]))
        # 标签
        o.append(txt(x + pw / 2, a_top + max(z['h'] for z in sizes) * sc + 17, s['name'], 12.5, '#0F172A', 700, 'middle'))
        o.append(txt(x + pw / 2, a_top + max(z['h'] for z in sizes) * sc + 32, '%d×%d' % (s['w'], s['h']), 11, '#64748B', 400, 'middle'))
        x += pw + GAP

    # ================= B 段：对照表 =================
    o.append('<line x1="%d" y1="%d" x2="%d" y2="%d" stroke="#E2E8F0"/>' % (PAD, b_top - 30, W - PAD, b_top - 30))
    o.append(txt(PAD, b_top - 8, 'B · 档位与区块对照（同一份版式源，按纸面自动取舍）', 15, '#0F172A', 700))
    ty = b_top + 22
    # 表头
    o.append('<rect x="%d" y="%.1f" width="%d" height="%d" fill="#F1F5F9"/>' % (PAD, ty, TB_W, ROW))
    cx = PAD
    for nm, w in COLS:
        o.append(txt(cx + 10, ty + 21, nm, 12.5, '#334155', 700))
        cx += w
    for r, s in enumerate(sizes):
        P = plan(s)
        ry = ty + ROW * (r + 1)
        bg = '#FFFFFF' if r % 2 == 0 else '#FAFBFC'
        o.append('<rect x="%d" y="%.1f" width="%d" height="%d" fill="%s"/>' % (PAD, ry, TB_W, ROW, bg))
        o.append('<rect x="%d" y="%.1f" width="4" height="%d" fill="%s"/>' % (PAD, ry, ROW, TIER_COLOR[P['tier']]))
        cells = [
            ('%s  %d×%d' % (s['name'], s['w'], s['h']) if s['name'] != '%d×%d' % (s['w'], s['h'])
             else '货架卡 %d×%d' % (s['w'], s['h']), '#0F172A', 700),
            (P['tname'], TIER_COLOR[P['tier']], 700),
            ('%d×%d' % (P['cw'], P['ch']), '#334155', 400),
            ('%.1fpx' % P['base'], '#334155', 400),
            ('%dpx' % P['img'] if P['img'] else '不出', '#334155' if P['img'] else '#94A3B8', 400),
            ('%dpx' % P['qr'] if P['qr'] else '不出', '#334155' if P['qr'] else '#94A3B8', 400),
            ('%d 列%s' % (P['statCols'], '·含价' if P['tier'] == 'narrow' else ''), '#334155', 400),
            ('%s %d 项' % ('双列' if P['kvCols'] == 2 else '单列', P['kvFields']), '#334155', 400),
            ({'full': '4 列表', 'mid': '3 列表', 'chips': '横排 chips'}[P['wh']], '#334155', 400),
            ('有' if P['alts'] else '省', '#334155' if P['alts'] else '#94A3B8', 400),
            ('三栏' if P['tier'] != 'narrow' else '单行', '#334155', 400),
            ('分栏' if P['split'] else '单列', TIER_COLOR[P['tier']] if P['split'] else '#94A3B8', 700 if P['split'] else 400),
        ]
        cx = PAD
        for (val, col, wgt), (_, cw_) in zip(cells, COLS):
            o.append(txt(cx + 10, ry + 21, val, 12.5, col, wgt))
            cx += cw_
        o.append('<line x1="%d" y1="%.1f" x2="%d" y2="%.1f" stroke="#EEF2F6"/>' % (PAD, ry + ROW, PAD + TB_W, ry + ROW))
    fy = ty + ROW * (len(sizes) + 1) + 30
    lines = [
        '档位规则：内容区宽度 = 纸宽 − 2×页边距；≥170mm 完整版 / ≥112mm 紧凑版 / <112mm 精简版。',
        '缩放口径：所有字号与间距统一乘以 u = clamp(内容区宽 ÷ 186, 0.60~1.06)，矮纸（内容高 <150mm）再收 6% —— 小纸不溢出、大纸不空旷。',
        '横版分栏：纸宽 > 纸高 且 内容区 ≥170mm（A4 横 / A5 横 / 200×150）自动左右分栏；150×100 内容区仅 138mm 仍走单列。',
        '打印口径：@page 与 .card 版心同步（版心 = 纸宽 − 2×页边距），不会截断、不会缩放出白边；命名纸用 A4/A5/A6/B5 供打印对话框预选。',
        '预览口径：弹窗内预览与打印共用同一份文档（iframe 等比缩放），所见即所打；9 档真实文档见 card-*.html。',
    ]
    for k, t in enumerate(lines):
        o.append(txt(PAD, fy + 18 + k * 23, t, 13, '#475569'))
    o.append(txt(PAD, fy + 18 + len(lines) * 23 + 16, '小莓ERP · v3.39 物料卡尺寸体系 · 由 web/index.html 单一数据源生成', 12.5, '#94A3B8'))
    o.append('</svg>')
    return '\n'.join(o)


def band_list(P, s):
    """区块高度估算（mm），与前端 CSS 的 px 值 × u 折算同参"""
    u, mm = P['u'], 1 / 3.7795
    out = [('抬头', (32 * u * mm) + (6 * u * mm) + 2, '#EFF6FF')]
    out.append(('卡头', (max(P['img'], 28) * u * mm) + (21 * u * mm), '#EFF6FF'))
    st_rows = 2 if P['tier'] == 'narrow' else 1
    out.append(('统计条', st_rows * ((14 + 16) * u * mm + 4), '#F1F5F9'))
    if P['tier'] != 'narrow':
        out.append(('价格表', 2 * ((5.6 * 2 + 12.5 * 1.42) * u * mm), '#FFFFFF'))
    kv_rows = -(-P['kvFields'] // P['kvCols'])
    out.append(('基本信息', kv_rows * ((5.6 * 2 + 12.5 * 1.42) * u * mm), '#F1F5F9'))
    if P['wh'] == 'chips':
        out.append(('库存横排', 3 * (4 * 2 + 11.5 * 1.42) * u * mm + 2, '#FFFFFF'))
    else:
        out.append(('库存表', 5 * ((5.6 * 2 + 12.5 * 1.42) * u * mm), '#FFFFFF'))
    if P['alts']:
        out.append(('互换件', 3 * ((5.6 * 2 + 12.5 * 1.42) * u * mm), '#F1F5F9'))
    out.append(('签字栏', (6 + (20 * u * mm if P['tier'] != 'narrow' else 0) + 3), '#FFFFFF'))
    return out


def main():
    src = open(HTML, encoding='utf-8').read()
    sizes = parse_sizes(src)
    if len(sizes) != 9:
        print('⚠ 解析到 %d 档（期望 9）' % len(sizes))
        sys.exit(1)
    os.makedirs(OUT, exist_ok=True)
    svg = build(sizes)
    sp = os.path.join(OUT, 'MCARD-尺寸体系对比图.svg')
    open(sp, 'w', encoding='utf-8').write(svg)
    png = os.path.join(OUT, 'MCARD-尺寸体系对比图.png')
    subprocess.run(['/opt/homebrew/bin/rsvg-convert', '-z', '2', sp, '-o', png], check=True)
    print('档位解析：')
    for s in sizes:
        P = plan(s)
        print('  %-9s %3d×%-3d pd=%-2d → %-6s cw=%3d ch=%3d u=%.2f 字号=%.1fpx %s'
              % (s['id'], s['w'], s['h'], s['pd'], P['tname'], P['cw'], P['ch'], P['u'], P['base'],
                 ('分栏 ' if P['split'] else '') + ('互换件' if P['alts'] else '')))
    print('已生成：', sp)
    print('已生成：', png)


if __name__ == '__main__':
    main()
