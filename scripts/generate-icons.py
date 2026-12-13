#!/usr/bin/env python3
"""Generate Ultra-HD 2048->1024px supersampled MASTERBRAIN icons (PNG, Windows ICO, macOS Retina ICNS)."""
import io
import os
import struct
from PIL import Image, ImageDraw, ImageFilter


def generate_masterbrain_icons(out_dir: str):
    os.makedirs(out_dir, exist_ok=True)
    S = 2048
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))

    # 1. Precision Rounded Squircle Background Gradient (#131C38 -> #0C1224 -> #070B16)
    g_small = Image.new("RGBA", (512, 512))
    g_data = []
    for y in range(512):
        ty = y / 511.0
        for x in range(512):
            tx = x / 511.0
            t = 0.55 * ty + 0.45 * tx
            if t < 0.52:
                k = t / 0.52
                r = int(19 + (12 - 19) * k)
                g = int(28 + (18 - 28) * k)
                b = int(56 + (36 - 56) * k)
            else:
                k = (t - 0.52) / 0.48
                r = int(12 + (7 - 12) * k)
                g = int(18 + (11 - 18) * k)
                b = int(36 + (22 - 36) * k)
            g_data.append((r, g, b, 255))
    g_small.putdata(g_data)
    grad = g_small.resize((S, S), Image.Resampling.BICUBIC)

    mask = Image.new("L", (S, S), 0)
    mdraw = ImageDraw.Draw(mask)
    pad = int(S * (3.0 / 64.0))
    rad = int(S * (15.0 / 64.0))
    mdraw.rounded_rectangle([pad, pad, S - pad, S - pad], radius=rad, fill=255)
    img.paste(grad, (0, 0), mask)

    aura = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(aura).ellipse([int(S * 0.18), int(S * 0.14), int(S * 0.82), int(S * 0.82)], fill=(56, 189, 248, 34))
    aura = aura.filter(ImageFilter.GaussianBlur(radius=int(S * 0.06)))
    img = Image.alpha_composite(img, Image.composite(aura, Image.new("RGBA", (S, S), (0, 0, 0, 0)), mask))

    draw = ImageDraw.Draw(img)

    def sc(v):
        return int(round(v * (S / 64.0)))

    draw.rounded_rectangle(
        [sc(3.75), sc(3.75), sc(60.25), sc(60.25)],
        radius=sc(14.25),
        outline=(103, 232, 249, 145),
        width=sc(1.4),
    )
    draw.ellipse([sc(12), sc(11), sc(52), sc(51)], outline=(56, 189, 248, 36), width=sc(0.9))

    def fill_poly_gradient(poly_pts, c_top, c_mid, c_bot):
        layer_mask = Image.new("L", (S, S), 0)
        ImageDraw.Draw(layer_mask).polygon(poly_pts, fill=255)
        c_small = Image.new("RGBA", (256, 256))
        cd = []
        for y in range(256):
            t = y / 255.0
            if t < 0.5:
                k = t / 0.5
                c = tuple(int(c_top[i] + (c_mid[i] - c_top[i]) * k) for i in range(4))
            else:
                k = (t - 0.5) / 0.5
                c = tuple(int(c_mid[i] + (c_bot[i] - c_mid[i]) * k) for i in range(4))
            cd.extend([c] * 256)
        c_small.putdata(cd)
        c_big = c_small.resize((S, S), Image.Resampling.BICUBIC)
        layer = Image.new("RGBA", (S, S), (0, 0, 0, 0))
        layer.paste(c_big, (0, 0), layer_mask)
        return layer

    left_pts = [(sc(14), sc(49.2)), (sc(14), sc(17.5)), (sc(16.6), sc(16.5)), (sc(32), sc(30.5)), (sc(27.6), sc(35.1)), (sc(20.5), sc(28.6)), (sc(20.5), sc(49.2))]
    img = Image.alpha_composite(img, fill_poly_gradient(left_pts, (103, 232, 249, 255), (56, 189, 248, 255), (59, 130, 246, 255)))

    right_pts = [(sc(50), sc(49.2)), (sc(50), sc(17.5)), (sc(47.4), sc(16.5)), (sc(32), sc(30.5)), (sc(36.4), sc(35.1)), (sc(43.5), sc(28.6)), (sc(43.5), sc(49.2))]
    img = Image.alpha_composite(img, fill_poly_gradient(right_pts, (192, 132, 252, 255), (129, 140, 248, 255), (79, 140, 255, 255)))

    bridge_pts = [(sc(23.2), sc(22.6)), (sc(32), sc(31.2)), (sc(40.8), sc(22.6)), (sc(43.6), sc(26.2)), (sc(32), sc(37.4)), (sc(20.4), sc(26.2))]
    img = Image.alpha_composite(img, fill_poly_gradient(bridge_pts, (236, 254, 255, 255), (103, 232, 249, 255), (96, 165, 250, 255)))

    diamond_pts = [(sc(32), sc(11.3)), (sc(36.8), sc(16.1)), (sc(32), sc(20.9)), (sc(27.2), sc(16.1))]
    img = Image.alpha_composite(img, fill_poly_gradient(diamond_pts, (255, 255, 255, 255), (165, 243, 252, 255), (56, 189, 248, 255)))

    bar = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(bar).rounded_rectangle([sc(26), sc(45.5), sc(38), sc(49.0)], radius=sc(1.75), fill=(103, 232, 249, 240))
    img = Image.alpha_composite(img, bar)

    icon_1024 = img.resize((1024, 1024), Image.Resampling.LANCZOS)
    icon_1024.save(os.path.join(out_dir, "icon.png"), format="PNG", optimize=True)
    img.resize((64, 64), Image.Resampling.LANCZOS).save(os.path.join(out_dir, "icon-64.png"), format="PNG", optimize=True)
    icon_1024.save(
        os.path.join(out_dir, "icon.ico"),
        format="ICO",
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )

    chunks = []
    for ostype, sz in [(b"ic11", 32), (b"ic12", 64), (b"ic07", 128), (b"ic08", 256), (b"ic09", 512), (b"ic10", 1024)]:
        buf = io.BytesIO()
        img.resize((sz, sz), Image.Resampling.LANCZOS).save(buf, format="PNG", optimize=True)
        png_bytes = buf.getvalue()
        chunks.append(ostype + struct.pack(">I", 8 + len(png_bytes)) + png_bytes)
    body = b"".join(chunks)
    with open(os.path.join(out_dir, "icon.icns"), "wb") as f:
        f.write(b"icns" + struct.pack(">I", 8 + len(body)) + body)

    print("Generated Ultra-HD MASTERBRAIN icons in", out_dir)


if __name__ == "__main__":
    target = os.path.join(os.path.dirname(__file__), "..", "desktop", "assets")
    generate_masterbrain_icons(target)
