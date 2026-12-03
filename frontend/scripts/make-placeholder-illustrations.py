"""Generate the PLACEHOLDER illustrations at the paths the manifest names
(src/brand/illustrations.ts). Flat shapes in the token palette; replace any file with the final
art at the same path and format (WebP, <= 150 KB) and no code changes.

    python frontend/scripts/make-placeholder-illustrations.py

Needs Pillow. The arch and the logo are hand-written SVG files and are not touched here.
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

OUT = Path(__file__).resolve().parents[1] / "public" / "illustrations"

PEACH, LAVENDER, INDIGO, VIOLET = (255, 241, 227), (236, 231, 255), (75, 53, 200), (107, 78, 255)
SAFFRON, SAFFRON_DEEP, INK, MIST = (245, 165, 36), (180, 83, 9), (20, 17, 43), (207, 198, 238)
WHITE, SKIN, HAIR, GREEN = (255, 255, 255), (198, 139, 89), (40, 28, 30), (15, 123, 79)


def save(img: Image.Image, rel: str) -> None:
    path = OUT / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    img.save(path, "WEBP", quality=80, method=6)
    size = path.stat().st_size
    assert size <= 150 * 1024, f"{rel}: {size} bytes > 150 KB"
    print(f"{rel}: {img.width}x{img.height}, {size / 1024:.1f} KB")


def vertical(w: int, h: int, top, bottom) -> Image.Image:
    img = Image.new("RGB", (w, h))
    px = img.load()
    for y in range(h):
        t = y / (h - 1)
        c = tuple(round(a + (b - a) * t) for a, b in zip(top, bottom))
        for x in range(w):
            px[x, y] = c
    return img


def sky() -> None:
    img = vertical(1200, 720, (255, 233, 214), LAVENDER)
    glow = Image.new("RGBA", img.size, (0, 0, 0, 0))
    ImageDraw.Draw(glow).ellipse((760, 90, 1040, 370), fill=(255, 214, 160, 150))
    img = Image.alpha_composite(img.convert("RGBA"), glow.filter(ImageFilter.GaussianBlur(40)))
    d = ImageDraw.Draw(img)
    for x, y in ((180, 150), (230, 130), (980, 210)):           # birds
        d.arc((x, y, x + 26, y + 16), 200, 340, fill=(120, 110, 160), width=3)
        d.arc((x + 24, y, x + 50, y + 16), 200, 340, fill=(120, 110, 160), width=3)
    save(img.convert("RGB"), "hero/sky.webp")


def skyline(color, rel: str) -> None:
    w, h = 1200, 260
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    base = h
    shapes = [
        ((40, 150), "dome"), ((170, 90), "tower"), ((260, 170), "block"), ((420, 120), "gate"),
        ((640, 160), "dome"), ((780, 80), "tower"), ((880, 150), "block"), ((1020, 110), "dome"),
    ]
    for (x, top), kind in shapes:
        if kind == "dome":
            d.rectangle((x, top + 40, x + 120, base), fill=color)
            d.ellipse((x + 10, top, x + 110, top + 90), fill=color)
            d.rectangle((x + 56, top - 30, x + 64, top + 5), fill=color)
        elif kind == "tower":
            d.polygon([(x, base), (x + 18, top), (x + 42, top), (x + 60, base)], fill=color)
            d.ellipse((x + 14, top - 26, x + 46, top + 6), fill=color)
        elif kind == "gate":
            d.rectangle((x, top, x + 170, base), fill=color)
            d.rectangle((x - 10, top - 18, x + 180, top + 6), fill=color)
            d.rounded_rectangle((x + 55, top + 60, x + 115, base), radius=30, fill=(0, 0, 0, 0))
        else:
            d.rectangle((x, top, x + 110, base), fill=color)
    d.rectangle((0, base - 30, w, base), fill=color)
    save(img, rel)


def kirana() -> None:
    img = Image.new("RGBA", (520, 440), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle((40, 120, 480, 430), radius=14, fill=(250, 236, 214), outline=SAFFRON_DEEP, width=4)
    for i in range(8):                                          # awning stripes
        x0 = 20 + i * 60
        d.polygon([(x0, 70), (x0 + 60, 70), (x0 + 60, 140), (x0, 140)], fill=SAFFRON if i % 2 == 0 else WHITE)
    d.rectangle((20, 66, 500, 74), fill=SAFFRON_DEEP)
    d.rounded_rectangle((150, 18, 370, 64), radius=8, fill=INDIGO)          # signboard (text-free)
    for row in range(3):                                        # shelves of jars and packets
        y = 170 + row * 70
        d.rectangle((70, y + 50, 450, y + 56), fill=SAFFRON_DEEP)
        for j in range(9):
            x = 82 + j * 41
            color = [SAFFRON, VIOLET, GREEN, (214, 69, 65)][(j + row) % 4]
            d.rounded_rectangle((x, y + 14, x + 28, y + 50), radius=6, fill=color)
    d.rounded_rectangle((40, 370, 480, 430), radius=10, fill=(214, 172, 120))   # counter
    save(img, "hero/kirana.webp")


def shopkeeper() -> None:
    img = Image.new("RGBA", (240, 440), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.ellipse((88, 20, 152, 84), fill=SKIN)                     # head
    d.pieslice((84, 14, 156, 80), 180, 360, fill=HAIR)
    d.ellipse((140, 30, 168, 58), fill=HAIR)                    # bun
    d.polygon([(72, 100), (168, 100), (196, 430), (44, 430)], fill=SAFFRON)   # saree
    d.polygon([(72, 100), (130, 100), (60, 430), (44, 430)], fill=SAFFRON_DEEP)  # pallu
    d.rectangle((100, 84, 140, 104), fill=SKIN)                 # neck
    d.rounded_rectangle((138, 170, 200, 250), radius=8, fill=INK)               # tablet
    d.rounded_rectangle((146, 178, 192, 242), radius=4, fill=(120, 200, 230))
    d.line((150, 140, 170, 200), fill=SKIN, width=16)           # arm
    save(img, "hero/shopkeeper.webp")


def badge(rel: str, size: int, draw) -> None:
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.ellipse((0, 0, size - 1, size - 1), fill=LAVENDER)
    draw(d, size)
    save(img, rel)


def person(d, s, color=INDIGO):
    d.ellipse((s * .36, s * .2, s * .64, s * .48), fill=color)
    d.pieslice((s * .22, s * .52, s * .78, s * 1.06), 180, 360, fill=color)


def roles() -> None:
    badge("roles/applicant.webp", 160, lambda d, s: (person(d, s, SAFFRON_DEEP),))
    badge("roles/officer.webp", 160, lambda d, s: (
        d.rounded_rectangle((s * .24, s * .38, s * .76, s * .74), radius=10, fill=INDIGO),
        d.rectangle((s * .4, s * .3, s * .6, s * .4), outline=INDIGO, width=6)))
    badge("roles/researcher.webp", 160, lambda d, s: (
        d.polygon([(s * .42, s * .24), (s * .58, s * .24), (s * .58, s * .44), (s * .74, s * .76),
                   (s * .26, s * .76), (s * .42, s * .44)], fill=INDIGO),))
    badge("roles/admin.webp", 160, lambda d, s: (
        d.ellipse((s * .26, s * .26, s * .74, s * .74), fill=INDIGO),
        d.ellipse((s * .4, s * .4, s * .6, s * .6), fill=LAVENDER)))
    badge("roles/supervisor.webp", 160, lambda d, s: (
        d.rounded_rectangle((s * .28, s * .24, s * .72, s * .78), radius=8, fill=INDIGO),
        *(d.rectangle((s * .36, s * (.38 + i * .12), s * .64, s * (.42 + i * .12)), fill=LAVENDER) for i in range(3))))
    badge("roles/compliance.webp", 160, lambda d, s: (
        d.polygon([(s * .5, s * .2), (s * .76, s * .3), (s * .72, s * .62), (s * .5, s * .8),
                   (s * .28, s * .62), (s * .24, s * .3)], fill=INDIGO),))


def simple(rel: str, w: int, h: int, draw) -> None:
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    draw(ImageDraw.Draw(img), w, h)
    save(img, rel)


def others() -> None:
    simple("copilot-mascot.webp", 320, 320, lambda d, w, h: (
        d.rounded_rectangle((60, 80, 260, 240), radius=48, fill=VIOLET),
        d.ellipse((110, 135, 140, 165), fill=WHITE), d.ellipse((180, 135, 210, 165), fill=WHITE),
        d.arc((130, 170, 190, 210), 20, 160, fill=WHITE, width=6), d.line((160, 80, 160, 45), fill=VIOLET, width=8),
        d.ellipse((148, 30, 172, 54), fill=SAFFRON)))
    simple("passport-booklet.webp", 360, 440, lambda d, w, h: (
        d.rounded_rectangle((40, 20, 320, 420), radius=18, fill=INDIGO),
        d.arc((110, 90, 250, 230), 180, 360, fill=SAFFRON, width=10),
        d.rectangle((130, 260, 230, 360), fill=WHITE),
        *(d.rectangle((140 + (i % 4) * 22, 270 + (i // 4) * 22, 154 + (i % 4) * 22, 284 + (i // 4) * 22), fill=INK)
          for i in range(16) if (i * 7) % 3)))
    simple("shield-check.webp", 320, 320, lambda d, w, h: (
        d.polygon([(160, 30), (270, 70), (256, 190), (160, 290), (64, 190), (50, 70)], fill=VIOLET),
        d.line((110, 160, 150, 200, 220, 120), fill=WHITE, width=18, joint="curve")))
    simple("stairs-improve.webp", 360, 300, lambda d, w, h: (
        *(d.rectangle((30 + i * 70, 240 - i * 50, 100 + i * 70, 290), fill=MIST if i < 4 else SAFFRON) for i in range(5)),
        d.line((330, 40, 330, 0), fill=SAFFRON_DEEP, width=4), d.polygon([(330, 0), (356, 10), (330, 20)], fill=SAFFRON)))
    def india(d, w, h):
        outline = [(240, 20), (300, 60), (330, 140), (420, 190), (380, 250), (330, 300), (300, 400),
                   (250, 500), (210, 420), (160, 330), (90, 260), (60, 190), (120, 150), (170, 80)]
        d.polygon(outline, fill=LAVENDER, outline=VIOLET)
        nodes = [(240, 90), (200, 170), (300, 180), (150, 240), (260, 260), (230, 360), (330, 240)]
        for a in nodes:
            for b in nodes:
                if a < b and abs(a[0] - b[0]) + abs(a[1] - b[1]) < 150:
                    d.line((*a, *b), fill=MIST, width=2)
        for x, y in nodes:
            d.ellipse((x - 9, y - 9, x + 9, y + 9), fill=SAFFRON)
    simple("india-nodes.webp", 480, 520, india)
    for name, glyph in (("no-data", "box"), ("no-results", "lens"), ("offline", "cloud"), ("error", "alert")):
        def draw(d, w, h, glyph=glyph):
            d.ellipse((90, 40, 230, 180), fill=LAVENDER)
            if glyph == "box":
                d.rectangle((125, 85, 195, 145), outline=VIOLET, width=6)
            elif glyph == "lens":
                d.ellipse((120, 75, 180, 135), outline=VIOLET, width=8)
                d.line((172, 128, 200, 156), fill=VIOLET, width=10)
            elif glyph == "cloud":
                d.ellipse((115, 95, 165, 140), fill=VIOLET)
                d.ellipse((145, 80, 205, 140), fill=VIOLET)
                d.line((120, 160, 200, 80), fill=SAFFRON, width=8)
            else:
                d.polygon([(160, 70), (210, 150), (110, 150)], fill=SAFFRON)
                d.rectangle((156, 95, 164, 128), fill=INK)
            d.rounded_rectangle((70, 200, 250, 212), radius=6, fill=MIST)
        simple(f"empty/{name}.webp", 320, 240, draw)


if __name__ == "__main__":
    sky()
    skyline(MIST, "hero/skyline.webp")
    skyline((52, 58, 110), "skyline-night.webp")
    kirana()
    shopkeeper()
    roles()
    others()
