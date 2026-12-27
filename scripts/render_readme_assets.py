#!/usr/bin/env python3
"""Render the README preview assets from Lumen's browser-preview fixture.

The repository's app/ui browser preview is the source of truth for the copy,
sample paths, colors and component states.  This small renderer uses those
same values to produce deterministic raster previews in environments without
the macOS WebKit window or a browser binary.
"""

from __future__ import annotations

import subprocess
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageOps


ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "docs" / "assets"
SHOTS = ROOT / "docs" / "screenshots"
W, H = 1600, 1031

BG = (11, 11, 20)
PANEL = (31, 29, 48)
PANEL_2 = (41, 38, 62)
LINE = (74, 70, 98)
LINE_2 = (105, 99, 135)
TEXT = (244, 243, 250)
TEXT_2 = (199, 196, 214)
TEXT_3 = (151, 147, 171)
ACCENT = (139, 123, 255)
ACCENT_2 = (255, 154, 118)
FOCUS = (255, 173, 143)
OK = (74, 222, 128)
KIND = {
    "document": (96, 165, 250), "spreadsheet": (52, 211, 153),
    "presentation": (251, 146, 60), "pdf": (248, 113, 113),
    "ebook": (251, 191, 36), "audio": (244, 114, 182),
    "video": (167, 139, 250), "image": (34, 211, 238),
    "archive": (148, 163, 184), "design": (232, 121, 249),
}

FONT_REG = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
FONT_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
FONT_MONO = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"
CJK_REG = "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"
CJK_BOLD = "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc"


def fnt(size: int, bold: bool = False, mono: bool = False, zh: bool = False):
    if zh:
        return ImageFont.truetype(CJK_BOLD if bold else CJK_REG, size, index=0)
    return ImageFont.truetype(FONT_MONO if mono else (FONT_BOLD if bold else FONT_REG), size)


def text(draw: ImageDraw.ImageDraw, xy, value: str, size: int, fill=TEXT,
         bold: bool = False, mono: bool = False, zh: bool = False, anchor=None):
    draw.text(xy, value, font=fnt(size, bold, mono, zh), fill=fill, anchor=anchor)


def text_width(draw, value, size, bold=False, mono=False, zh=False):
    box = draw.textbbox((0, 0), value, font=fnt(size, bold, mono, zh))
    return box[2] - box[0]


def fit_text(draw, value, max_width, size, bold=False, mono=False, zh=False):
    while size > 8 and text_width(draw, value, size, bold, mono, zh) > max_width:
        size -= 1
    return size


def wrap_lines(draw, value: str, max_width: int, size: int, bold=False, zh=False):
    words = list(value) if zh else value.split()
    lines: list[str] = []
    current = ""
    for word in words:
        candidate = current + word if zh else (current + " " + word).strip()
        if current and text_width(draw, candidate, size, bold, zh=zh) > max_width:
            lines.append(current)
            current = word
        else:
            current = candidate
    if current:
        lines.append(current)
    return lines


def rounded(draw, box, radius, fill, outline=None, width=1):
    draw.rounded_rectangle(box, radius=radius, fill=fill, outline=outline, width=width)


def gradient_bg(size=(W, H), zh=False):
    w, h = size
    base = Image.new("RGB", (w, h), BG)
    # The app's aurora backdrop, rendered as blurred color fields.
    glow = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    scale_x, scale_y = w / W, h / H
    gd.ellipse((330 * scale_x, -230 * scale_y, 930 * scale_x, 390 * scale_y), fill=(*ACCENT, 100))
    gd.ellipse((1110 * scale_x, 190 * scale_y, 1790 * scale_x, 900 * scale_y), fill=(*ACCENT_2, 78))
    gd.ellipse((410 * scale_x, 700 * scale_y, 1120 * scale_x, 1380 * scale_y), fill=(43, 183, 232, 53))
    glow = glow.filter(ImageFilter.GaussianBlur(max(30, int(85 * scale_x))))
    base = Image.alpha_composite(base.convert("RGBA"), glow)
    # A subtle vertical veil follows the UI's dark glass tone.
    veil = Image.new("RGBA", (w, h), (12, 12, 20, 85))
    base = Image.alpha_composite(base, veil)
    return base


def logo(draw, x, y, size=30):
    rounded(draw, (x, y, x + size, y + size), int(size * .28), ACCENT)
    draw.ellipse((x + 7, y + 7, x + 18, y + 18), outline="white", width=2)
    draw.line((x + 17, y + 17, x + 23, y + 23), fill="white", width=2)
    draw.polygon([(x + 15, y + 5), (x + 17, y + 10), (x + 22, y + 12),
                  (x + 17, y + 14), (x + 15, y + 19), (x + 13, y + 14),
                  (x + 8, y + 12), (x + 13, y + 10)], fill="white")


def nav_icon(draw, x, y, index, color=TEXT_2):
    # Small line icons matching the simple SVG icon family in app/ui/app.js.
    if index == 0:
        draw.ellipse((x + 1, y + 1, x + 11, y + 11), outline=color, width=2)
        draw.line((x + 9, y + 9, x + 15, y + 15), fill=color, width=2)
    elif index == 1:
        draw.ellipse((x + 1, y + 1, x + 13, y + 13), outline=color, width=2)
        draw.line((x + 4, y + 4, x + 10, y + 10), fill=color, width=2)
    elif index == 2:
        draw.rectangle((x + 2, y + 2, x + 14, y + 14), outline=color, width=2)
        draw.line((x + 5, y + 6, x + 11, y + 6), fill=color, width=2)
    elif index == 3:
        draw.line((x + 2, y + 12, x + 6, y + 7, x + 9, y + 10, x + 15, y + 3), fill=color, width=2)
    elif index == 4:
        draw.ellipse((x + 2, y + 3, x + 14, y + 15), outline=color, width=2)
        draw.line((x + 8, y + 5, x + 8, y + 13), fill=color, width=2)
    elif index == 5:
        draw.rectangle((x + 2, y + 5, x + 14, y + 14), outline=color, width=2)
        draw.line((x + 5, y + 5, x + 11, y + 5), fill=color, width=2)
    elif index == 6:
        draw.arc((x + 1, y + 1, x + 15, y + 15), 25, 320, fill=color, width=2)
        draw.line((x + 11, y + 2, x + 15, y + 2, x + 15, y + 6), fill=color, width=2)
    elif index == 7:
        draw.rectangle((x + 2, y + 2, x + 14, y + 14), outline=color, width=2)
        draw.line((x + 5, y + 6, x + 11, y + 6), fill=color, width=2)
        draw.line((x + 5, y + 10, x + 9, y + 10), fill=color, width=2)
    else:
        draw.ellipse((x + 3, y + 3, x + 13, y + 13), outline=color, width=2)
        draw.line((x + 8, y + 1, x + 8, y + 5), fill=color, width=2)
        draw.line((x + 8, y + 11, x + 8, y + 15), fill=color, width=2)


def sidebar(im, lang="en", active="search", compact=False):
    draw = ImageDraw.Draw(im)
    zh = lang == "zh"
    x0, width = 0, 216
    draw.rectangle((x0, 0, width, im.height), fill=(20, 19, 32, 205))
    draw.line((width - 1, 0, width - 1, im.height), fill=LINE, width=1)
    logo(draw, 22, 54, 28)
    text(draw, (60, 59), "Lumen", 15, TEXT, bold=True)
    labels = (["搜索", "最近", "合集", "时间轴", "洞察", "重复文件", "被遗忘的", "大文件", "设置"]
              if zh else ["Search", "Recent", "Collections", "Timeline", "Insights", "Duplicates", "Forgotten", "Large Files", "Settings"])
    ys = [112, 148, 184, 220, 256, 302, 338, 374, 432]
    for i, (label, y) in enumerate(zip(labels, ys)):
        if i == 5:
            draw.line((20, y - 10, 196, y - 10), fill=LINE, width=1)
        if label.lower() == active.lower() or (zh and active == "search" and i == 0):
            rounded(draw, (12, y - 4, 204, y + 30), 9, PANEL_2, LINE)
            color = TEXT
        else:
            color = TEXT_2
        nav_icon(draw, 24, y + 4, i if i < 5 else (i - 5), color)
        text(draw, (50, y + 4), label, 13, color, bold=(color == TEXT), zh=zh)
    rounded(draw, (12, im.height - 63, 204, im.height - 14), 12, (31, 29, 48), LINE)
    draw.ellipse((24, im.height - 48, 32, im.height - 40), fill=OK)
    text(draw, (43, im.height - 54), "18,426" if not zh else "18,426", 12, TEXT, bold=True)
    text(draw, (43, im.height - 37), "Syncing" if not zh else "实时同步中", 11, TEXT_3, zh=zh)
    # rescan glyph
    draw.arc((177, im.height - 48, 191, im.height - 34), 30, 310, fill=TEXT_2, width=2)
    draw.line((189, im.height - 48, 192, im.height - 48, 192, im.height - 44), fill=TEXT_2, width=2)


def file_tile(draw, x, y, kind, ext, size=36):
    c = KIND.get(kind, ACCENT)
    rounded(draw, (x, y, x + size, y + size), 10, tuple(int(v * .2 + 15) for v in c), c)
    # Document-like glyph.
    draw.rectangle((x + 11, y + 8, x + 25, y + 27), outline=c, width=2)
    draw.line((x + 14, y + 14, x + 22, y + 14), fill=c, width=1)
    draw.line((x + 14, y + 19, x + 21, y + 19), fill=c, width=1)
    badge = ext[:4].upper()
    rounded(draw, (x + 22, y + 28, x + 42, y + 42), 4, c)
    text(draw, (x + 32, y + 35), badge, 7, BG, bold=True, anchor="mm")


def searchbar(draw, query, lang="en", semantic=False, typed=False):
    zh = lang == "zh"
    x, y, w, h = 244, 38, 1328, 56
    rounded(draw, (x, y, x + w, y + h), 16, PANEL_2, LINE_2)
    draw.ellipse((x + 19, y + 19, x + 34, y + 34), outline=ACCENT if semantic else TEXT_2, width=2)
    draw.line((x + 31, y + 31, x + 38, y + 38), fill=ACCENT if semantic else TEXT_2, width=2)
    shown = query
    placeholder = ("Describe the file, e.g. ‘snow videos from the Hokkaido trip’" if semantic
                   else "Search file names, pinyin, or text in files…") if not zh else (
                       "描述你要找的文件，比如‘去年在北海道拍的雪景影片’" if semantic
                       else "搜索文件名、拼音，或文件里写过的一句话…")
    text(draw, (x + 62, y + 17), shown or placeholder, 18 if shown else 15,
         TEXT if shown else TEXT_3, zh=zh)
    if shown:
        text(draw, (x + w - 254, y + 22), "4 results · 0.8 ms" if not semantic else "6 close matches · 11.3 ms", 11, TEXT_3, zh=zh)
    rounded(draw, (x + w - 200, y + 17, x + w - 178, y + 39), 11, PANEL, LINE_2)
    text(draw, (x + w - 189, y + 28), "?", 12, TEXT_2, bold=True, anchor="mm")
    if semantic:
        rounded(draw, (x + w - 166, y + 13, x + w - 18, y + 43), 9, ACCENT)
        text(draw, (x + w - 92, y + 21), "✦  By meaning" if not zh else "✦  按意思", 12, (16, 13, 34), bold=True, zh=zh)
    return (x, y, w, h)


def chips(draw, lang="en", active="all"):
    zh = lang == "zh"
    labels = (["全部", "文档", "表格", "演示", "PDF", "电子书", "音频", "视频", "图片"] if zh
              else ["All", "Documents", "Spreadsheets", "Presentations", "PDFs", "Ebooks", "Audio", "Video", "Images"])
    colors = [TEXT_2, *[KIND[k] for k in ["document", "spreadsheet", "presentation", "pdf", "ebook", "audio", "video", "image"]]]
    active_index = {"all": 0, "pdf": 4}.get(active, 0)
    x, y = 244, 108
    for i, label in enumerate(labels):
        ww = max(64, text_width(draw, label, 11, zh=zh) + 40)
        fill = (55, 49, 86) if i == active_index else PANEL
        outline = ACCENT if i == active_index else LINE
        rounded(draw, (x, y, x + ww, y + 30), 15, fill, outline)
        draw.ellipse((x + 11, y + 11, x + 18, y + 18), fill=colors[i])
        text(draw, (x + 25, y + 8), label, 11, TEXT if i == active_index else TEXT_2, bold=(i == active_index), zh=zh)
        if i > 0:
            text(draw, (x + ww - 17, y + 8), str([19, 11, 8, 6, 3, 9, 7, 12][i - 1]), 10, TEXT_3, zh=zh)
        x += ww + 6


def row(draw, y, name, parent, kind, ext, size, date, snippet=None, selected=False,
        score=None, provider=None, lang="en"):
    zh = lang == "zh"
    if selected:
        rounded(draw, (254, y, 1564, y + 56), 12, PANEL_2, LINE_2)
        draw.rounded_rectangle((254, y + 14, 257, y + 42), 2, fill=ACCENT)
    file_tile(draw, 266, y + 10, kind, ext)
    text(draw, (318, y + 10), name, 13, TEXT, bold=True, zh=zh)
    if provider:
        rounded(draw, (318 + min(230, text_width(draw, name, 13, True, zh=zh)), y + 8,
                       318 + min(230, text_width(draw, name, 13, True, zh=zh)) + 75, y + 25), 8,
                (35, 76, 92), (90, 200, 250))
        text(draw, (318 + min(230, text_width(draw, name, 13, True, zh=zh)) + 9, y + 10), provider, 9, (90, 200, 250), bold=True, zh=zh)
    sub = snippet if snippet else parent
    color = TEXT_2 if snippet else TEXT_3
    if snippet:
        rounded(draw, (318, y + 31, 367, y + 48), 4, (60, 48, 82))
        text(draw, (325, y + 34), "IN TEXT" if not zh else "正文", 8, ACCENT_2, bold=True, zh=zh)
        text(draw, (376, y + 32), sub, 11, color, zh=zh)
    else:
        text(draw, (318, y + 33), sub, 11, color, zh=zh)
    text(draw, (1425, y + 15), size, 11, TEXT_3, anchor="ra")
    text(draw, (1538, y + 15), date, 11, TEXT_3, anchor="ra")
    if score is not None:
        rounded(draw, (1280, y + 34, 1370, y + 51), 8, (76, 53, 108), (192, 139, 255))
        text(draw, (1325, y + 37), f"{score}% match" if not zh else f"相关 {score}%", 9, TEXT, bold=True, zh=zh, anchor="ma")


def main_shell(lang="en", active="search"):
    im = gradient_bg()
    sidebar(im, lang, active)
    return im


def render_search(lang="en", query="invoice", semantic=False, selected=0, rows=None, title=None):
    im = main_shell(lang)
    d = ImageDraw.Draw(im)
    searchbar(d, query, lang, semantic)
    chips(d, lang)
    zh = lang == "zh"
    text(d, (248, 157), title or (("6 close matches · 11.3 ms" if semantic else "4 results · 0.8 ms") if not zh else
                                ("6 个意思相近 · 11.3 ms" if semantic else "4 个结果 · 0.8 ms")), 11, TEXT_3, zh=zh)
    sort_labels = ["Best", "Newest", "Largest", "Name"] if not zh else ["最相关", "最新", "最大", "名称"]
    sx = 1240
    for i, label in enumerate(sort_labels):
        ww = text_width(d, label, 11, zh=zh) + 20
        rounded(d, (sx, 148, sx + ww, 174), 7, PANEL_2 if i == 0 else PANEL, LINE if i else LINE_2)
        text(d, (sx + ww / 2, 155), label, 11, TEXT if i == 0 else TEXT_3, bold=(i == 0), zh=zh, anchor="ma")
        sx += ww + 3
    rows = rows or [
        ("invoice-apple-store.pdf", "Downloads", "pdf", "pdf", "3.2 MB", "2d ago", "Quarterly revenue grew 42% year over year…", None),
        ("Invoice tracker.xlsx", "Documents/Finance", "spreadsheet", "xlsx", "428 KB", "5d ago", None, None),
        ("Receipt — coffee.png", "Pictures/Receipts", "image", "png", "2.1 MB", "8d ago", None, None),
        ("Café menu.png", "Library/CloudStorage/Dropbox/Design", "image", "png", "—", "9d ago", None, "Dropbox"),
    ]
    y = 188
    for i, r in enumerate(rows):
        row(d, y, *r[:7], selected=(i == selected), score=r[8] if len(r) > 8 else None,
            provider=r[7] if len(r) > 7 else None, lang=lang)
        y += 62
    # Keyboard hint from the real search view.
    d.line((244, 880, 1572, 880), fill=LINE, width=1)
    hints = [("↵", "Open"), ("⌘↵", "Show in Finder"), ("Space", "Quick Look"), ("⌘C", "Copy Path")]
    if zh:
        hints = [("↵", "打开"), ("⌘↵", "在访达中显示"), ("空格", "快速预览"), ("⌘C", "复制路径")]
    x = 600
    for key, label in hints:
        rounded(d, (x, 902, x + 50, 925), 5, PANEL, LINE_2)
        text(d, (x + 25, 906), key, 10, TEXT_2, mono=True, anchor="ma")
        text(d, (x + 58, 906), label, 10, TEXT_3, zh=zh)
        x += 170
    return im


def render_hero(lang="en"):
    rows = [
        ("Quarterly report Q3.pdf", "Downloads", "pdf", "pdf", "2.8 MB", "3d ago", "Quarterly revenue grew 42% year over year…", None),
        ("Contract — Northwind.pdf", "Documents/Work/Legal", "pdf", "pdf", "1.4 MB", "6d ago", "The agreement runs for three years…", None),
        ("invoice-apple-store.pdf", "Downloads", "pdf", "pdf", "3.2 MB", "8d ago", "Invoice total · payment method · order date", None),
        ("Café menu.png", "Library/CloudStorage/Dropbox/Design", "image", "png", "—", "9d ago", None, "Dropbox"),
    ]
    return render_search(lang, "contract", False, 1, rows)


def render_semantic(lang="en"):
    rows = [
        ("DJI_0032.mp4", "Movies/Travel/2025-01", "video", "mp4", "1.8 GB", "10mo ago", None, None, 96),
        ("niseko-powder-day1.mov", "Movies/Travel/2025-01", "video", "mov", "1.8 GB", "10mo ago", None, None, 93),
        ("IMG_4471 Sapporo Snow Festival.heic", "Pictures/Exports", "image", "heic", "5.2 MB", "11mo ago", None, None, 89),
        ("Winter itinerary — final.pages", "Documents/Personal", "document", "page", "204 KB", "11mo ago", None, None, 81),
    ]
    return render_search(lang, "snow videos from the Hokkaido trip" if lang == "en" else "去年在北海道拍的雪景影片", True, 0, rows)


def toggle(d, x, y, on=True):
    rounded(d, (x, y, x + 38, y + 22), 11, ACCENT if on else PANEL_2, ACCENT if on else LINE_2)
    d.ellipse((x + (20 if on else 3), y + 3, x + (36 if on else 19), y + 19), fill="white")


def field(d, x, y, w, h, title, desc, zh=False, border=LINE):
    rounded(d, (x, y, x + w, y + h), 14, (31, 29, 48, 220), border)
    text(d, (x + 16, y + 15), title, 13, TEXT, bold=True, zh=zh)
    lines = wrap_lines(d, desc, w - 32, 11, zh=zh)
    for i, line in enumerate(lines[:3]):
        text(d, (x + 16, y + 40 + i * 17), line, 11, TEXT_3, zh=zh)


def render_settings(lang="en"):
    im = main_shell(lang, "settings")
    d = ImageDraw.Draw(im)
    zh = lang == "zh"
    text(d, (244, 54), "设置" if zh else "Settings", 26, TEXT, bold=True, zh=zh)
    text(d, (244, 91), "扫描范围与隐私" if zh else "General, search, and privacy", 13, TEXT_2, zh=zh)
    x, y, w = 244, 130, 640
    field(d, x, y, w, 100, "通用" if zh else "General", "语言 · English    快速搜索小窗 · On    外观 · System" if zh else "Language · English    Quick Search panel · On    Appearance · System", zh)
    rounded(d, (x + 16, y + 64, x + 116, y + 89), 8, PANEL_2, LINE_2)
    text(d, (x + 28, y + 70), "⌥  Space", 11, TEXT_2, mono=True, zh=zh)
    field(d, x, y + 112, w, 236, "搜索选项" if zh else "Search options", "在本机搜索正文、图片文字、云盘和外置硬盘。" if zh else "Search text, image text, cloud folders and external drives on this Mac.", zh)
    options = (["正文搜索", "识别图片里的文字", "按意思搜索（测试版）", "后台工作"] if zh else
               ["Full-text search", "Read text in images", "Search by Meaning (Beta)", "Background work"])
    descs = (["文件和图片中的文字", "照片、截图和扫描版 PDF", "用语言模型描述文件", "正文、OCR 和语义索引"] if zh else
             ["Search text in documents and images", "Photos, screenshots and scanned PDFs", "Describe files with the local model", "Text, OCR and meaning indexing"])
    for i, (op, de) in enumerate(zip(options, descs)):
        yy = y + 83 + i * 36
        d.line((x + 16, yy - 7, x + w - 16, yy - 7), fill=LINE, width=1)
        text(d, (x + 16, yy), op, 12, TEXT_2, bold=True, zh=zh)
        text(d, (x + 16, yy + 16), de, 10, TEXT_3, zh=zh)
        toggle(d, x + w - 54, yy + 1, True)
    field(d, x, y + 360, w, 123, "更新" if zh else "Check for updates", "版本 0.9.2。你选择何时安装更新。" if zh else "Version 0.9.2. Lumen lets you know when an update is available. You choose when to install it.", zh)
    toggle(d, x + 16, y + 424, True)
    text(d, (x + 68, y + 429), "自动检查更新" if zh else "Check for updates automatically", 12, TEXT_2, bold=True, zh=zh)
    rounded(d, (x + w - 120, y + 420, x + w - 16, y + 450), 8, PANEL_2, LINE_2)
    text(d, (x + w - 68, y + 426), "立即检查" if zh else "Check Now", 11, TEXT_2, bold=True, zh=zh, anchor="ma")
    field(d, x, y + 495, w, 112, "诊断信息" if zh else "Diagnostics", "导出版本、索引规模和最近错误。文件内容、文件名和路径不会写入导出文件。" if zh else "Export the app version, index size and recent error categories. The export contains no file contents, names or paths.", zh, border=(132, 105, 170))
    rounded(d, (x + 16, y + 566, x + 166, y + 596), 8, ACCENT, ACCENT)
    text(d, (x + 91, y + 572), "导出诊断信息" if zh else "Export diagnostics", 11, (16, 13, 34), bold=True, zh=zh, anchor="ma")
    field(d, 920, 142, 560, 160, "隐私" if zh else "Privacy", "索引保存在本机，不收集个人数据。仅在检查更新或按需下载 Apple 语言模型时联网。" if zh else "Lumen stores the index on this Mac and collects no personal data. It only connects to check for updates or request Apple's language model when needed.", zh)
    rounded(d, (936, 245, 1075, 275), 8, PANEL_2, LINE_2)
    text(d, (1005, 251), "立即重新扫描" if zh else "Rescan Now", 11, TEXT_2, bold=True, zh=zh, anchor="ma")
    field(d, 920, 322, 560, 150, "扫描位置" if zh else "Scan locations", "默认扫描 /Users/lin，跳过系统目录、应用和缓存。" if zh else "By default, Lumen scans /Users/lin and skips system folders, apps and caches.", zh)
    rounded(d, (936, 426, 1050, 456), 8, PANEL_2, LINE_2)
    text(d, (993, 432), "添加文件夹…" if zh else "Add Folder…", 11, TEXT_2, bold=True, zh=zh, anchor="ma")
    field(d, 920, 492, 560, 146, "后台工作" if zh else "Background work", "使用闲置处理时间读取正文、识别图片文字、准备语义搜索。" if zh else "Uses idle processing time to index documents, recognize text in images and prepare meaning search.", zh)
    toggle(d, 936, 592, True)
    text(d, (988, 597), "使用电池时暂停" if zh else "Pause on battery", 12, TEXT_2, bold=True, zh=zh)
    return im


def render_empty(lang="en"):
    im = main_shell(lang)
    d = ImageDraw.Draw(im)
    zh = lang == "zh"
    searchbar(d, "kind:pdf after:2027", lang)
    chips(d, lang, "pdf")
    # Empty state's orb.
    cx, cy = 910, 470
    for r, a in [(115, 18), (95, 45), (75, 160)]:
        d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=(*ACCENT, a))
    d.ellipse((cx - 52, cy - 52, cx + 52, cy + 52), fill=(170, 157, 255))
    d.ellipse((cx - 29, cy - 32, cx + 6, cy + 5), fill=(245, 242, 255))
    title = "No results" if not zh else "没有找到"
    sub = "Try another search, or clear a filter and search again." if not zh else "换个关键词，或者清除筛选条件后再试。"
    text(d, (cx, 585), title, 16, TEXT_2, bold=True, zh=zh, anchor="ma")
    text(d, (cx, 613), sub, 12, TEXT_3, zh=zh, anchor="ma")
    acts = (["Clear filters", "Clear search"] if not zh else ["清除筛选", "清除搜索"])
    x = cx - 132
    for act in acts:
        rounded(d, (x, 652, x + 124, 684), 9, PANEL_2, LINE_2)
        text(d, (x + 62, 659), act, 11, TEXT_2, bold=True, zh=zh, anchor="ma")
        x += 136
    d.line((244, 880, 1572, 880), fill=LINE, width=1)
    return im


def render_quick(lang="en"):
    im = gradient_bg()
    d = ImageDraw.Draw(im)
    zh = lang == "zh"
    # Native quick panel is a centered glass slab. This uses quick.css sizing.
    x, y, w = 460, 142, 680
    rounded(d, (x, y, x + w, y + 420), 16, (18, 17, 29), LINE_2)
    logo(d, x + 20, y + 17, 30)
    text(d, (x + 68, y + 22), "invoice" if not zh else "合同", 22, TEXT, zh=zh)
    text(d, (x + w - 90, y + 25), "0.8 ms", 11, TEXT_3, anchor="ra")
    d.line((x, y + 62, x + w, y + 62), fill=LINE, width=1)
    text(d, (x + 20, y + 78), "4 results" if not zh else "4 个结果", 11, TEXT_3, bold=True, zh=zh)
    quick_rows = [
        ("invoice-apple-store.pdf", "Downloads · 3.2 MB", "PDF"),
        ("Invoice tracker.xlsx", "Documents/Finance · 428 KB", "XLSX"),
        ("Receipt — coffee.png", "Pictures/Receipts · 2.1 MB", "PNG"),
        ("Café menu.png", "Dropbox/Design · not connected", "PNG"),
    ]
    for i, (name, sub, ext) in enumerate(quick_rows):
        yy = y + 106 + i * 55
        if i == 0:
            rounded(d, (x + 7, yy - 5, x + w - 7, yy + 43), 10, (57, 49, 93), ACCENT)
        file_tile(d, x + 20, yy + 2, ["pdf", "spreadsheet", "image", "image"][i], ext)
        text(d, (x + 70, yy + 2), name, 14, TEXT, bold=True, zh=zh)
        text(d, (x + 70, yy + 24), sub, 11, TEXT_3, zh=zh)
        text(d, (x + w - 22, yy + 14), "↵" if i == 0 else "", 12, ACCENT_2, anchor="ra")
    d.line((x, y + 344, x + w, y + 344), fill=LINE, width=1)
    hints = [("↵", "Open"), ("⌘↵", "Show in Finder"), ("⌘O", "All results")]
    if zh:
        hints = [("↵", "打开"), ("⌘↵", "在 Finder 中显示"), ("⌘O", "全部结果")]
    xx = x + 20
    for key, val in hints:
        rounded(d, (xx, y + 357, xx + 38, y + 379), 5, PANEL, LINE_2)
        text(d, (xx + 19, y + 361), key, 10, TEXT_2, anchor="ma")
        text(d, (xx + 46, y + 361), val, 10, TEXT_3, zh=zh)
        xx += 190
    text(d, (800, 620), "⌥ Space" if not zh else "⌥ Space", 12, TEXT_3, mono=True, anchor="ma")
    text(d, (800, 646), "keyboard-first Quick Search" if not zh else "键盘优先的快速搜索小窗", 12, TEXT_2, zh=zh, anchor="ma")
    return im


def render_scan(lang="en"):
    im = gradient_bg()
    d = ImageDraw.Draw(im)
    zh = lang == "zh"
    # Full-window scanning stage from app.js/scanningStage().
    logo(d, 785, 188, 30)
    text(d, (800, 272), "15,872" if not zh else "15,872", 60, TEXT, bold=True, anchor="ma")
    text(d, (800, 355), "Scanning your files" if not zh else "正在扫描你的文件", 18, TEXT_2, bold=True, zh=zh, anchor="ma")
    text(d, (800, 388), "16 folders scanned · 1,240 files/s" if not zh else "已扫描 16 个文件夹 · 每秒 1,240 个文件", 12, TEXT_3, zh=zh, anchor="ma")
    rounded(d, (480, 445, 1120, 451), 3, (64, 59, 91))
    rounded(d, (480, 445, 920, 451), 3, ACCENT)
    rounded(d, (650, 496, 950, 542), 13, ACCENT)
    text(d, (800, 507), "Start searching now" if not zh else "先开始搜索", 14, (16, 13, 34), bold=True, zh=zh, anchor="ma")
    rounded(d, (964, 496, 1050, 542), 13, PANEL_2, LINE_2)
    text(d, (1007, 507), "Stop" if not zh else "停止", 14, TEXT_2, bold=True, zh=zh, anchor="ma")
    sub = "Search by name while the scan continues. Text and OCR indexing follow if enabled." if not zh else "扫描继续在后台运行时可按名称搜索。正文和 OCR 会在启用后继续处理。"
    lines = wrap_lines(d, sub, 540, 12, zh=zh)
    for i, line in enumerate(lines):
        text(d, (800, 582 + i * 19), line, 12, TEXT_3, zh=zh, anchor="ma")
    rounded(d, (600, 690, 1000, 744), 14, (31, 29, 48), LINE)
    text(d, (620, 703), "Background work" if not zh else "后台工作", 12, TEXT_2, bold=True, zh=zh)
    text(d, (620, 724), "Text and images 488/1,200 · Meaning search queued" if not zh else "正文与图片 488/1,200 · 语义搜索排队中", 11, TEXT_3, zh=zh)
    return im


def render_preview_frame(state: int, lang="en"):
    # Demo sequence: typed query, results, keyboard selection, Quick Look.
    rows = [
        ("Contract — Northwind.pdf", "Documents/Work/Legal", "pdf", "pdf", "1.4 MB", "6d ago", "The agreement runs for three years…", None),
        ("Lease renewal notes.md", "Documents/Work/Legal", "document", "md", "32 KB", "7d ago", "Renewal terms and notice period…", None),
        ("Invoice tracker.xlsx", "Documents/Finance", "spreadsheet", "xlsx", "428 KB", "9d ago", None, None),
    ]
    if state == 0:
        return render_search(lang, "", False, 0, rows)
    if state == 1:
        return render_search(lang, "contract", False, 0, rows)
    if state == 2:
        return render_search(lang, "contract", False, 1, rows)
    im = render_search(lang, "contract", False, 1, rows)
    d = ImageDraw.Draw(im)
    # Quick Look is invoked by Space on the selected result. The panel is a
    # presentation of the native preview surface, with no invented app action.
    rounded(d, (910, 215, 1430, 785), 18, (20, 19, 31), LINE_2)
    rounded(d, (940, 245, 1400, 725), 10, (242, 239, 232), (255, 255, 255))
    text(d, (1170, 295), "NORTHWIND", 22, (33, 32, 43), bold=True, anchor="ma")
    text(d, (1170, 335), "Service agreement", 16, (83, 78, 94), anchor="ma")
    d.line((1015, 385, 1325, 385), fill=(177, 171, 180), width=2)
    d.line((1015, 415, 1300, 415), fill=(200, 194, 199), width=2)
    d.line((1015, 445, 1270, 445), fill=(200, 194, 199), width=2)
    rounded(d, (1015, 505, 1325, 575), 8, (231, 222, 255), (171, 151, 241))
    text(d, (1035, 522), "3-year term", 14, (54, 43, 96), bold=True)
    text(d, (1035, 548), "Renewal notice: 30 days", 11, (88, 77, 125))
    text(d, (937, 748), "Space  ·  Quick Look", 11, TEXT_2, mono=True)
    return im


def add_gif_grain(im: Image.Image, seed: int = 20261227):
    """Add a fixed, low-amplitude grain before GIF palette reduction.

    A GIF has a shared finite palette. A quiet fixed grain breaks up large
    smooth aurora fields after quantization without making the UI shimmer
    between held frames.
    """
    rgb = np.asarray(im.convert("RGB"), dtype=np.int16)
    rng = np.random.default_rng(seed)
    noise = rng.integers(-2, 3, size=(rgb.shape[0], rgb.shape[1], 1), dtype=np.int16)
    return Image.fromarray(np.clip(rgb + noise, 0, 255).astype(np.uint8), "RGB")


def save_jpg(im, path, quality=88):
    path.parent.mkdir(parents=True, exist_ok=True)
    im.convert("RGB").save(path, "JPEG", quality=quality, optimize=True, progressive=True)


def main():
    ASSETS.mkdir(parents=True, exist_ok=True)
    SHOTS.mkdir(parents=True, exist_ok=True)
    # Keep the established wide hero proportion while the detailed screen
    # captures use the full app window.
    save_jpg(render_hero("en").crop((0, 0, W, 820)), ASSETS / "hero-en.jpg", 90)
    save_jpg(render_hero("zh").crop((0, 0, W, 820)), ASSETS / "hero.jpg", 90)
    save_jpg(render_scan("en"), SHOTS / "v092-first-en.jpg")
    save_jpg(render_scan("zh"), SHOTS / "v092-first-zh.jpg")
    save_jpg(render_semantic("en"), SHOTS / "v092-semantic-en.jpg")
    save_jpg(render_semantic("zh"), SHOTS / "v092-semantic-zh.jpg")
    save_jpg(render_settings("en"), SHOTS / "v092-settings-en.jpg")
    save_jpg(render_settings("zh"), SHOTS / "v092-settings-zh.jpg")
    save_jpg(render_empty("en"), SHOTS / "v092-empty-en.jpg")
    save_jpg(render_empty("zh"), SHOTS / "v092-empty-zh.jpg")
    save_jpg(render_quick("en"), SHOTS / "v092-quick-en.jpg")
    save_jpg(render_quick("zh"), SHOTS / "v092-quick-zh.jpg")

    # Keep the GIF intentionally short and light. Repeated frames create a
    # smooth, readable sequence without exceeding the README's 5 MB budget.
    frames = []
    states = [(0, 5), (1, 7), (2, 7), (3, 10)]
    for state, count in states:
        base = render_preview_frame(state, "en").resize((900, 580), Image.Resampling.LANCZOS)
        pal = add_gif_grain(base).convert("P", palette=Image.Palette.ADAPTIVE, colors=256)
        # Separate image objects keep Pillow's GIF writer from emitting a
        # truncated optimized frame when a state is held for several ticks.
        frames.extend([pal.copy() for _ in range(count)])
    # Pillow 10.2 can write a truncated GIF when identical full-canvas frames
    # are held for multiple ticks. FFmpeg writes the same palette safely.
    with tempfile.TemporaryDirectory(prefix="lumen-demo-") as tmp:
        pngs = []
        for i, frame in enumerate(frames):
            path = Path(tmp) / f"frame-{i:03d}.png"
            frame.convert("RGB").save(path, "PNG", optimize=True)
            pngs.append(str(path))
        subprocess.run([
            "ffmpeg", "-y", "-loglevel", "error", "-framerate", "25/3",
            "-i", str(Path(tmp) / "frame-%03d.png"), "-vf",
            "split[s0][s1];[s0]palettegen=max_colors=256:stats_mode=full[p];[s1][p]paletteuse=dither=floyd_steinberg",
            "-loop", "0", str(ASSETS / "demo.gif")
        ], check=True)

    # A compact contact sheet for human review.
    thumbs = [
        ("Hero · EN", render_hero("en")), ("First scan · EN", render_scan("en")),
        ("Semantic · EN", render_semantic("en")), ("Settings · EN", render_settings("en")),
        ("Empty state · EN", render_empty("en")), ("Quick Search · EN", render_quick("en")),
        ("Hero · 简体中文", render_hero("zh")), ("Semantic · 简体中文", render_semantic("zh")),
        ("Settings · 简体中文", render_settings("zh")), ("Quick Search · 简体中文", render_quick("zh")),
    ]
    cell_w, cell_h, row_h = 560, 361, 390
    sheet = Image.new("RGB", (1200, 48 + row_h * 5), (18, 17, 29))
    sd = ImageDraw.Draw(sheet)
    for i, (label, source) in enumerate(thumbs):
        col, row_i = i % 2, i // 2
        x, y = 24 + col * 588, 24 + row_i * row_h
        thumb = source.convert("RGB")
        thumb.thumbnail((cell_w, cell_h), Image.Resampling.LANCZOS)
        paste_x = x + (cell_w - thumb.width) // 2
        paste_y = y + (cell_h - thumb.height) // 2
        sheet.paste(thumb, (paste_x, paste_y))
        text(sd, (x, y + cell_h + 10), label, 12, TEXT_2, bold=True, zh="中文" in label)
    sheet.save(ASSETS / "preview-sheet.jpg", "JPEG", quality=88, optimize=True, progressive=True)


if __name__ == "__main__":
    main()
