#!/usr/bin/env python3
"""生成「弯心 APEX」App 图标（PWA / 桌面图标）
图形：一条山路 S 弯 + 两道计时门 + 弯心上的红点
"""
import math
from PIL import Image, ImageDraw, ImageFilter

S = 2048          # 超采样画布
OUT = 512         # 输出尺寸
BG1 = (16, 26, 38)
BG2 = (7, 11, 16)
ROAD = (53, 224, 138)
GATE = (232, 242, 236)
APEX = (255, 107, 87)


def quad(p0, p1, p2, t):
    u = 1 - t
    return (u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0],
            u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1])


def norm(v):
    l = math.hypot(*v) or 1
    return (v[0] / l, v[1] / l)


def rot(pt, deg, cx=1024, cy=1024):
    a = math.radians(deg)
    x, y = pt[0] - cx, pt[1] - cy
    return (cx + x * math.cos(a) - y * math.sin(a),
            cy + x * math.sin(a) + y * math.cos(a))


def hairpin():
    """发卡弯：右侧上去 → 顶部 180° 回头 → 左侧下来，整体斜过来"""
    C = (1040.0, 610.0)
    r = 215.0
    right_foot = (1410.0, 1880.0)
    left_foot = (700.0, 1830.0)
    pts = [right_foot]
    # 右腿（从地面到弧线起点）
    for i in range(1, 26):
        t = i / 26
        pts.append((right_foot[0] + (C[0] + r - right_foot[0]) * t,
                    right_foot[1] + (C[1] - right_foot[1]) * t))
    # 顶部 180° 回头（角度 0 → -180，经过 -90 的顶部）
    for i in range(0, 65):
        ang = math.radians(-180 * i / 64)
        pts.append((C[0] + r * math.cos(ang), C[1] + r * math.sin(ang)))
    # 左腿
    for i in range(1, 27):
        t = i / 26
        pts.append((C[0] - r + (left_foot[0] - (C[0] - r)) * t,
                    C[1] + (left_foot[1] - C[1]) * t))
    tilt = -18
    pts = [rot(p, tilt) for p in pts]
    dot = rot((C[0], C[1] - r), tilt)
    # 按包围盒居中并缩放到统一高度，保证留白均衡
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    w = max(xs) - min(xs)
    h = max(ys) - min(ys)
    target_h = 1560.0
    k = target_h / h
    mx = (max(xs) + min(xs)) / 2
    my = (max(ys) + min(ys)) / 2
    pts = [((x - mx) * k + 1024, (y - my) * k + 1024) for x, y in pts]
    dot = ((dot[0] - mx) * k + 1024, (dot[1] - my) * k + 1024)
    return pts, dot


def curve_points(n=160):
    return hairpin()[0]


def apex_point():
    return hairpin()[1]


def draw_icon(size, pad_ratio=0.0, rounded=True):
    img = Image.new('RGBA', (S, S), (0, 0, 0, 0))

    # 背景：圆角矩形 + 竖向渐变
    grad = Image.new('RGBA', (S, S), (0, 0, 0, 255))
    gd = ImageDraw.Draw(grad)
    for y in range(S):
        k = y / S
        c = tuple(int(BG1[i] + (BG2[i] - BG1[i]) * k) for i in range(3))
        gd.line([(0, y), (S, y)], fill=c + (255,))
    mask = Image.new('L', (S, S), 0)
    md = ImageDraw.Draw(mask)
    if rounded:
        md.rounded_rectangle([0, 0, S - 1, S - 1], radius=int(S * 0.235), fill=255)
    else:
        md.rectangle([0, 0, S - 1, S - 1], fill=255)
    img.paste(grad, (0, 0), mask)

    layer = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    pts = curve_points()

    # 路面：先画一层模糊的绿光，再画实线
    glow = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    gdl = ImageDraw.Draw(glow)
    gdl.line(pts, fill=ROAD + (110,), width=150, joint='curve')
    for p in (pts[0], pts[-1]):
        gdl.ellipse([p[0] - 75, p[1] - 75, p[0] + 75, p[1] + 75], fill=ROAD + (110,))
    glow = glow.filter(ImageFilter.GaussianBlur(46))
    layer.alpha_composite(glow)

    d = ImageDraw.Draw(layer)
    d.line(pts, fill=ROAD + (255,), width=104, joint='curve')
    for p in (pts[0], pts[-1]):
        d.ellipse([p[0] - 52, p[1] - 52, p[0] + 52, p[1] + 52], fill=ROAD + (255,))

    # 两道计时门（垂直于路面）
    def gate(i, w=225, thick=36):
        x, y = pts[i]
        x2, y2 = pts[min(i + 2, len(pts) - 1)]
        ang = math.atan2(y2 - y, x2 - x) + math.pi / 2
        dx, dy = math.cos(ang) * w / 2, math.sin(ang) * w / 2
        d.line([(x - dx, y - dy), (x + dx, y + dy)], fill=GATE + (255,), width=thick)
        for px, py in ((x - dx, y - dy), (x + dx, y + dy)):
            d.ellipse([px - thick / 2, py - thick / 2, px + thick / 2, py + thick / 2], fill=GATE + (255,))

    gate(2)
    gate(len(pts) - 3)

    # 弯心红点
    cx, cy = apex_point()
    r = 62
    d.ellipse([cx - r - 14, cy - r - 14, cx + r + 14, cy + r + 14], fill=(10, 14, 20, 230))
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=APEX + (255,))

    img.alpha_composite(layer)

    if pad_ratio:                     # maskable：整体缩进，留安全区
        canvas = Image.new('RGBA', (S, S), (0, 0, 0, 0))
        size2 = int(S * (1 - pad_ratio * 2))
        small = img.resize((size2, size2), Image.LANCZOS)
        canvas.alpha_composite(small, ((S - size2) // 2, (S - size2) // 2))
        img = canvas

    return img.resize((size, size), Image.LANCZOS)


if __name__ == '__main__':
    base = __file__.rsplit('/tools/', 1)[0]
    draw_icon(512).save(base + '/icons/icon-512.png')
    draw_icon(192).save(base + '/icons/icon-192.png')
    # maskable：满底 + 内容缩到 78%
    m = draw_icon(512, pad_ratio=0.11, rounded=False)
    m.save(base + '/icons/icon-maskable-512.png')
    # 顶栏小标志（透明背景）
    print('icons written')
