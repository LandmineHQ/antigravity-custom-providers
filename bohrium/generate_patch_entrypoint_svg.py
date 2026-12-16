#!/usr/bin/env python3
"""Generate the patch-entrypoint architecture diagram (light, minimal line style).

Usage:
    python bohrium/generate_patch_entrypoint_svg.py

Outputs (next to this script):
    patch-entrypoint.svg  — vector source for review
    patch-entrypoint.png  — 2x raster preview (cairosvg, or headless Chrome/Edge fallback)
"""
from __future__ import annotations

import shutil
import subprocess
from html import escape
from pathlib import Path

WIDTH, HEIGHT = 1200, 640
SCALE = 2  # PNG preview scale

# Palette (aligned with docs-site light hero diagram)
BG = "#f8fafc"
INK = "#0f172a"
MUTED = "#64748b"
FAINT = "#94a3b8"
LINE = "#dbe3ee"
CARD = "#ffffff"
BLUE = "#2563eb"
CYAN = "#0891b2"
VIOLET = "#6d28d9"
GREEN = "#15803d"

FONT = "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif"
MONO = "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"


def text(x, y, value, *, size=13, weight=400, fill=INK, anchor="start", mono=False):
    family = MONO if mono else FONT
    return (
        f'<text x="{x}" y="{y}" font-family="{family}" font-size="{size}" '
        f'font-weight="{weight}" fill="{fill}" text-anchor="{anchor}">{escape(value)}</text>'
    )


def card(x, y, w, h, *, radius=14, stroke=LINE):
    return (
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{radius}" fill="{CARD}" '
        f'stroke="{stroke}" stroke-width="1.2"/>'
    )


def bar(x, y, color):
    return f'<rect x="{x}" y="{y}" width="4" height="40" rx="2" fill="{color}"/>'


def arrow(x1, y1, x2, y2, color=BLUE, width=1.6):
    return (
        f'<path d="M{x1} {y1}H{x2}" fill="none" stroke="{color}" stroke-width="{width}" '
        f'stroke-linecap="round" marker-end="url(#arrow)"/>'
    )


def plain(x1, y1, x2, y2, color=FAINT, width=1.3):
    return f'<path d="M{x1} {y1}H{x2}" fill="none" stroke="{color}" stroke-width="{width}" stroke-linecap="round"/>'


def tag(x, y, w, label, *, color=BLUE, bg="#eff6ff"):
    return (
        f'<rect x="{x}" y="{y}" width="{w}" height="22" rx="11" fill="{bg}" stroke="{color}" stroke-opacity="0.45"/>'
        + text(x + w / 2, y + 15, label, size=10, weight=700, fill=color, anchor="middle", mono=True)
    )


def build_svg() -> str:
    parts: list[str] = []
    add = parts.append

    add(f'<rect width="{WIDTH}" height="{HEIGHT}" rx="16" fill="{BG}"/>')

    # Header
    add(text(40, 48, "Patch Entrypoint", size=24, weight=800))
    add(text(40, 74, "Three AST-verified hooks attach the addon to an unmodified vendor desktop runtime", size=13, fill=MUTED))
    add(tag(1004, 28, 156, "AST + vm.Script", color=BLUE))

    # Column captions
    add(text(40, 110, "VENDOR DESKTOP RUNTIME", size=10.5, weight=700, fill=MUTED, mono=True))
    add(text(436, 110, "THREE VERIFIED EXTENSION POINTS", size=10.5, weight=700, fill=MUTED, mono=True))
    add(text(904, 110, "ADDON & UPSTREAM", size=10.5, weight=700, fill=MUTED, mono=True))

    # Subtle group frame around vendor runtime files
    add(f'<rect x="26" y="116" width="330" height="334" rx="18" fill="none" stroke="{LINE}" stroke-dasharray="4 5"/>')

    # Left: vendor runtime files
    add(card(40, 128, 302, 76))
    add(bar(40, 146, BLUE))
    add(text(60, 156, "dist/main.js", size=15, weight=700, mono=True))
    add(text(60, 178, "Electron main process · app startup", size=11.5, fill=MUTED))

    add(card(40, 224, 302, 76))
    add(bar(40, 242, CYAN))
    add(text(60, 252, "dist/languageServer.js", size=15, weight=700, mono=True))
    add(text(60, 274, "Cloud Code endpoint & LS launch args", size=11.5, fill=MUTED))

    add(card(40, 320, 302, 76))
    add(bar(40, 338, VIOLET))
    add(text(60, 348, "dist/preload.js", size=15, weight=700, mono=True))
    add(text(60, 370, "Renderer bridge & native settings UI", size=11.5, fill=MUTED))

    add(text(40, 424, "resources/app.asar · verified original backup", size=10.5, fill=FAINT, mono=True))

    # Center: three hooks
    add(card(436, 128, 328, 76, stroke=BLUE))
    add(bar(436, 146, BLUE))
    add(text(456, 154, "01 · app.whenReady()", size=14.5, weight=700, fill=BLUE, mono=True))
    add(tag(668, 140, 82, "ENTRYPOINT", color=BLUE))
    add(text(456, 178, "require('./modelPatch/desktop').install()", size=10.5, fill=INK, mono=True))

    add(card(436, 224, 328, 76, stroke=CYAN))
    add(bar(436, 242, CYAN))
    add(text(456, 250, "02 · startLanguageServer", size=14.5, weight=700, fill=CYAN, mono=True))
    add(text(456, 274, "baseLsArgs → loopback Cloud Code URL", size=11, fill=INK, mono=True))

    add(card(436, 320, 328, 76, stroke=VIOLET))
    add(bar(436, 338, VIOLET))
    add(text(456, 346, "03 · preload.js", size=14.5, weight=700, fill=VIOLET, mono=True))
    add(text(456, 370, "contextBridge → Custom Models IPC", size=11, fill=INK, mono=True))

    # Vendor file → hook connectors (left x=342 to center x=436)
    for cy in (166, 262, 358):
        add(plain(342, cy, 436, cy))

    # Right: addon services
    add(card(904, 128, 256, 76, stroke=BLUE))
    add(bar(904, 146, BLUE))
    add(text(924, 154, "modelPatch/desktop", size=13.5, weight=700, fill=BLUE, mono=True))
    add(text(924, 178, "startProxy() + ProviderService", size=11, fill=INK, mono=True))

    add(card(904, 224, 256, 76, stroke=CYAN))
    add(bar(904, 242, CYAN))
    add(text(924, 250, "127.0.0.1 loopback proxy", size=13.5, weight=700, fill=CYAN, mono=True))
    add(text(924, 274, "4 protocols · full history", size=11, fill=INK, mono=True))

    add(card(904, 320, 256, 76, stroke=VIOLET))
    add(bar(904, 338, VIOLET))
    add(text(924, 346, "providers.yaml · credentials", size=13, weight=700, fill=VIOLET, mono=True))
    add(text(924, 370, "UUID identities · host-only keys", size=11, fill=INK, mono=True))

    # Hook → addon connectors (center x=764 to right x=904)
    add(arrow(764, 166, 904, 166, BLUE))
    add(arrow(764, 262, 904, 262, CYAN))
    add(arrow(764, 358, 904, 358, VIOLET))

    # Safety strip
    add(card(436, 424, 724, 60, stroke=GREEN))
    add(bar(436, 434, GREEN))
    add(text(456, 446, "Zero frontend bundle patching · rejects unknown layouts & symlinks", size=12.5, weight=700, fill=GREEN))
    add(text(456, 468, "TypeScript AST + vm.Script inspection (never evaluates vendor code) · transactional backup & restore", size=11, fill=MUTED))

    # Bottom notes
    add(text(40, 552, "app.whenReady() is the addon entrypoint: it attaches ProviderService and the loopback proxy", size=12, fill=MUTED))
    add(text(40, 578, "before any model request; Antigravity owns compaction, upstream owns real context limits.", size=12, fill=MUTED))

    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{WIDTH}" height="{HEIGHT}" '
        f'viewBox="0 0 {WIDTH} {HEIGHT}" role="img" aria-labelledby="t d">\n'
        '  <title id="t">Antigravity Custom Providers — Patch entrypoint architecture</title>\n'
        '  <desc id="d">Three AST-verified hooks (app.whenReady, startLanguageServer, preload.js) connect the vendor desktop runtime to the local addon proxy and provider configuration.</desc>\n'
        '  <defs>\n'
        '    <marker id="arrow" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto-start-reverse">\n'
        f'      <path d="M1.6 1.6L8.4 5l-6.8 3.4" fill="none" stroke="{BLUE}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>\n'
        '    </marker>\n'
        '  </defs>\n  '
        + "\n  ".join(parts)
        + "\n</svg>\n"
    )


def render_png(svg_path: Path, png_path: Path) -> bool:
    svg = svg_path.read_text(encoding="utf-8")
    try:
        import cairosvg  # type: ignore

        cairosvg.svg2png(bytestring=svg.encode("utf-8"), write_to=str(png_path), scale=SCALE)
        print(f"PNG written via cairosvg: {png_path} ({png_path.stat().st_size} bytes)")
        return True
    except ImportError:
        pass

    for browser in (
        shutil.which("chrome"),
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    ):
        if not browser or not Path(browser).exists():
            continue
        url = "file:///" + str(svg_path.resolve()).replace("\\", "/")
        subprocess.run(
            [
                browser,
                "--headless=new",
                "--disable-gpu",
                "--hide-scrollbars",
                f"--force-device-scale-factor={SCALE}",
                f"--window-size={WIDTH},{HEIGHT}",
                f"--screenshot={png_path.resolve()}",
                url,
            ],
            capture_output=True,
            text=True,
            timeout=60,
        )
        if png_path.exists() and png_path.stat().st_size > 0:
            print(f"PNG written via headless browser: {png_path} ({png_path.stat().st_size} bytes)")
            return True

    print("No SVG-to-PNG renderer available (install cairosvg or use Chrome/Edge); SVG only.")
    return False


def main() -> None:
    out_dir = Path(__file__).resolve().parent
    svg_path = out_dir / "patch-entrypoint.svg"
    svg_path.write_text(build_svg(), encoding="utf-8")
    print(f"SVG written: {svg_path} ({svg_path.stat().st_size} bytes)")
    render_png(svg_path, out_dir / "patch-entrypoint.png")


if __name__ == "__main__":
    main()
