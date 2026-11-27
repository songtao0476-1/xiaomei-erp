#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""按设计卡 §01 的 mbbmMark 统一生成三端 logo 资产。

真相源不是本脚本，而是桌面设计卡里那枚 120×120 的 `<symbol id="mbbmMark">`；
工作区内同几何同配色的可版本化副本是 `MBBM-OS/ui/logo.svg`（深空蓝渐变 +
品牌红内嵌环 + 白色几何 M + 中心红点）。本脚本只负责把它确定性切图到：

  * Web  : public/logo.svg、icon-192.png、icon-512.png、apple-touch-icon.png
  * Android: mipmap-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/ic_launcher*.png

用法：
  python3 tools/gen_brand_logo.py            # 生成并覆盖
  python3 tools/gen_brand_logo.py --check    # 只校验，不一致退出码 1

生成物不手写；任一端改 logo 都必须先改真相源再重跑本脚本。
"""
from __future__ import annotations

import argparse
import hashlib
import io
import pathlib
import shutil
import subprocess
import sys

from PIL import Image

HERE = pathlib.Path(__file__).resolve().parent
WORKSPACE = HERE.parents[1]          # .../MBBM
SRC = WORKSPACE / "MBBM-OS" / "ui" / "logo.svg"
WEB = WORKSPACE / "MBBM-P2P3" / "Chat-CF" / "MBBM-Chat-CF" / "public"
AND = HERE.parent / "app" / "src" / "main" / "res"

BG = (0x07, 0x08, 0x0A, 255)
DENSITIES = (("mdpi", 48), ("hdpi", 72), ("xhdpi", 96),
             ("xxhdpi", 144), ("xxxhdpi", 192))


def die(msg: str) -> None:
    print("FAIL " + msg, file=sys.stderr)
    sys.exit(1)


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def rsvg() -> str:
    p = shutil.which("rsvg-convert")
    if not p:
        die("缺少 rsvg-convert，无法从真相源切图")
    return p


def render_svg(size: int) -> bytes:
    out = subprocess.run(
        [rsvg(), "-w", str(size), "-h", str(size), str(SRC)],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True,
    ).stdout
    logo = Image.open(io.BytesIO(out)).convert("RGBA")
    if logo.size != (size, size):
        die("rsvg-convert 输出尺寸异常 %r" % (logo.size,))
    # PWA / legacy launcher 图标不能有透明角，统一压到设计卡底色上。
    flat = Image.new("RGBA", (size, size), BG)
    flat.alpha_composite(logo)
    buf = io.BytesIO()
    flat.convert("RGB").save(buf, format="PNG", optimize=False)
    return buf.getvalue()


def outputs() -> dict[pathlib.Path, bytes]:
    if not SRC.is_file():
        die("真相源不存在: %s" % SRC)
    res: dict[pathlib.Path, bytes] = {}
    res[WEB / "logo.svg"] = SRC.read_bytes()
    # icon.svg 历史遗留但仍在 R2 里；同步成新标，避免「未引用却仍是旧气泡」的暗桩。
    res[WEB / "icon.svg"] = SRC.read_bytes()
    for name, size in (("icon-192.png", 192), ("icon-512.png", 512),
                       ("apple-touch-icon.png", 180)):
        res[WEB / name] = render_svg(size)
    for folder, size in DENSITIES:
        png = render_svg(size)
        res[AND / ("mipmap-" + folder) / "ic_launcher.png"] = png
        res[AND / ("mipmap-" + folder) / "ic_launcher_round.png"] = png
    return res


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--check", action="store_true", help="只校验，不覆盖")
    args = ap.parse_args()
    files = outputs()
    bad = 0
    for path, data in sorted(files.items()):
        digest = sha(data)[:16]
        if args.check:
            ok = path.is_file() and path.read_bytes() == data
            print(("OK   " if ok else "FAIL ") + "%-72s %s %d B"
                  % (str(path.relative_to(WORKSPACE)), digest, len(data)))
            if not ok:
                bad += 1
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
            print("WROTE %-72s %s %d B"
                  % (str(path.relative_to(WORKSPACE)), digest, len(data)))
    if bad:
        die("%d 个资产与设计卡真相源不一致" % bad)
    print("PASS %d 个资产%s" % (len(files), "一致" if args.check else "已生成"))


if __name__ == "__main__":
    main()
