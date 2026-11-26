#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""v3.37「标签与打印」效果图合版。

把 tools/gen_v337_shots.mjs 产出的 8 张真版式 PNG（rsvg-convert 栅格化）
拼成一张暗夜红黑主题的评审海报，配尺寸/用途说明。

用法：python3 tools/gen_v337_labelposter.py
"""
import base64
import io
import json
import os
import subprocess

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'store-shots', 'v337')

BG, PANEL, PANEL2, LINE = '#0A0B0E', '#171A21', '#1E222B', '#262B36'
TXT, TXT2, TXT3 = '#EDEFF4', '#A2A9B8', '#6B7280'
RED, RED_HI, RED_LINE = '#E53935', '#FF5A52', 'rgba(229,57,53,.40)'
FONT = 'PingFang SC'


def esc(s):
    return s.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;').replace('"', '&quot;')


def png_size(path):
    b = open(path, 'rb').read(24)
    return int.from_bytes(b[16:20], 'big'), int.from_bytes(b[20:24], 'big')


SECTIONS = [
    ('常用大尺寸 · 蓝牙热敏标签机主力档', '三档均为横版面单/货位牌比例，抬头舒展、主码超大、底部条码横贯', [
        ('A-大尺寸-150x100', '150 × 100 mm', '最大面单 · 海报式版式 · 远距可读'),
        ('B-大尺寸-120x80', '120 × 80 mm', '整箱外贴 · 主码 + 品名 + 价格'),
        ('C-大尺寸-90x60', '90 × 60 mm', '仓储最常用 · 性价比最高的一档'),
    ]),
    ('方版 / 中标签 / 小标签 · 版式自适应对照', '同一套版式引擎按短边自动分档：极简(<30) / 双列(<55) / 大尺寸海报(≥55)', [
        ('D-方版-100x100', '100 × 100 mm', '二维码 + 条码 + 价格全上'),
        ('E-中标签-60x40', '60 × 40 mm', '中档双列 · 抬头自动收窄'),
        ('F-小标签-40x30', '40 × 30 mm', '极简档 · 不出抬头，只保主码/品名'),
    ]),
    ('货位标签 · 仓储货位牌', '以货位码为主视觉，落库位/库存/仓库，配合扫码拣货', [
        ('G-货位标签-100x80', '100 × 80 mm', '标准货位牌 · 双库位信息'),
        ('H-货位标签-90x60', '90 × 60 mm', '紧凑货位牌 · 货架标签'),
    ]),
]

CELL_W, CELL_GAP = 600, 24
IMG_W, IMG_H = 580, 400
CAP_H = 86


def build():
    PAD = 76
    W = 2000
    inner = W - PAD * 2
    ncol = 3
    cell_w = (inner - CELL_GAP * (ncol - 1)) / ncol

    SEC_H = 58
    ROW_H = IMG_H + CAP_H
    TITLE_H = 176
    NOTE_H = 120
    H = int(PAD + TITLE_H + sum(SEC_H + ROW_H + 30 for _ in SECTIONS) + NOTE_H + PAD)

    o = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">',
         f'<rect width="{W}" height="{H}" fill="{BG}"/>',
         '<defs><radialGradient id="gl" cx="16%" cy="0%" r="64%">'
         f'<stop offset="0%" stop-color="{RED}" stop-opacity=".20"/>'
         '<stop offset="100%" stop-color="#0A0B0E" stop-opacity="0"/></radialGradient>'
         '<linearGradient id="rl" x1="0" y1="0" x2="1" y2="0">'
         f'<stop offset="0%" stop-color="{RED}"/><stop offset="55%" stop-color="{RED_HI}" stop-opacity=".22"/>'
         '<stop offset="100%" stop-color="#0A0B0E" stop-opacity="0"/></linearGradient></defs>',
         f'<rect width="{W}" height="620" fill="url(#gl)"/>']

    y = PAD + 48
    o.append(f'<text x="{PAD}" y="{y}" font-family="{FONT}" font-size="46" font-weight="700" fill="{TXT}">标签与打印 · 物料卡 / 标签 / 货位牌</text>')
    y += 42
    o.append(f'<text x="{PAD}" y="{y}" font-family="{FONT}" font-size="23" fill="{TXT2}">'
             f'v3.37 新增页 · 三条打印路径共用同一套矢量版式（屏幕预览 / 蓝牙直连 / 系统打印）</text>')
    y += 24
    o.append(f'<rect x="{PAD}" y="{y}" width="{inner}" height="2" fill="url(#rl)"/>')
    y = PAD + TITLE_H

    for title, sub, items in SECTIONS:
        o.append(f'<rect x="{PAD}" y="{y}" width="5" height="34" rx="2.5" fill="{RED}"/>')
        o.append(f'<text x="{PAD + 20}" y="{y + 26}" font-family="{FONT}" font-size="27" font-weight="700" fill="{TXT}">{esc(title)}</text>')
        tw = 20 + sum(1.0 if ord(c) > 0x2E80 else 0.56 for c in title) * 27
        o.append(f'<text x="{PAD + tw + 22:.0f}" y="{y + 26}" font-family="{FONT}" font-size="19" fill="{TXT3}">{esc(sub)}</text>')
        y += SEC_H

        for k, (tag, dims, note) in enumerate(items):
            p = os.path.join(SRC, tag + '.png')
            iw, ih = png_size(p)
            sc = min(IMG_W / iw, IMG_H / ih)
            dw, dh = iw * sc, ih * sc
            cx = PAD + k * (cell_w + CELL_GAP)
            ix = cx + (cell_w - dw) / 2
            iy = y + (IMG_H - dh) / 2
            o.append(f'<rect x="{cx:.0f}" y="{y}" width="{cell_w:.0f}" height="{ROW_H}" rx="16" fill="{PANEL}" stroke="{LINE}"/>')
            o.append(f'<rect x="{ix:.1f}" y="{iy:.1f}" width="{dw:.1f}" height="{dh:.1f}" rx="4" fill="#fff"/>')
            b64 = base64.b64encode(open(p, 'rb').read()).decode()
            o.append(f'<image x="{ix:.1f}" y="{iy:.1f}" width="{dw:.1f}" height="{dh:.1f}" href="data:image/png;base64,{b64}" preserveAspectRatio="none"/>')
            o.append(f'<rect x="{ix:.1f}" y="{iy:.1f}" width="{dw:.1f}" height="{dh:.1f}" rx="4" fill="none" stroke="{LINE}"/>')
            ty = y + IMG_H + 34
            o.append(f'<text x="{cx + 20:.0f}" y="{ty:.0f}" font-family="{FONT}" font-size="24" font-weight="700" fill="{RED_HI}">{esc(dims)}</text>')
            o.append(f'<text x="{cx + 20:.0f}" y="{ty + 28:.0f}" font-family="{FONT}" font-size="19" fill="{TXT2}">{esc(note)}</text>')
        y += ROW_H + 30

    o.append(f'<rect x="{PAD}" y="{y}" width="{inner}" height="{NOTE_H - 24}" rx="14" fill="{PANEL}" stroke="{LINE}"/>')
    o.append(f'<text x="{PAD + 24}" y="{y + 34}" font-family="{FONT}" font-size="19" fill="{TXT2}">'
             f'蓝牙直连通道：Web Bluetooth 遍历可写特征 → 光栅化 → 二值化 → <tspan fill="{TXT}">ESC/POS</tspan>（GS v 0）或 <tspan fill="{TXT}">TSPL</tspan>（BITMAP / PRINT），指令集按机型名与 Service UUID 自动识别</text>')
    o.append(f'<text x="{PAD + 24}" y="{y + 64}" font-family="{FONT}" font-size="19" fill="{TXT2}">'
             f'系统打印通道：HTML 版式与矢量版式共用同一套尺寸口径（<tspan fill="{TXT}">labelHeadMM</tspan> / <tspan fill="{TXT}">labelHeadHTML</tspan>），保证「预览好看、打出来一模一样」</text>')
    o.append('</svg>')

    svgp = os.path.join(SRC, 'LABEL-标签版式效果图.svg')
    io.open(svgp, 'w', encoding='utf-8').write('\n'.join(o))
    pngp = os.path.join(SRC, 'LABEL-标签版式效果图.png')
    subprocess.run(['rsvg-convert', svgp, '-o', pngp], check=True)
    print('OK ->', pngp)
    subprocess.run(['magick', 'identify', pngp])


if __name__ == '__main__':
    build()
