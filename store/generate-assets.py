#!/usr/bin/env python3
"""Generate Chrome Web Store artwork for Watch Party with PIL.

Original artwork based on the extension's own identity: the violet
play-triangle + party-dots mark from icons/icon.svg and the popup
palette from popup.css (#17112b background, #221a3f cards, #7c3aed
primary buttons, #a78bfa accents, #f3f0ff text).

Screenshots are faithful renderings of the real popup (popup.html /
popup.css) and the in-page overlay (content.js), with sample data,
because no headless browser is available in the build environment.
No third-party logos or artwork are used; the video player in
screenshot-2 is drawn from generic shapes.

Outputs (next to this script):
  promo-tile-440x280.png, marquee-1400x560.png,
  screenshot-1.png, screenshot-2.png (1280x800 each)
"""
import os
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)

# Palette (popup.css / icon.svg)
BG = (23, 17, 43)          # #17112b
BG2 = (42, 31, 82)         # #2a1f52
CARD = (34, 26, 63)        # #221a3f
BORDER = (120, 95, 190)
TEXT = (243, 240, 255)     # #f3f0ff
MUTED = (201, 194, 236)    # #c9c2ec
TAGLINE = (184, 174, 224)  # #b8aee0
LABEL = (167, 139, 250)    # #a78bfa
PRIMARY = (124, 58, 237)   # #7c3aed
PRIMARY_HI = (139, 92, 246)
FOOTER = (143, 134, 189)   # #8f86bd
AMBER = (251, 191, 36)     # #fbbf24
GREEN = (52, 211, 153)     # #34d399
VIOLET_DEEP = (109, 40, 217)  # #6d28d9
SUCCESS = (134, 239, 172)

FONT_DIR = "/usr/share/fonts/truetype/dejavu"
def font(size, bold=False, mono=False):
    name = ("DejaVuSansMono-Bold.ttf" if bold else "DejaVuSansMono.ttf") if mono else \
           ("DejaVuSans-Bold.ttf" if bold else "DejaVuSans.ttf")
    return ImageFont.truetype(os.path.join(FONT_DIR, name), size)

def gradient(w, h, top, bottom):
    img = Image.new("RGB", (w, h))
    d = ImageDraw.Draw(img)
    for y in range(h):
        t = y / max(h - 1, 1)
        d.line([(0, y), (w, y)], fill=tuple(int(top[i] + (bottom[i] - top[i]) * t) for i in range(3)))
    return img

def rr(d, box, radius, **kw):
    d.rounded_rectangle(box, radius=radius, **kw)

def draw_mark(d, x, y, s):
    """The Watch Party mark: play triangle + two party dots on violet."""
    rr(d, [x, y, x + s, y + s], int(s * 0.22), fill=VIOLET_DEEP)
    # sheen
    rr(d, [x, y, x + s, y + int(s * 0.55)], int(s * 0.22), fill=(126, 58, 232))
    tri = [(x + s * 0.41, y + s * 0.31), (x + s * 0.70, y + s * 0.50), (x + s * 0.41, y + s * 0.69)]
    d.polygon(tri, fill=(255, 255, 255))
    r = s * 0.062
    d.ellipse([x + s * 0.266 - r, y + s * 0.359 - r, x + s * 0.266 + r, y + s * 0.359 + r], fill=AMBER)
    d.ellipse([x + s * 0.266 - r, y + s * 0.641 - r, x + s * 0.266 + r, y + s * 0.641 + r], fill=GREEN)

def wrap(d, text, fnt, max_w):
    words, lines, cur = text.split(), [], ""
    for w in words:
        trial = (cur + " " + w).strip()
        if d.textlength(trial, font=fnt) <= max_w:
            cur = trial
        else:
            if cur: lines.append(cur)
            cur = w
    if cur: lines.append(cur)
    return lines

def draw_text_block(d, x, y, text, fnt, fill, max_w, leading=6):
    for line in wrap(d, text, fnt, max_w):
        d.text((x, y), line, font=fnt, fill=fill)
        y += fnt.size + leading
    return y

def button(d, x, y, w, h, label, primary=True, size=15, ghost=False):
    if primary:
        rr(d, [x, y, x + w, y + h], 9, fill=PRIMARY)
        fill = (255, 255, 255)
    elif ghost:
        rr(d, [x, y, x + w, y + h], 9, outline=(190, 180, 230), width=1)
        fill = TEXT
    else:
        rr(d, [x, y, x + w, y + h], 9, fill=(58, 48, 96))
        fill = TEXT
    f = font(size, bold=True)
    tw = d.textlength(label, font=f)
    d.text((x + (w - tw) / 2, y + (h - size) / 2 - 1), label, font=f, fill=fill)

def input_box(d, x, y, w, h, text, mono=False, size=13, muted=False):
    rr(d, [x, y, x + w, y + h], 9, fill=BG, outline=BORDER, width=1)
    f = font(size, mono=mono)
    # truncate to fit
    t = text
    while d.textlength(t, font=f) > w - 20 and len(t) > 4:
        t = t[:-2]
    if t != text:
        t = t[:-1] + "…"
    d.text((x + 10, y + (h - size) / 2 - 1), t, font=f, fill=FOOTER if muted else TEXT)

# ---------------------------------------------------------------- popup
def draw_popup(d, x, y, w):
    """Render the real popup UI (popup.html/css) with sample data."""
    pad = 16
    inner = w - 2 * pad
    cy = y + pad
    # brand
    draw_mark(d, x + pad, cy, 34)
    d.text((x + pad + 46, cy - 2), "Watch Party", font=font(20, bold=True), fill=TEXT)
    d.text((x + pad + 46, cy + 21), "Same video. Same moment.", font=font(12), fill=TAGLINE)
    cy += 52

    def card(height, fill=CARD):
        nonlocal cy
        rr(d, [x + pad, cy, x + pad + inner, cy + height], 14, fill=fill, outline=BORDER, width=1)
        top = cy
        cy += height + 10
        return top

    # room status card
    top = card(104, fill=BG2)
    d.text((x + pad + 14, top + 12), "IN PARTY", font=font(11, bold=True), fill=LABEL)
    d.text((x + pad + 86, top + 5), "K7PX2Q", font=font(21, bold=True, mono=True), fill=TEXT)
    d.text((x + pad + 14, top + 38), "Playing at 12:34 · youtube.com/watch?v=…", font=font(12), fill=MUTED)
    button(d, x + pad + 14, top + 62, 168, 30, "Copy invite link", size=13)
    button(d, x + pad + 190, top + 62, 76, 30, "Leave", primary=False, ghost=True, size=13)

    # start a party
    top = card(176)
    d.text((x + pad + 14, top + 12), "Start a party", font=font(14, bold=True), fill=TEXT)
    draw_text_block(d, x + pad + 14, top + 34,
                    "Create a room from the video in this tab and share the link. Anyone who opens it lands at the same timestamp.",
                    font(12), MUTED, inner - 28, leading=3)
    button(d, x + pad + 14, top + 80, inner - 28, 32, "Create party", size=13)
    d.text((x + pad + 14, top + 122), "INVITE LINK", font=font(10, bold=True), fill=LABEL)
    input_box(d, x + pad + 14, top + 138, inner - 28 - 66, 26,
              "youtube.com/watch?v=abc&party=K7PX2Q&t=754", mono=True, size=10)
    button(d, x + pad + inner - 14 - 58, top + 138, 58, 26, "Copy", primary=False, size=12)

    # join a party
    top = card(132)
    d.text((x + pad + 14, top + 12), "Join a party", font=font(14, bold=True), fill=TEXT)
    d.text((x + pad + 14, top + 34), "Paste an invite link or a 6-character room code.", font=font(12), fill=MUTED)
    input_box(d, x + pad + 14, top + 56, inner - 28, 30, "Paste invite link or code…", size=12, muted=True)
    button(d, x + pad + 14, top + 94, inner - 28, 30, "Join party", size=13)

    # not on youtube
    top = card(96)
    d.text((x + pad + 14, top + 12), "Not on YouTube?", font=font(14, bold=True), fill=TEXT)
    draw_text_block(d, x + pad + 14, top + 34,
                    "Watch Party starts automatically on YouTube. On any other page with an HTML5 video, enable it for this tab:",
                    font(12), MUTED, inner - 28, leading=3)
    button(d, x + pad + 14, top + 64, inner - 28, 28, "Enable on this tab", primary=False, size=13)

    d.text((x + pad + 2, cy + 2), "Party created — share the invite link!", font=font(12), fill=SUCCESS)
    cy += 24
    draw_text_block(d, x + pad + 2, cy,
                    "Syncs tabs in this browser & shares timestamped links. No accounts, no tracking — everything stays in local storage. Privacy",
                    font(10), FOOTER, inner - 4, leading=2)
    return cy + 36 - y

# ---------------------------------------------------------------- assets
def promo_tile():
    img = gradient(440, 280, BG2, BG)
    d = ImageDraw.Draw(img)
    # party dots
    for (cx, cy, r, c) in [(386, 36, 7, AMBER), (410, 62, 5, GREEN), (30, 240, 5, LABEL), (404, 238, 6, LABEL)]:
        d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=c)
    draw_mark(d, 36, 44, 96)
    d.text((150, 62), "Watch Party", font=font(34, bold=True), fill=TEXT)
    d.text((152, 104), "Same video. Same moment.", font=font(16), fill=TAGLINE)
    y = draw_text_block(d, 152, 132, "Sync play, pause & seek across your tabs — and share timestamped invite links.",
                        font(13), MUTED, 256, leading=4)
    rr(d, [36, 216, 236, 250], 17, fill=(255, 255, 255))
    d.text((54, 225), "No accounts · No tracking", font=font(12, bold=True), fill=VIOLET_DEEP)
    img.save(os.path.join(HERE, "promo-tile-440x280.png"))

def marquee():
    img = gradient(1400, 560, BG2, BG)
    d = ImageDraw.Draw(img)
    for (cx, cy, r, c) in [(1250, 70, 12, AMBER), (1308, 122, 9, GREEN), (1180, 470, 10, LABEL),
                           (90, 480, 8, GREEN), (1340, 430, 8, AMBER), (70, 70, 7, LABEL)]:
        d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=c)
    draw_mark(d, 110, 150, 260)
    d.text((440, 150), "Watch Party", font=font(84, bold=True), fill=TEXT)
    d.text((444, 246), "Same video. Same moment.", font=font(32), fill=TAGLINE)
    draw_text_block(d, 444, 300,
                    "Keep every tab in sync — play, pause and seek together, with automatic drift correction and timestamped invite links.",
                    font(21), MUTED, 780, leading=7)
    pills = ["Syncs your tabs", "Timestamped invite links", "Private by design"]
    px = 444
    for p in pills:
        f = font(17, bold=True)
        w = int(d.textlength(p, font=f)) + 36
        rr(d, [px, 408, px + w, 452], 22, fill=PRIMARY)
        d.text((px + 18, 419), p, font=f, fill=(255, 255, 255))
        px += w + 16
    img.save(os.path.join(HERE, "marquee-1400x560.png"))

def screenshot1():
    img = gradient(1280, 800, BG2, BG)
    d = ImageDraw.Draw(img)
    for (cx, cy, r, c) in [(90, 90, 8, AMBER), (1180, 720, 9, GREEN), (620, 60, 6, LABEL)]:
        d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=c)
    # left copy
    draw_mark(d, 70, 70, 64)
    d.text((150, 84), "Watch Party", font=font(30, bold=True), fill=TEXT)
    d.text((150, 118), "Same video. Same moment.", font=font(15), fill=TAGLINE)
    y = draw_text_block(d, 70, 210, "Start a party, share the link, stay in sync.",
                        font(38, bold=True), TEXT, 520, leading=8)
    bullets = [
        ("Create a party", "A 6-character room code and a timestamped invite link, straight from the video in your tab."),
        ("Join by link or code", "Open an invite link and land at the party's current moment automatically."),
        ("Private by design", "No accounts, no tracking, no network requests — room state stays in your browser."),
    ]
    y += 18
    for head, body in bullets:
        d.ellipse([70, y + 5, 82, y + 17], fill=AMBER)
        d.text((96, y), head, font=font(19, bold=True), fill=TEXT)
        y += 28
        y = draw_text_block(d, 96, y, body, font(15), MUTED, 480, leading=4)
        y += 22
    # popup panel
    px, py, pw = 700, 46, 460
    rr(d, [px - 14, py - 14, px + pw + 14, py + 716], 22, fill=(16, 11, 32), outline=BORDER, width=1)
    rr(d, [px, py, px + pw, py + 700], 16, fill=BG)
    draw_popup(d, px, py, pw)
    d.text((70, 748), "The Watch Party popup: create a party, copy the invite link, or join with a code.",
           font=font(14), fill=FOOTER)
    img.save(os.path.join(HERE, "screenshot-1.png"))

def screenshot2():
    img = gradient(1280, 800, (30, 24, 58), (14, 10, 28))
    d = ImageDraw.Draw(img)
    d.text((60, 44), "Play, pause and seek stay in sync", font=font(36, bold=True), fill=TEXT)
    d.text((60, 92), "Every tab in the room follows along — drift is corrected automatically.",
           font=font(17), fill=TAGLINE)
    # generic video player (shapes only, no third-party artwork)
    vx, vy, vw, vh = 60, 150, 1160, 520
    rr(d, [vx, vy, vx + vw, vy + vh], 18, fill=(10, 10, 16), outline=(70, 62, 110), width=1)
    # abstract scene (masked to the player's rounded corners)
    scene = gradient(vw - 4, vh - 90, (58, 42, 120), (16, 20, 44))
    mask = Image.new("L", (vw - 4, vh - 90), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, vw - 5, vh - 91], radius=16, fill=255)
    img.paste(scene, (vx + 2, vy + 2), mask)
    d = ImageDraw.Draw(img)
    d.ellipse([vx + 180, vy + 70, vx + 420, vy + 310], fill=(96, 70, 170))
    d.ellipse([vx + 700, vy + 40, vx + 900, vy + 240], fill=(52, 110, 140))
    d.polygon([(vx + 60, vy + 430), (vx + 420, vy + 190), (vx + 700, vy + 430)], fill=(38, 30, 80))
    d.polygon([(vx + 480, vy + 430), (vx + 820, vy + 230), (vx + 1100, vy + 430)], fill=(30, 24, 66))
    # centre play button
    cx, cy = vx + vw // 2, vy + 215
    d.ellipse([cx - 52, cy - 52, cx + 52, cy + 52], fill=(0, 0, 0))
    d.ellipse([cx - 52, cy - 52, cx + 52, cy + 52], outline=LABEL, width=2)
    d.polygon([(cx - 16, cy - 26), (cx + 30, cy), (cx - 16, cy + 26)], fill=(255, 255, 255))
    # progress + controls
    bar_y = vy + vh - 62
    rr(d, [vx + 24, bar_y, vx + vw - 24, bar_y + 6], 3, fill=(80, 74, 110))
    prog = int((vw - 48) * 754 / 1450)
    rr(d, [vx + 24, bar_y, vx + 24 + prog, bar_y + 6], 3, fill=PRIMARY_HI)
    d.ellipse([vx + 24 + prog - 7, bar_y - 4, vx + 24 + prog + 7, bar_y + 10], fill=(255, 255, 255))
    d.polygon([(vx + 30, bar_y + 20), (vx + 30, bar_y + 40), (vx + 48, bar_y + 30)], fill=TEXT)
    d.text((vx + 64, bar_y + 21), "12:34 / 24:10", font=font(15), fill=TEXT)
    d.text((vx + vw - 90, bar_y + 21), "HD", font=font(15), fill=MUTED)
    d.text((vx + 24, vy + vh + 18), "A video title", font=font(19, bold=True), fill=TEXT)
    d.text((vx + 24, vy + vh + 46), "Generic video page — illustration, not a third-party player",
           font=font(13), fill=FOOTER)
    # in-page overlay (content.js shadow-DOM card), bottom-right
    ox, oy, ow = vx + vw - 300, vy + vh - 262, 276
    rr(d, [ox, oy, ox + ow, oy + 190], 14, fill=(24, 18, 43), outline=LABEL, width=1)
    d.text((ox + 16, oy + 12), "WATCH PARTY", font=font(11, bold=True), fill=(196, 181, 253))
    d.text((ox + 16, oy + 30), "K7PX2Q", font=font(24, bold=True, mono=True), fill=TEXT)
    draw_text_block(d, ox + 16, oy + 62, "Playing · 12:34 — share the link from the popup",
                    font(12), (214, 208, 245), ow - 32, leading=3)
    button(d, ox + 16, oy + 104, 104, 30, "Sync now", size=12)
    button(d, ox + 126, oy + 104, 134, 30, "Pause for everyone", size=11)
    button(d, ox + 16, oy + 142, ow - 32, 30, "Leave", primary=False, size=12)
    d.text((60, 752), "The in-page overlay: room code, Sync now, Play/Pause for everyone, and Leave.",
           font=font(14), fill=FOOTER)
    img.save(os.path.join(HERE, "screenshot-2.png"))

if __name__ == "__main__":
    promo_tile(); marquee(); screenshot1(); screenshot2()
    for name in ["promo-tile-440x280.png", "marquee-1400x560.png", "screenshot-1.png", "screenshot-2.png"]:
        im = Image.open(os.path.join(HERE, name))
        print(name, im.size)
