"""生成演示用的「摄影作品」图片：纯程序化合成，无版权风险。"""
import os
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

W, H = 1600, 1067
OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "seed-img")
os.makedirs(OUT, exist_ok=True)
rng = np.random.default_rng(20261113)


def vgrad(h, w, stops):
    ys = np.linspace(0, 1, h)
    pos = np.array([s[0] for s in stops], float)
    cols = np.array([s[1] for s in stops], float)
    out = np.zeros((h, w, 3))
    for c in range(3):
        out[:, :, c] = np.interp(ys, pos, cols[:, c])[:, None]
    return out


def radial(arr, cx, cy, rx, ry, color, power=2.0):
    h, w, _ = arr.shape
    yy, xx = np.mgrid[0:h, 0:w]
    d = np.sqrt(((xx - cx) / rx) ** 2 + ((yy - cy) / ry) ** 2)
    m = np.clip(1 - d, 0, 1) ** power
    for c in range(3):
        arr[:, :, c] += m * color[c]
    return arr


def blur(arr, r):
    if arr.ndim == 2 or arr.shape[2] == 1:
        gray = np.clip(arr, 0, 255).astype(np.uint8)
        was_3d = arr.ndim == 3
        out = np.asarray(
            Image.fromarray(gray.squeeze(), mode="L").filter(ImageFilter.GaussianBlur(r)),
            dtype=float,
        )
        return out[:, :, None] if was_3d else out
    return np.asarray(
        Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(r)),
        dtype=float,
    )


def grain(arr, sigma=4.0):
    return arr + rng.normal(0, sigma, (arr.shape[0], arr.shape[1], 1))


def vignette(arr, k=0.45):
    h, w, _ = arr.shape
    yy, xx = np.mgrid[0:h, 0:w]
    d = np.sqrt(((xx - w / 2) / (w / 2)) ** 2 + ((yy - h / 2) / (h / 2)) ** 2)
    v = np.clip(1 - k * np.clip(d - 0.35, 0, None) ** 1.6, 0, 1)[:, :, None]
    return arr * v


def finish(arr, name, thumb=True, q=90):
    arr = grain(vignette(np.clip(arr, 0, 255)), 3.2)
    img = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))
    img = img.filter(ImageFilter.UnsharpMask(radius=2, percent=45, threshold=3))
    img.save(os.path.join(OUT, f"{name}.jpg"), quality=q, optimize=True, progressive=True)
    if thumb:
        t = img.copy()
        t.thumbnail((760, 760), Image.LANCZOS)
        t.save(os.path.join(OUT, f"{name}-t.jpg"), quality=82, optimize=True)
    return img


def ridges(base, layers, color0, color1, horizon=0.55, amp=0.09, seed=1):
    """层叠山脊 + 大气透视"""
    h, w, _ = base.shape
    r = np.random.default_rng(seed)
    for i in range(layers):
        t = i / max(1, layers - 1)
        y0 = horizon + t * 0.18
        phase = r.uniform(0, 6.28, 4)
        xs = np.linspace(0, 1, w)
        ridge = (
            0.55 * np.sin(xs * 6.1 + phase[0])
            + 0.28 * np.sin(xs * 13.7 + phase[1])
            + 0.13 * np.sin(xs * 31.3 + phase[2])
            + 0.04 * np.sin(xs * 71.0 + phase[3])
        ) * amp
        top = (y0 - ridge) * h
        yy = np.arange(h)[:, None]
        mask = (yy > top[None, :]).astype(float)
        mask = blur(mask[:, :, None].repeat(3, axis=2), 0.8)
        col = np.array(color0) * (1 - t) + np.array(color1) * t
        shade = 1 - 0.12 * r.uniform(0, 1)
        base = base * (1 - mask) + (col * shade) * mask
    return base


def scene_mountain():
    a = vgrad(H, W, [(0, (28, 44, 76)), (0.42, (128, 96, 86)), (0.55, (236, 158, 86)), (0.62, (252, 196, 122))])
    a = radial(a, W * 0.68, H * 0.56, W * 0.55, H * 0.55, (150, 90, 40), 3.0)
    a = radial(a, W * 0.68, H * 0.57, W * 0.06, W * 0.06, (255, 225, 180), 1.4)
    a = ridges(a, 3, (52, 56, 74), (16, 18, 26), horizon=0.52, amp=0.1, seed=3)
    # 前景雪线
    snow = blur(a, 12)
    return finish(a * 0.94 + snow * 0.06, "w-01")


def scene_longexposure():
    a = vgrad(H, W, [(0, (188, 190, 186)), (0.5, (150, 152, 150)), (0.52, (108, 112, 112)), (1, (58, 62, 64))])
    yy, xx = np.mgrid[0:H, 0:W]
    water = yy > H * 0.52
    streak = blur(rng.normal(0, 1, (H, W, 1)).repeat(3, axis=2) * 26, 6)
    streak = blur(streak, 0)
    a[water] += streak[water] * 0.9
    # 条带
    for i, y in enumerate(np.linspace(H * 0.53, H, 26)):
        l = np.sin(i * 0.9) * 8
        a[int(y) : int(y) + 3, :, :] += l
    # 黑礁石
    d = Image.fromarray(np.zeros((H, W), np.uint8))
    dr = ImageDraw.Draw(d)
    dr.polygon([(W * 0.12, H), (W * 0.2, H * 0.62), (W * 0.3, H * 0.7), (W * 0.34, H)], fill=255)
    dr.polygon([(W * 0.62, H), (W * 0.7, H * 0.66), (W * 0.86, H * 0.74), (W * 0.9, H)], fill=255)
    d = d.filter(ImageFilter.GaussianBlur(2))
    m = (np.asarray(d, float) / 255)[:, :, None]
    a = a * (1 - m) + np.array([26, 28, 30]) * m
    return finish(blur(a, 0.6), "w-02")


def scene_tokyo():
    a = vgrad(H, W, [(0, (8, 10, 16)), (0.42, (30, 28, 40)), (0.62, (72, 48, 40)), (1, (18, 14, 16))])
    yy, xx = np.mgrid[0:H, 0:W].astype(float)
    bokeh = np.zeros((H, W, 3))
    cols = [(255, 170, 80), (255, 210, 140), (90, 220, 220), (245, 90, 86), (255, 240, 220)]
    for _ in range(80):
        cx, cy = rng.uniform(-80, W + 80), rng.uniform(-40, H * 0.78)
        r = rng.uniform(14, 58)
        col = np.array(cols[rng.integers(0, len(cols))], float)
        d = np.sqrt((xx - cx) ** 2 + (yy - cy) ** 2)
        ring = np.exp(-(((d - r) / (r * 0.34)) ** 2)) * 0.55 + np.clip(1 - d / r, 0, 1) ** 0.8 * 0.65
        bokeh += ring[:, :, None] * col * rng.uniform(0.16, 0.46)
    bokeh *= np.clip((H * 0.8 - yy) / (H * 0.35), 0, 1)[:, :, None]
    a += blur(bokeh, 6)
    # 霓虹灯柱
    d = Image.new("L", (W, H), 0)
    dr = ImageDraw.Draw(d)
    for _ in range(8):
        x = rng.uniform(0, W)
        wd = rng.uniform(6, 20)
        dr.rectangle([x, rng.uniform(H * 0.08, H * 0.5), x + wd, H * rng.uniform(0.55, 0.82)], fill=255)
    m = blur(np.asarray(d, float)[:, :, None].repeat(3, axis=2), 14) / 255
    a += m * np.array([86, 38, 46])
    # 雨丝
    rn = Image.new("L", (W, H), 0)
    dr = ImageDraw.Draw(rn)
    for _ in range(900):
        x, y = rng.uniform(0, W), rng.uniform(0, H)
        dr.line([(x, y), (x - 3, y + rng.uniform(18, 60))], fill=int(rng.uniform(15, 60)), width=1)
    a += blur(np.asarray(rn, float)[:, :, None].repeat(3, axis=2), 0.5) * np.array([0.30, 0.34, 0.44])
    # 湿地面倒影（柔和过渡）
    hz = H * 0.70
    refl = blur(a[int(hz) : H][::-1], 16)
    pad = np.concatenate([refl, np.repeat(refl[:1], H - refl.shape[0], axis=0)], axis=0)
    gm = 1 / (1 + np.exp(-(yy - hz) / 14))
    a = a * (1 - gm[:, :, None] * 0.75) + pad[:H] * gm[:, :, None] * 0.8
    return finish(a, "w-03")


def scene_portrait():
    a = vgrad(H, W, [(0, (12, 11, 12)), (0.45, (24, 21, 20)), (1, (10, 9, 10))])
    win = Image.new("L", (W, H), 0)
    dr = ImageDraw.Draw(win)
    dr.rectangle([W * 0.05, H * 0.03, W * 0.54, H * 0.74], fill=205)
    for x in (0.21, 0.35, 0.47):
        dr.rectangle([W * x, H * 0.03, W * x + 11, H * 0.74], fill=0)
    dr.rectangle([W * 0.05, H * 0.43, W * 0.54, H * 0.43 + 9], fill=0)
    wm = blur(np.asarray(win, float)[:, :, None].repeat(3, axis=2), 24) / 255
    a += wm * np.array([224, 208, 182])
    a = radial(a, W * 0.28, H * 0.35, W * 0.55, H * 0.6, (26, 22, 18), 2.0)
    # 光束里的尘埃
    du = Image.new("L", (W, H), 0)
    dr = ImageDraw.Draw(du)
    for _ in range(170):
        x, y = rng.uniform(W * 0.06, W * 0.52), rng.uniform(H * 0.05, H * 0.72)
        rr = rng.uniform(0.8, 2.6)
        dr.ellipse([x, y, x + rr, y + rr], fill=int(rng.uniform(120, 235)))
    a += blur(np.asarray(du, float)[:, :, None].repeat(3, axis=2), 0.6) * np.array([0.5, 0.46, 0.38])
    # 右侧虚焦前景
    fg = Image.new("L", (W, H), 0)
    dr = ImageDraw.Draw(fg)
    dr.polygon([(W, H), (W * 0.74, 0), (W, 0)], fill=255)
    fm = blur(np.asarray(fg, float)[:, :, None].repeat(3, axis=2), 40) / 255
    a = a * (1 - fm * 0.9) + np.array([10, 9, 10]) * fm * 0.9
    return finish(blur(a, 0.8), "w-04")


def scene_dunes():
    a = vgrad(H, W, [(0, (206, 150, 96)), (0.45, (232, 176, 118)), (1, (150, 92, 56))])
    yy, xx = np.mgrid[0:H, 0:W].astype(float)
    for i in range(6):
        phase = rng.uniform(0, 6.28)
        base = H * (0.42 + i * 0.1)
        curve = base + 60 * np.sin(xx / W * (2.2 + i * 0.7) + phase)
        m = (yy > curve).astype(float)[:, :, None]
        m = blur(m, 6)
        col = np.array([178, 118, 74]) * (1 - i * 0.09)
        a = a * (1 - m * 0.85) + col * (m * 0.85)
        shade = np.clip((yy - curve) / 120.0, 0, 1)[:, :, None]
        a -= shade * 18
    return finish(a, "w-05")


def scene_milkyway():
    a = np.zeros((H, W, 3))
    a[:, :] = np.array([6, 9, 18])
    yy, xx = np.mgrid[0:H, 0:W].astype(float)
    for _ in range(1800):
        x, y = rng.uniform(0, W), rng.uniform(0, H * 0.85)
        b = rng.uniform(60, 255)
        r = rng.uniform(0.6, 1.8)
        d = ((xx - x) ** 2 + (yy - y) ** 2) < r * r
        a[d] += b
    band = np.exp(-(((yy - (H * 0.42 + 0.18 * (xx - W / 2))) / (H * 0.11)) ** 2))
    neb = blur(rng.normal(0, 1, (H, W, 1)).repeat(3, axis=2) * 30, 5) + 26
    a += band[:, :, None] * neb * np.array([0.55, 0.6, 0.8])
    a = radial(a, W * 0.5, H * 0.44, W * 0.75, H * 0.6, (18, 22, 34), 2.4)
    # 远山剪影与营地
    xs = np.linspace(0, 1, W)
    ridge = (0.5 + 0.5 * np.sin(xs * 4.2 + 1.1)) * 0.05 + (0.5 + 0.5 * np.sin(xs * 9.3 + 0.2)) * 0.022
    top = (0.845 - ridge) * H
    ground = yy > top[None, :]
    gm = blur(ground.astype(float)[:, :, None].repeat(3, axis=2), 1.2)
    a = a * (1 - gm * 0.94) + np.array([6, 7, 12]) * gm * 0.94
    tri = Image.new("L", (W, H), 0)
    dr = ImageDraw.Draw(tri)
    dr.polygon([(W * 0.19, H * 0.868), (W * 0.235, H * 0.80), (W * 0.28, H * 0.868)], fill=255)
    tm = np.asarray(tri, float)[:, :, None].repeat(3, axis=2) / 255
    a += blur(tm, 26) * np.array([255, 168, 92]) * 0.9
    a = a * (1 - tm) + np.array([255, 198, 138]) * tm
    return finish(a, "w-06")


def scene_teahouse():
    a = vgrad(H, W, [(0, (18, 12, 10)), (1, (46, 30, 20))])
    for _ in range(26):
        cx, cy = rng.uniform(0, W), rng.uniform(H * 0.1, H * 0.8)
        a = radial(a, cx, cy, rng.uniform(30, 120), rng.uniform(30, 120), (90, 58, 26), 2.4)
    a = radial(a, W * 0.3, H * 0.35, W * 0.55, H * 0.55, (110, 66, 30), 2.0)
    # 蒸汽
    steam = Image.fromarray(np.zeros((H, W), np.uint8))
    dr = ImageDraw.Draw(steam)
    for i in range(3):
        pts = [(W * (0.2 + i * 0.02) + 30 * np.sin(j * 0.35 + i), H * 0.62 - j * 9) for j in range(40)]
        dr.line(pts, fill=40 + i * 20, width=7)
    st = blur(np.asarray(steam, float)[:, :, None].repeat(3, axis=2), 16) * np.array([0.5, 0.45, 0.4])
    a += st
    # 桌面反光
    a[int(H * 0.78) :, :, :] += 12
    return finish(a, "w-07")


def scene_architecture():
    a = np.zeros((H, W, 3))
    a[:, :] = np.array([224, 222, 216])
    d = Image.fromarray(np.zeros((H, W), np.uint8))
    dr = ImageDraw.Draw(d)
    dr.polygon([(0, H * 0.62), (W * 0.55, 0), (W * 0.72, 0), (W * 0.18, H)], fill=90)
    d2 = Image.fromarray(np.zeros((H, W), np.uint8))
    dr2 = ImageDraw.Draw(d2)
    for i in range(9):
        y = H * 0.15 + i * H * 0.09
        dr2.line([(0, y), (W, y - H * 0.12)], fill=255, width=9)
    m1 = blur(np.asarray(d, float)[:, :, None].repeat(3, axis=2), 1) / 255
    m2 = blur(np.asarray(d2, float)[:, :, None].repeat(3, axis=2), 1.2) / 255
    a = a * (1 - m1 * 0.85) + np.array([70, 72, 78]) * m1 * 0.85
    a = a * (1 - m2 * 0.5) + np.array([120, 118, 112]) * m2 * 0.5
    # 阳光切角
    tri = Image.fromarray(np.zeros((H, W), np.uint8))
    dr3 = ImageDraw.Draw(tri)
    dr3.polygon([(W * 0.55, 0), (W, 0), (W, H * 0.55), (W * 0.72, H * 0.4)], fill=200)
    tm = blur(np.asarray(tri, float)[:, :, None].repeat(3, axis=2), 26) / 255
    a += tm * np.array([36, 30, 18])
    return finish(a, "w-08")


def scene_forest():
    """雾中芦苇：逆光下的细长秆与雾层"""
    a = vgrad(H, W, [(0, (184, 192, 186)), (0.45, (150, 162, 154)), (1, (96, 108, 100))])
    for layer, (n, ht, alpha, bl) in enumerate([(110, 0.5, 0.22, 3.6), (80, 0.72, 0.42, 2.0), (50, 1.15, 0.72, 0.9)]):
        d = Image.new("L", (W, H), 0)
        dr = ImageDraw.Draw(d)
        for _ in range(n):
            x = rng.uniform(-40, W + 40)
            h = H * rng.uniform(0.22, ht)
            wd = max(1, int(round(rng.uniform(1.4, 3.6) * (1.3 - layer * 0.18))))
            bend = rng.uniform(-34, 34)
            dr.line([(x, H + 20), (x + bend * 0.45, H - h * 0.55), (x + bend, H - h)], fill=int(255 * alpha), width=wd)
        m = blur(np.asarray(d, float)[:, :, None].repeat(3, axis=2), bl) / 255
        col = np.array([44, 52, 46]) + layer * 16
        a = a * (1 - m) + col * m
    # 逆光
    light = Image.new("L", (W, H), 0)
    dl = ImageDraw.Draw(light)
    dl.polygon([(W * 0.58, 0), (W * 0.82, 0), (W * 0.95, H), (W * 0.72, H)], fill=170)
    lm = blur(np.asarray(light, float)[:, :, None].repeat(3, axis=2), 60) / 255
    a += lm * np.array([46, 42, 28])
    return finish(a, "w-09")


def scene_stilllife():
    """午后的光落在墙上：极简光影练习"""
    a = vgrad(H, W, [(0, (58, 52, 46)), (0.5, (86, 78, 68)), (1, (40, 36, 32))])
    a = radial(a, W * 0.42, H * 0.4, W * 0.75, H * 0.8, (46, 38, 26), 1.6)
    # 墙面质感
    a += blur(rng.normal(0, 1, (H, W, 1)).repeat(3, axis=2), 1.4) * 5
    # 窗光：一块倾斜的光斑
    light = Image.new("L", (W, H), 0)
    dr = ImageDraw.Draw(light)
    dr.polygon([(W * 0.1, H * 0.18), (W * 0.62, H * 0.06), (W * 0.78, H * 0.72), (W * 0.24, H * 0.92)], fill=205)
    for i in range(2):
        x0 = W * (0.3 + i * 0.16)
        dr.polygon([(x0, H * 0.08), (x0 + 14, H * 0.08), (x0 + 60, H * 0.86), (x0 + 46, H * 0.86)], fill=0)
    lm = blur(np.asarray(light, float)[:, :, None].repeat(3, axis=2), 16) / 255
    a += lm * np.array([196, 170, 132])
    # 窗框的硬边阴影
    a -= lm * lm * np.array([30, 26, 20])
    # 尘埃
    du = Image.new("L", (W, H), 0)
    dr = ImageDraw.Draw(du)
    for _ in range(120):
        x, y = rng.uniform(W * 0.12, W * 0.75), rng.uniform(H * 0.1, H * 0.9)
        rr = rng.uniform(0.8, 2.4)
        dr.ellipse([x, y, x + rr, y + rr], fill=int(rng.uniform(120, 230)))
    a += blur(np.asarray(du, float)[:, :, None].repeat(3, axis=2), 0.5) * np.array([0.5, 0.46, 0.36])
    return finish(a, "w-10")


def scene_seaside():
    a = vgrad(H, W, [(0, (196, 206, 212)), (0.44, (226, 224, 216)), (0.505, (242, 236, 224)),
                     (0.525, (150, 160, 166)), (1, (98, 110, 116))])
    a = radial(a, W * 0.72, H * 0.48, W * 0.28, H * 0.2, (255, 238, 210), 2.4)
    yy, xx = np.mgrid[0:H, 0:W]
    # 长曝后的水面：横向拉平的亮带
    for _ in range(90):
        y = int(rng.uniform(H * 0.52, H))
        a[y : y + 2, :, :] += rng.uniform(-3.5, 5.5)
    sea = yy > H * 0.52
    smooth = blur(a, 2.2)
    a[sea] = a[sea] * 0.35 + smooth[sea] * 0.65
    # 远处的人
    fig = Image.new("L", (W, H), 0)
    dr = ImageDraw.Draw(fig)
    hx, hy = W * 0.618, H * 0.585
    dr.ellipse([hx - 6, hy - 26, hx + 6, hy - 14], fill=255)
    dr.polygon([(hx - 7, hy), (hx - 5, hy - 15), (hx + 5, hy - 15), (hx + 8, hy)], fill=255)
    fm = np.asarray(fig, float)[:, :, None].repeat(3, axis=2) / 255
    fm = blur(fm, 0.7)
    a = a * (1 - fm) + np.array([46, 44, 42]) * fm
    # 沙滩上的影子与反光
    sh = Image.new("L", (W, H), 0)
    dr = ImageDraw.Draw(sh)
    dr.ellipse([hx - 34, hy - 4, hx + 40, hy + 10], fill=90)
    sm = blur(np.asarray(sh, float)[:, :, None].repeat(3, axis=2), 8) / 255
    a = a * (1 - sm) + np.array([120, 118, 112]) * sm
    return finish(a, "w-11")


def scene_citydiagonal():
    a = vgrad(H, W, [(0, (30, 32, 36)), (1, (96, 98, 102))])
    d = Image.fromarray(np.zeros((H, W), np.uint8))
    dr = ImageDraw.Draw(d)
    for i in range(14):
        x = W * (i / 14)
        dr.polygon([(x, 0), (x + W * 0.035, 0), (x + W * 0.6, H), (x + W * 0.55, H)], fill=int(60 + i * 5))
    m = np.asarray(d, float)[:, :, None].repeat(3, axis=2) / 255
    a = a * (1 - m * 0.9) + np.array([18, 20, 24]) * m * 0.9
    a = radial(a, W * 0.15, H * 0.12, W * 0.4, H * 0.4, (70, 66, 58), 2.2)
    a = blur(a, 1.0)
    return finish(a, "w-12")


def covers():
    for i, name in enumerate(["c-01", "c-02", "c-03"]):
        src = Image.open(os.path.join(OUT, f"w-0{2 + i * 3}.jpg")).convert("RGB")
        src = src.resize((1200, 800), Image.LANCZOS)
        src.save(os.path.join(OUT, f"{name}.jpg"), quality=88, optimize=True)


def practice_shots():
    """两张「翻车片」：手持夜景糊掉、海边地平线歪+过曝 —— 练习场的素材"""
    base = Image.open(os.path.join(OUT, "w-03.jpg")).convert("RGB").rotate(2.4, resample=Image.BICUBIC)
    arr = np.asarray(base, dtype=float)
    smeared = arr.copy()
    for d in (2, 5, 9, 14):
        smeared += np.roll(arr, d, axis=1) * 0.22
    arr = smeared / 1.88
    arr = np.asarray(Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.6)), dtype=float)
    img = Image.fromarray(np.clip(grain(arr, 6.5), 0, 255).astype(np.uint8))
    img.save(os.path.join(OUT, "w-13.jpg"), quality=88, optimize=True)
    t = img.copy()
    t.thumbnail((760, 760), Image.LANCZOS)
    t.save(os.path.join(OUT, "w-13-t.jpg"), quality=82, optimize=True)

    base2 = Image.open(os.path.join(OUT, "w-11.jpg")).convert("RGB").rotate(-3.8, resample=Image.BICUBIC)
    w2, h2 = base2.size
    base2 = base2.crop((int(w2 * 0.04), int(h2 * 0.05), int(w2 * 0.96), int(h2 * 0.95)))
    arr2 = np.asarray(base2, dtype=float) * 1.5 + 30
    arr2[:, :, 0] *= 1.04
    arr2 = np.asarray(Image.fromarray(np.clip(arr2, 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(0.6)), dtype=float)
    img2 = Image.fromarray(np.clip(grain(arr2, 5), 0, 255).astype(np.uint8))
    img2.save(os.path.join(OUT, "w-14.jpg"), quality=88, optimize=True)
    t2 = img2.copy()
    t2.thumbnail((760, 760), Image.LANCZOS)
    t2.save(os.path.join(OUT, "w-14-t.jpg"), quality=82, optimize=True)


for fn in [
    scene_mountain, scene_longexposure, scene_tokyo, scene_portrait, scene_dunes,
    scene_milkyway, scene_teahouse, scene_architecture, scene_forest, scene_stilllife,
    scene_seaside, scene_citydiagonal,
]:
    fn()
practice_shots()
covers()
print("done:", len(os.listdir(OUT)), "files ->", OUT)
