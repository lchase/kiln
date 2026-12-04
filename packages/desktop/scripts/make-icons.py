# Regenerates assets/: macOS tray template images and the app icon (icon.png -> icon.icns via iconutil).
# Needs Pillow. Run from packages/desktop: python3 scripts/make-icons.py
import os, subprocess, shutil
from PIL import Image, ImageDraw

S = 8  # supersample


def kiln(size, fg, bg=None):
    """A kiln: dome-topped body with an arched door cut out."""
    n = size * S
    img = Image.new("RGBA", (n, n), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if bg:
        d.rounded_rectangle([0, 0, n - 1, n - 1], radius=int(n * 0.22), fill=bg)
        pad = 0.24
    else:
        pad = 0.08
    l, r = n * pad, n * (1 - pad)
    top, bot = n * pad, n * (1 - pad)
    w = r - l
    d.pieslice([l, top, r, top + w], 180, 360, fill=fg)  # dome
    d.rectangle([l, top + w / 2, r, bot], fill=fg)  # body
    # door: arch, cut back out
    dl, dr = l + w * 0.34, l + w * 0.66
    dt = top + w * 0.5
    cut = (0, 0, 0, 0) if not bg else bg
    d.pieslice([dl, dt, dr, dt + (dr - dl)], 180, 360, fill=cut)
    d.rectangle([dl, dt + (dr - dl) / 2, dr, bot], fill=cut)
    return img.resize((size, size), Image.LANCZOS)


here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
out = os.path.join(here, "assets")
os.makedirs(out, exist_ok=True)
kiln(22, (0, 0, 0, 255)).save(os.path.join(out, "trayTemplate.png"))
kiln(44, (0, 0, 0, 255)).save(os.path.join(out, "trayTemplate@2x.png"))
kiln(1024, (255, 255, 255, 255), (137, 100, 245, 255)).save(os.path.join(out, "icon.png"))

iconset = os.path.join(out, "icon.iconset")
os.makedirs(iconset, exist_ok=True)
big = Image.open(os.path.join(out, "icon.png"))
for base in (16, 32, 128, 256, 512):
    big.resize((base, base), Image.LANCZOS).save(os.path.join(iconset, f"icon_{base}x{base}.png"))
    big.resize((base * 2, base * 2), Image.LANCZOS).save(os.path.join(iconset, f"icon_{base}x{base}@2x.png"))
subprocess.run(["iconutil", "-c", "icns", iconset, "-o", os.path.join(out, "icon.icns")], check=True)
shutil.rmtree(iconset)
