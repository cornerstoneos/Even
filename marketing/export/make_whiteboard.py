# Whiteboard explainer builder (house style, founder 2026-11-30): hand-drawn look,
# things get drawn on screen one at a time (text writes on, arrows grow, a red
# circle lands on the key number, counters tick up), then the real app screen.
# A piece is a short JSON script; this renders it to a vertical 1080x1920 mp4.
# Usage: python3 make_whiteboard.py <script.json> <out.mp4>
import json, math, os, random, subprocess, sys, tempfile
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
W, H, FPS = 1080, 1920, 30
INK, RED, GOLD, BG, MUTED = (25, 25, 25), (214, 40, 40), (214, 150, 0), (250, 249, 245), (120, 120, 120)
HAND = os.path.join(HERE, 'fonts', 'PatrickHand-Regular.ttf')
font = lambda s: ImageFont.truetype(HAND, s)
COL = {'ink': INK, 'red': RED, 'gold': GOLD, 'muted': MUTED}

def wobble(pts, amt=2.2, seed=0):
    r = random.Random(seed)
    return [(x + r.uniform(-amt, amt), y + r.uniform(-amt, amt)) for x, y in pts]

def partial(pts, t):
    # first fraction t of a polyline, by length
    if t >= 1: return pts
    seg = [math.dist(a, b) for a, b in zip(pts, pts[1:])]; total = sum(seg) or 1; want = total * t; out = [pts[0]]
    for (a, b), L in zip(zip(pts, pts[1:]), seg):
        if want <= L:
            f = want / L if L else 0; out.append((a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f)); return out
        out.append(b); want -= L
    return out

def ease(t): t = max(0, min(1, t)); return 1 - (1 - t) ** 3

class El:
    def __init__(s, d): s.d = d; s.start = 0; s.dur = d.get('dur', 0.7)
    def draw(s, im, dr, t):
        d = s.d; k = ease((t - s.start) / s.dur) if t >= s.start else -1
        if k < 0: return
        c = COL.get(d.get('color', 'ink'), INK); typ = d['type']
        if typ == 'text':
            f = font(d.get('size', 90)); txt = d['text']
            w = dr.textlength(txt, font=f); x = d.get('x', (W - w) / 2) if d.get('x') != 'center' else (W - w) / 2
            layer = Image.new('L', (W, H), 0); ImageDraw.Draw(layer).text((x, d['y']), txt, font=f, fill=255)
            mask = Image.new('L', (W, H), 0); ImageDraw.Draw(mask).rectangle((0, 0, x + w * k + 2, H), fill=255)
            from PIL import ImageChops
            im.paste(Image.new('RGB', (W, H), c), (0, 0), ImageChops.multiply(layer, mask))
        elif typ == 'arrow':
            (x1, y1), (x2, y2) = d['from'], d['to']; n = 24
            pts = wobble([(x1 + (x2 - x1) * i / n, y1 + (y2 - y1) * i / n) for i in range(n + 1)], 1.5, int(x1 + y1))
            p = partial(pts, k); dr.line(p, fill=c, width=d.get('w', 9), joint='curve')
            if k >= 0.98:
                a = math.atan2(y2 - y1, x2 - x1); L = 38
                for s2 in (2.6, -2.6):
                    dr.line([(x2, y2), (x2 + L * math.cos(a + s2), y2 + L * math.sin(a + s2))], fill=c, width=d.get('w', 9))
        elif typ == 'circle':
            cx, cy, rx, ry = d['cx'], d['cy'], d['rx'], d.get('ry', d['rx']); n = 60
            pts = wobble([(cx + rx * math.cos(-1.9 + 2 * math.pi * 1.08 * i / n), cy + ry * math.sin(-1.9 + 2 * math.pi * 1.08 * i / n)) for i in range(n + 1)], 3, int(cx))
            dr.line(partial(pts, k), fill=c, width=d.get('w', 10), joint='curve')
        elif typ == 'underline':
            x1, x2, y = d['x1'], d['x2'], d['y']; n = 20
            dr.line(partial(wobble([(x1 + (x2 - x1) * i / n, y + 4 * math.sin(i / 3)) for i in range(n + 1)], 1.5, int(y)), k), fill=c, width=d.get('w', 8))
        elif typ == 'clock':
            cx, cy, r = d['cx'], d['cy'], d['r']; n = 50
            pts = wobble([(cx + r * math.cos(2 * math.pi * i / n), cy + r * math.sin(2 * math.pi * i / n)) for i in range(n + 1)], 2.5, 7)
            dr.line(partial(pts, min(1, k * 1.3)), fill=c, width=9, joint='curve')
            if k > 0.7:
                dr.line([(cx, cy), (cx, cy - r * 0.62)], fill=c, width=9); dr.line([(cx, cy), (cx + r * 0.45, cy + r * 0.1)], fill=c, width=9)
        elif typ == 'bar':
            x, base, bw, h = d['x'], d['base'], d['bw'], d['h'] * k
            dr.line(wobble([(x, base), (x, base - h), (x + bw, base - h), (x + bw, base)], 1.5, int(x)), fill=c, width=8, joint='curve')
        elif typ == 'counter':
            v = d['from'] + (d['to'] - d['from']) * k; txt = d['fmt'].format(round(v))
            f = font(d.get('size', 110)); w = dr.textlength(txt, font=f); x = d.get('x', (W - w) / 2)
            dr.text((x, d['y']), txt, font=f, fill=c)
        elif typ == 'image':
            img = Image.open(os.path.join(HERE, d['src']) if not os.path.isabs(d['src']) else d['src']).convert('RGB')
            if d.get('crop'): img = img.crop(tuple(d['crop']))
            bw = d.get('w', 760); img = img.resize((bw, int(img.height * bw / img.width)), Image.LANCZOS)
            if d.get('maxh') and img.height > d['maxh']: img = img.crop((0, 0, bw, d['maxh']))
            fr = Image.new('RGB', (img.width + 12, img.height + 12), INK); fr.paste(img, (6, 6))
            m = Image.new('L', fr.size, int(255 * k)); im.paste(fr, ((W - fr.width) // 2, d['y']), m)

def render(script, out):
    tmp = tempfile.mkdtemp(); fi = 0
    for scene in script['scenes']:
        els, t = [], 0.3
        for d in scene['els']:
            e = El(d); e.start = t + d.get('delay', 0); t = e.start + e.dur + d.get('gap', 0.25); els.append(e)
        total = t + scene.get('hold', 1.6)
        for i in range(int(total * FPS)):
            im = Image.new('RGB', (W, H), BG); dr = ImageDraw.Draw(im)
            lg = Image.open(os.path.join(HERE, '..', '..', 'assets', 'logo-hero.png')).convert('RGBA').resize((70, 70)); im.paste(lg, (60, 60), lg)
            dr.text((145, 66), 'even.', font=font(54), fill=INK)
            for e in els: e.draw(im, dr, i / FPS)
            im.save(f'{tmp}/f{fi:05d}.png'); fi += 1
    subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-framerate', str(FPS), '-i', f'{tmp}/f%05d.png', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', out], check=True)
    return fi / FPS

if __name__ == '__main__':
    print(round(render(json.load(open(sys.argv[1])), sys.argv[2]), 1), 's')
