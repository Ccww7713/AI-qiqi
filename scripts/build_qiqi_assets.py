from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageOps
import numpy as np
import math

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / '.tmp' / 'qiqi-src'
TMP = ROOT / '.tmp' / 'qiqi-assets'
DOCS = ROOT / 'docs'
TMP.mkdir(parents=True, exist_ok=True)
DOCS.mkdir(parents=True, exist_ok=True)

FONT = 'C:/Windows/Fonts/msyh.ttc'
FONT_BOLD = 'C:/Windows/Fonts/msyhbd.ttc'
FONT_SYM = 'C:/Windows/Fonts/seguisym.ttf'


def is_whitish(pixel, threshold=225, spread=36):
    r, g, b = pixel[:3]
    return min(r, g, b) >= threshold and (max(r, g, b) - min(r, g, b)) <= spread


def cutout(path, name):
    rgb = Image.open(path).convert('RGB')
    w, h = rgb.size
    work = rgb.copy()
    fill = (255, 0, 255)
    seeds = []
    step = 10
    for x in range(0, w, step):
        seeds.append((x, 0))
        seeds.append((x, h - 1))
    for y in range(0, h, step):
        seeds.append((0, y))
        seeds.append((w - 1, y))
    for point in seeds:
        try:
            if is_whitish(work.getpixel(point)):
                ImageDraw.floodfill(work, point, fill, thresh=80)
        except Exception:
            pass
    arr = np.asarray(work).astype(np.int16)
    magenta = (arr[:, :, 0] > 243) & (arr[:, :, 1] < 14) & (arr[:, :, 2] > 243)
    alpha = np.where(magenta, 0, 255).astype(np.uint8)
    alpha_img = Image.fromarray(alpha, 'L')
    # Erode two pixels, then feather. This removes the white paper fringe.
    alpha_img = alpha_img.filter(ImageFilter.MinFilter(5)).filter(ImageFilter.GaussianBlur(0.75))
    # Un-blend the remaining semi-transparent edge pixels from white.
    a = np.asarray(alpha_img).astype(np.float32) / 255.0
    src = np.asarray(rgb).astype(np.float32)
    safe = np.maximum(a, 0.04)[..., None]
    fg = (src - (1.0 - a[..., None]) * 255.0) / safe
    fg = np.clip(fg, 0, 255).astype(np.uint8)
    rgba = Image.fromarray(fg, 'RGB').convert('RGBA')
    rgba.putalpha(alpha_img)
    bbox = rgba.getbbox()
    if bbox:
        rgba = rgba.crop((max(0, bbox[0] - 20), max(0, bbox[1] - 20),
                          min(w, bbox[2] + 20), min(h, bbox[3] + 20)))
    max_edge = 960
    scale = min(1.0, max_edge / max(rgba.width, rgba.height))
    if scale < 1:
        rgba = rgba.resize((max(1, round(rgba.width * scale)), max(1, round(rgba.height * scale))), Image.Resampling.LANCZOS)
    out = TMP / (name + '.png')
    rgba.save(out)
    print('CUTOUT', name, rgba.size, out)
    return rgba


def fit_rgba(im, max_w, max_h):
    ratio = min(max_w / im.width, max_h / im.height)
    return im.resize((max(1, round(im.width * ratio)), max(1, round(im.height * ratio))), Image.Resampling.LANCZOS)


def prepare_scene(path, name):
    im = Image.open(path).convert('RGB')
    w, h = im.size
    # Seedream puts a small AI watermark at bottom-right. Cropping 10% keeps 16:9.
    im = im.crop((0, 0, int(w * 0.90), int(h * 0.90)))
    im = ImageOps.fit(im, (1600, 900), Image.Resampling.LANCZOS, centering=(0.48, 0.46))
    out = DOCS / (name + '.jpg')
    im.save(out, quality=92, subsampling=1)
    print('SCENE', name, out)
    return im


def draw_soft_shadow(canvas, center_x, ground_y, width, height):
    layer = Image.new('RGBA', canvas.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    d.ellipse((center_x - width // 2, ground_y - height // 2,
               center_x + width // 2, ground_y + height // 2),
              fill=(30, 60, 55, 60))
    layer = layer.filter(ImageFilter.GaussianBlur(10))
    canvas.alpha_composite(layer)


def compose_character(bg, char, ground=680, max_h=470, bob=0):
    canvas = bg.convert('RGBA').copy()
    char = fit_rgba(char, 560, max_h)
    x = (canvas.width - char.width) // 2
    y = ground - char.height + bob
    draw_soft_shadow(canvas, canvas.width // 2, ground - 8, int(char.width * 0.62), 32)
    canvas.alpha_composite(char, (x, y))
    return canvas


def caption_pill(draw, box, text, font, fill, text_fill):
    draw.rounded_rectangle(box, radius=24, fill=fill)
    bbox = draw.textbbox((0, 0), text, font=font)
    tw = bbox[2] - bbox[0]
    th = bbox[3] - bbox[1]
    draw.text(((box[0] + box[2] - tw) / 2, (box[1] + box[3] - th) / 2 - 2), text, font=font, fill=text_fill)


def ui_preview(scene, char, caption, out_name, night=False):
    bg = scene.resize((1600, 900), Image.Resampling.LANCZOS).convert('RGBA')
    char = fit_rgba(char, 500, 500)
    x = (bg.width - char.width) // 2
    y = 735 - char.height
    draw_soft_shadow(bg, bg.width // 2, 735, int(char.width * 0.58), 34)
    bg.alpha_composite(char, (x, y))
    overlay = Image.new('RGBA', bg.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(overlay)
    # Very light top bar only as a visual direction hint, not the final app.
    d.rectangle((0, 0, 1600, 82), fill=(0, 0, 0, 28 if night else 12))
    f_small = ImageFont.truetype(FONT, 22)
    f_clock = ImageFont.truetype(FONT_BOLD, 34)
    f_caption = ImageFont.truetype(FONT, 38)
    d.text((44, 26), '奇奇', font=f_small, fill=(210, 228, 242, 220) if night else (30, 75, 70, 225))
    d.text((1490, 20), '20:42', font=f_clock, fill=(210, 228, 242, 220) if night else (30, 75, 70, 225), anchor='ra')
    # Soft readable caption plate.
    if night:
        plate = (370, 760, 1230, 846)
        pill_fill = (8, 20, 35, 190)
        text_fill = (208, 224, 240, 235)
    else:
        plate = (370, 760, 1230, 846)
        pill_fill = (255, 252, 238, 218)
        text_fill = (28, 70, 64, 235)
    d.rounded_rectangle(plate, radius=28, fill=pill_fill)
    caption_pill(d, plate, caption, f_caption, pill_fill, text_fill)
    bg.alpha_composite(overlay)
    out = DOCS / (out_name + '.jpg')
    bg.convert('RGB').save(out, quality=92, subsampling=1)
    print('UI', out_name, out)


def thought_bubble(canvas, cx, cy, progress):
    layer = Image.new('RGBA', canvas.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    # Cloudy thought bubble.
    circles = [(cx, cy, 48), (cx + 46, cy - 12, 38), (cx + 78, cy + 4, 30), (cx + 24, cy + 30, 26)]
    for x, y, r in circles:
        d.ellipse((x - r, y - r, x + r, y + r), fill=(255, 253, 242, 240), outline=(45, 95, 86, 230), width=3)
    # Three moving dots.
    for i in range(3):
        alpha = 205 + int(50 * (0.5 + 0.5 * math.sin(progress * 6.0 - i * 1.2)))
        rr = 10
        d.ellipse((cx + 12 + i * 25 - rr, cy + 17 - rr, cx + 12 + i * 25 + rr, cy + 17 + rr), fill=(47, 101, 92, alpha))
    canvas.alpha_composite(layer)


def zzz(canvas, progress):
    layer = Image.new('RGBA', canvas.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    font = ImageFont.truetype(FONT_BOLD, 40)
    for i in range(3):
        y = 185 - i * 32 - int(16 * (0.5 + 0.5 * math.sin(progress * 2.2 - i * 0.8)))
        alpha = 205 + int(45 * (0.5 + 0.5 * math.sin(progress * 2.2 - i * 0.8)))
        d.text((515 + i * 22, y), 'Z', font=font, fill=(46, 97, 88, alpha), stroke_width=2, stroke_fill=(255, 253, 238, min(255, alpha + 25)))
    canvas.alpha_composite(layer)


def music_notes(canvas, progress):
    layer = Image.new('RGBA', canvas.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    font = ImageFont.truetype(FONT_SYM, 44)
    positions = [(500, 320), (555, 270), (475, 250), (570, 350), (460, 340)]
    for i, (x, y) in enumerate(positions):
        yy = y - int(24 * (0.5 + 0.5 * math.sin(progress * 2.8 + i)))
        alpha = 120 + int(110 * (0.5 + 0.5 * math.sin(progress * 2.8 + i * 1.2)))
        d.text((x, yy), '♪', font=font, fill=(63, 142, 127, alpha), stroke_width=1, stroke_fill=(255, 255, 245, max(0, alpha - 60)))
    canvas.alpha_composite(layer)


def state_label(canvas, text):
    layer = Image.new('RGBA', canvas.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    font = ImageFont.truetype(FONT, 22)
    box = (36, 34, 36 + 96, 34 + 40)
    d.rounded_rectangle(box, radius=20, fill=(9, 26, 38, 105))
    d.text((box[0] + 18, box[1] + 10), text, font=font, fill=(226, 239, 248, 220))
    canvas.alpha_composite(layer)


def build_gif(base, closed, think, sleep, day_scene):
    W, H = 720, 540
    bg = ImageOps.fit(day_scene.convert('RGB'), (W, H), Image.Resampling.LANCZOS, centering=(0.5, 0.5)).convert('RGBA')
    # Soften the very bright sun a little behind the character.
    vignette = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    vd = ImageDraw.Draw(vignette)
    vd.ellipse((-160, -140, W + 160, H + 140), fill=(255, 250, 228, 26))
    bg.alpha_composite(vignette)

    frames = []
    total = 64
    for i in range(total):
        t = i / 8.0
        frame = bg.copy()
        if i < 8:
            frame = compose_character(frame, base, ground=495, max_h=330, bob=int(3 * math.sin(t * 2.0)))
            state_label(frame, '你好呀')
        elif i < 24:
            mouth = base if (i // 3) % 2 == 0 else closed
            frame = compose_character(frame, mouth, ground=495, max_h=330, bob=int(3 * math.sin(t * 4.0)))
            state_label(frame, '说话')
        elif i < 36:
            frame = compose_character(frame, think, ground=495, max_h=330)
            thought_bubble(frame, 548, 132, (i - 24) / 8.0)
            state_label(frame, '思考')
        elif i < 48:
            frame = compose_character(frame, sleep, ground=500, max_h=275)
            zzz(frame, (i - 36) / 8.0)
            state_label(frame, '睡觉')
        elif i < 60:
            mouth = base if (i // 3) % 2 == 0 else closed
            frame = compose_character(frame, mouth, ground=495, max_h=330, bob=int(2 * math.sin(t * 3.0)))
            music_notes(frame, (i - 48) / 8.0)
            state_label(frame, '唱歌')
        else:
            frame = compose_character(frame, base, ground=495, max_h=330, bob=int(2 * math.sin(t * 2.0)))
            state_label(frame, '我在')
        frame = frame.resize((640, 480), Image.Resampling.LANCZOS)
        frames.append(frame.convert('RGB').quantize(colors=48, method=Image.Quantize.FASTOCTREE))
    out = DOCS / 'qiqi-animation-preview.gif'
    frames[0].save(out, save_all=True, append_images=frames[1:], duration=125, loop=0, optimize=True, disposal=2)
    print('GIF', out, out.stat().st_size)


def main():
    ref = Image.open(ROOT / '.tmp' / 'qiqi-ref.jpg')
    print('REF', ref.size)
    base = cutout(ROOT / '.tmp' / 'qiqi-ref.jpg', 'base')
    closed = cutout(SRC / 'closed.png', 'mouth-closed')
    think = cutout(SRC / 'think.png', 'think')
    sleep = cutout(SRC / 'sleep.png', 'sleep')

    day = prepare_scene(SRC / 'day.png', 'scene-day-preview')
    night = prepare_scene(SRC / 'night.png', 'scene-night-preview')

    # Contact sheet for checking white-background removal.
    cw, ch = 480, 480
    sheet = Image.new('RGBA', (cw * 4, ch + 50), (238, 241, 235, 255))
    for idx, (label, im) in enumerate([('站立/开嘴', base), ('闭嘴', closed), ('思考', think), ('躺睡', sleep)]):
        preview = fit_rgba(im, cw - 40, ch - 60)
        px = idx * cw + (cw - preview.width) // 2
        py = 20 + (ch - 40 - preview.height) // 2
        # checkerboard
        check = Image.new('RGBA', (cw, ch), (255, 255, 255, 255))
        cd = ImageDraw.Draw(check)
        for yy in range(0, ch, 24):
            for xx in range(0, cw, 24):
                if (xx // 24 + yy // 24) % 2 == 0:
                    cd.rectangle((xx, yy, xx + 23, yy + 23), fill=(225, 232, 227, 255))
        check.alpha_composite(preview, (px - idx * cw, py))
        sheet.alpha_composite(check, (idx * cw, 0))
        d = ImageDraw.Draw(sheet)
        f = ImageFont.truetype(FONT, 22)
        d.text((idx * cw + 24, ch + 12), label, font=f, fill=(34, 70, 63, 255))
    sheet.convert('RGB').save(TMP / 'cutouts-contact.png')
    print('CONTACT', TMP / 'cutouts-contact.png')

    ui_preview(day, base, '今天想去森林里听故事吗？', 'ui-day-preview', night=False)
    ui_preview(night, base, '晚安，奇奇陪你。', 'ui-night-preview', night=True)
    build_gif(base, closed, think, sleep, day)


if __name__ == '__main__':
    main()
