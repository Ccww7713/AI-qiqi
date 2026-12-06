"""Build the Qiqi avatar layers from the source art in .tmp/qiqi-assets.

Sources (kept out of git):
  base.png           standing / mouth open, cut from the reference art
  closed-v2-src.png  the same art re-rendered with a closed mouth (Seedream edit)
  think.png          hand on chin
  sleep.png          lying asleep

The closed-mouth frame is a fresh render, so it is aligned onto the base
geometry and then only its mouth region is composited back onto the base.
That way the "talking" toggle never shifts the body, the eyes or the outline.

Output: assets/qiqi/{base,base-closed,think,sleep}.webp on a shared 1000x1000
canvas anchored by each frame's alpha box (bottom-centre = ground line).
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / '.tmp' / 'qiqi-assets'
OUT = ROOT / 'assets' / 'qiqi'
CANVAS = (1000, 1000)
GROUND = 991          # base frame keeps 9px of padding under the feet
CENTER = 500
SLEEP_SCALE = 0.86    # lying pose reads better slightly smaller


def alpha_bbox(im):
    return im.getchannel('A').getbbox()


def cutout(rgb, threshold=225, spread=36):
    """Flood-fill the flat backdrop away, then de-fringe the edge."""
    work = rgb.copy()
    w, h = work.size
    fill = (255, 0, 255)

    def whitish(px):
        r, g, b = px[:3]
        return min(r, g, b) >= threshold and (max(r, g, b) - min(r, g, b)) <= spread

    for x in range(0, w, 10):
        for y in (0, h - 1):
            if whitish(work.getpixel((x, y))):
                ImageDraw.floodfill(work, (x, y), fill, thresh=80)
    for y in range(0, h, 10):
        for x in (0, w - 1):
            if whitish(work.getpixel((x, y))):
                ImageDraw.floodfill(work, (x, y), fill, thresh=80)

    arr = np.asarray(work).astype(np.int16)
    magenta = (arr[:, :, 0] > 243) & (arr[:, :, 1] < 14) & (arr[:, :, 2] > 243)
    alpha = Image.fromarray(np.where(magenta, 0, 255).astype(np.uint8), 'L')
    alpha = alpha.filter(ImageFilter.MinFilter(5)).filter(ImageFilter.GaussianBlur(0.75))
    a = np.asarray(alpha).astype(np.float32) / 255.0
    src = np.asarray(rgb).astype(np.float32)
    fg = np.clip((src - (1.0 - a[..., None]) * 255.0) / np.maximum(a, 0.04)[..., None], 0, 255)
    out = Image.fromarray(fg.astype(np.uint8)).convert('RGBA')
    out.putalpha(alpha)
    box = out.getbbox()
    return out.crop((max(0, box[0] - 20), max(0, box[1] - 20), min(w, box[2] + 20), min(h, box[3] + 20)))


def align_to_base(frame, base):
    """Map the edited frame's character box onto the base character box."""
    bb = alpha_bbox(base)
    fb = alpha_bbox(frame)
    cropped = frame.crop(fb).resize((bb[2] - bb[0], bb[3] - bb[1]), Image.Resampling.LANCZOS)
    aligned = Image.new('RGBA', base.size, (0, 0, 0, 0))
    aligned.alpha_composite(cropped, (bb[0], bb[1]))
    return aligned


def close_mouth(base, closed):
    """Paste the closed mouth back onto the untouched base body."""
    rgb = np.asarray(base.convert('RGB')).astype(np.int16)
    r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]
    window = np.zeros(rgb.shape[:2], bool)
    window[320:520, 250:480] = True
    cavity = window & (r > 55) & (r - g > 25) & (b < 110) & (g < 90)
    ys, xs = np.where(cavity)
    if not len(xs):
        raise RuntimeError('mouth cavity not found')
    cx, cy = (xs.min() + xs.max()) // 2, (ys.min() + ys.max()) // 2
    rx = (xs.max() - xs.min()) // 2 + 26
    ry = (ys.max() - ys.min()) // 2 + 22

    mask = Image.new('L', base.size, 0)
    ImageDraw.Draw(mask).ellipse((cx - rx, cy - ry, cx + rx, cy + ry), fill=255)
    mask = mask.filter(ImageFilter.GaussianBlur(11))

    # Match the skin tone on the ring just outside the patch, so the seam
    # disappears even if the render came back a touch cooler/warmer.
    ring = Image.new('L', base.size, 0)
    ImageDraw.Draw(ring).ellipse((cx - rx - 34, cy - ry - 34, cx + rx + 34, cy + ry + 34), fill=255)
    ring_mask = (np.asarray(ring, np.float32) > 128) & ~(np.asarray(mask, np.float32) > 2)
    src = np.asarray(closed.convert('RGB')).astype(np.float32)
    ref = np.asarray(base.convert('RGB')).astype(np.float32)
    delta = ref[ring_mask].mean(axis=0) - src[ring_mask].mean(axis=0)

    patch = Image.fromarray(np.clip(src + delta, 0, 255).astype(np.uint8)).convert('RGBA')
    patch.putalpha(mask)
    out = base.copy()
    out.alpha_composite(patch)
    print('mouth patch: cavity %dx%d, skin delta %s' % (rx * 2, ry * 2, delta.round(1)))
    return out


def place(frame, canvas, ground=GROUND, center=CENTER):
    box = alpha_bbox(frame)
    x = center - (box[0] + box[2]) // 2
    y = ground - box[3]
    canvas.alpha_composite(frame, (x, y))
    return x, y


def save_webp(im, name, quality=88):
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / (name + '.webp')
    im.save(path, 'WEBP', quality=quality, method=6, exact=True)
    print('  %-18s %4d KB' % (path.name, path.stat().st_size // 1024))


def main():
    base = Image.open(SRC / 'base.png').convert('RGBA')
    closed = align_to_base(cutout(Image.open(SRC / 'closed-v2-src.png').convert('RGB')), base)
    think = Image.open(SRC / 'think.png').convert('RGBA')
    sleep = Image.open(SRC / 'sleep.png').convert('RGBA')

    closed = close_mouth(base, closed)

    # Keep the upright poses on the same pixel scale.
    target_h = alpha_bbox(base)[3] - alpha_bbox(base)[1]
    tb = alpha_bbox(think)
    think = think.resize((round(think.width * target_h / (tb[3] - tb[1])),
                          round(think.height * target_h / (tb[3] - tb[1]))), Image.Resampling.LANCZOS)
    sleep = sleep.resize((round(sleep.width * SLEEP_SCALE), round(sleep.height * SLEEP_SCALE)),
                         Image.Resampling.LANCZOS)

    frames = {'base': base, 'base-closed': closed, 'think': think, 'sleep': sleep}
    built = {}
    for name, frame in frames.items():
        canvas = Image.new('RGBA', CANVAS, (0, 0, 0, 0))
        x, y = place(frame, canvas)
        built[name] = canvas
        print('%-12s src %-11s offset %d,%d' % (name, frame.size, x, y))
    for name, canvas in built.items():
        save_webp(canvas, name)

    size = 300
    sheet = Image.new('RGB', (size * 4 + 50, size + 34), (236, 241, 236))
    for i, canvas in enumerate(built.values()):
        tile = Image.new('RGBA', (size, size), (255, 255, 255, 255))
        for yy in range(0, size, 20):
            for xx in range(0, size, 20):
                if (xx // 20 + yy // 20) % 2 == 0:
                    tile.alpha_composite(Image.new('RGBA', (20, 20), (226, 233, 228, 255)), (xx, yy))
        tile.alpha_composite(canvas.resize((size, size), Image.Resampling.LANCZOS), (0, 0))
        sheet.paste(tile.convert('RGB'), (i * (size + 12) + 6, 6))
    sheet_path = SRC / '_canvas-preview.png'
    sheet.save(sheet_path)
    print('review sheet', sheet_path)


if __name__ == '__main__':
    main()
