"""Generate owned benchmark images and demo assets for the first release.

All source artwork is procedural and created here; no third-party imagery is used.
The watermarked variants are derived from the clean originals so that every sample
has an exact ground-truth reference. Run with the bundled Python runtime:

    python tools/generate_fixtures.py
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont


ROOT = Path(__file__).resolve().parents[1]
BENCH = ROOT / "tests" / "fixtures" / "benchmark"
DEMO = ROOT / "miniprogram" / "assets" / "demo"
LAYER_SEED = 20261230
rng = np.random.default_rng(LAYER_SEED)

FONT_CJK_BOLD = r"C:\Windows\Fonts\msyhbd.ttc"
FONT_LATIN_BOLD = r"C:\Windows\Fonts\segoeuib.ttf"


def vertical_gradient(width: int, height: int, stops: list[tuple[float, tuple[int, int, int]]]) -> np.ndarray:
    y = np.linspace(0.0, 1.0, height, dtype=np.float32)
    output = np.empty((height, width, 3), dtype=np.float32)
    for channel in range(3):
        output[:, :, channel] = np.interp(y, [s[0] for s in stops], [s[1][channel] for s in stops])[:, None]
    return output


def add_grain(arr: np.ndarray, amount: float, seed: int) -> np.ndarray:
    local_rng = np.random.default_rng(seed)
    noise = local_rng.normal(0.0, amount, arr.shape[:2]).astype(np.float32)
    return arr + noise[:, :, None]


def glow(arr: np.ndarray, cx: float, cy: float, radius: float, color: tuple[int, int, int], strength: float) -> np.ndarray:
    height, width = arr.shape[:2]
    y, x = np.mgrid[0:height, 0:width].astype(np.float32)
    distance = np.sqrt((x - cx) ** 2 + (y - cy) ** 2)
    alpha = (np.exp(-((distance / radius) ** 2) * 2.2) * strength)[:, :, None]
    return arr * (1 - alpha) + np.array(color, dtype=np.float32) * alpha


def disc(arr: np.ndarray, cx: float, cy: float, radius: float, color: tuple[int, int, int], softness: float = 1.5) -> np.ndarray:
    height, width = arr.shape[:2]
    y, x = np.mgrid[0:height, 0:width].astype(np.float32)
    distance = np.sqrt((x - cx) ** 2 + (y - cy) ** 2)
    alpha = np.clip((radius - distance) / softness + 0.5, 0.0, 1.0)[:, :, None]
    return arr * (1 - alpha) + np.array(color, dtype=np.float32) * alpha


def paint_ridge_layer(
    arr: np.ndarray,
    baseline: float,
    amplitude: float,
    color: tuple[int, int, int],
    phase: float,
    frequency: float,
    detail: float,
) -> None:
    height, width = arr.shape[:2]
    x = np.arange(width, dtype=np.float32)
    ridge = (
        baseline
        + amplitude * np.sin(x * frequency + phase)
        + amplitude * 0.42 * np.sin(x * frequency * 2.37 + phase * 1.9)
        + amplitude * detail * np.sin(x * frequency * 5.1 + phase * 0.4)
    )
    y = np.arange(height, dtype=np.float32)[:, None]
    alpha = np.clip((y - ridge[None, :]) / 1.6 + 0.5, 0.0, 1.0)[:, :, None]
    arr[:] = arr * (1 - alpha) + np.array(color, dtype=np.float32) * alpha


def make_ridge() -> Image.Image:
    width, height = 1440, 960
    arr = vertical_gradient(
        width,
        height,
        [(0.0, (28, 47, 57)), (0.28, (79, 100, 99)), (0.55, (216, 154, 112)), (0.72, (247, 203, 149)), (1.0, (243, 190, 137))],
    )
    arr = glow(arr, 1010, 355, 360, (255, 213, 156), 0.34)
    arr = disc(arr, 1010, 355, 108, (255, 236, 199), softness=2.4)
    paint_ridge_layer(arr, 560, 80, (188, 142, 122), 0.4, 0.005, 0.15)
    paint_ridge_layer(arr, 655, 100, (108, 119, 109), 1.8, 0.007, 0.22)
    paint_ridge_layer(arr, 775, 92, (51, 80, 76), 3.5, 0.006, 0.25)
    paint_ridge_layer(arr, 865, 58, (24, 47, 48), 5.1, 0.008, 0.2)
    # A thin warm haze separates the two nearest ridges.
    y, x = np.mgrid[0:height, 0:width].astype(np.float32)
    haze = np.exp(-((y - 803) / 22) ** 2) * 0.14 * (0.65 + 0.35 * np.sin(x * 0.004 + 1))
    arr = arr * (1 - haze[:, :, None]) + np.array((238, 180, 130), dtype=np.float32) * haze[:, :, None]
    arr = add_grain(arr, 2.4, 11)
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB")


def make_coast() -> Image.Image:
    width, height = 1080, 1350
    arr = vertical_gradient(
        width,
        height,
        [(0.0, (58, 98, 113)), (0.28, (131, 176, 173)), (0.44, (247, 211, 157)), (1.0, (22, 69, 83))],
    )
    arr = glow(arr, 315, 400, 330, (255, 219, 156), 0.42)
    arr = disc(arr, 315, 400, 92, (255, 238, 194), softness=2.2)
    horizon = 605
    y, x = np.mgrid[0:height, 0:width].astype(np.float32)
    sea_alpha = np.clip((y - horizon) / 2.5, 0.0, 1.0)[:, :, None]
    sea_depth = np.clip((y - horizon) / (height - horizon), 0.0, 1.0)
    sea = np.zeros_like(arr)
    sea[:, :, 0] = 26 + 30 * (1 - sea_depth)
    sea[:, :, 1] = 96 + 48 * (1 - sea_depth)
    sea[:, :, 2] = 109 + 35 * (1 - sea_depth)
    wave = (
        8.0 * np.sin(y * 0.085 + 2.1 * np.sin(x * 0.011 + y * 0.013))
        + 4.0 * np.sin(x * 0.039 - y * 0.052)
    )
    sea += wave[:, :, None]
    arr = arr * (1 - sea_alpha) + sea * sea_alpha
    foam_curves = [
        (735, 24, 0.011, 0.2),
        (875, 34, 0.009, 1.8),
        (1045, 42, 0.007, 3.1),
        (1220, 48, 0.0065, 4.5),
    ]
    for baseline, amp, freq, phase in foam_curves:
        line = baseline + amp * np.sin(x * freq + phase) + amp * 0.35 * np.sin(x * freq * 2.4 + phase)
        band = np.exp(-((y - line) / 9.5) ** 2)
        fade = 0.5 + 0.5 * np.sin(x * 0.003 + phase)
        alpha = (band * 0.22 * fade)[:, :, None]
        arr = arr * (1 - alpha) + np.array((212, 230, 214), dtype=np.float32) * alpha
    arr = add_grain(arr, 2.1, 22)
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB")


def make_atelier() -> Image.Image:
    width, height = 1280, 960
    arr = vertical_gradient(width, height, [(0.0, (234, 222, 199)), (1.0, (198, 165, 128))])
    y, x = np.mgrid[0:height, 0:width].astype(np.float32)
    # Large calm geometric fields give the detector both an easy and a busy area.
    sun = disc(arr, 910, 282, 170, (217, 121, 81), softness=2.2)
    arr = glow(arr, 280, 1360, 390, (94, 112, 86), 0.94)
    arr = sun
    for index, (cx, cy, radius, color) in enumerate(
        [(110, 800, 280, (149, 73, 61)), (420, 1010, 240, (64, 86, 78)), (690, 930, 150, (234, 190, 131))]
    ):
        arr = disc(arr, cx, cy, radius, color, softness=1.5)
    # Fine vertical stripes on the right create a deliberately demanding texture.
    stripes = np.zeros((height, width), dtype=np.float32)
    x0 = 760
    stripes[:, x0:] = (np.sin((x[:, x0:] - x0) * 0.53) > 0.15) * 18.0
    arr[:, :, 0] += stripes
    arr[:, :, 1] += stripes * 0.75
    arr[:, :, 2] += stripes * 0.42
    arr = add_grain(arr, 2.7, 33)
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB")


def font(size: int, cjk: bool = True) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(FONT_CJK_BOLD if cjk else FONT_LATIN_BOLD, size=size)


def draw_text_item(base: Image.Image, spec: dict) -> tuple[Image.Image, tuple[int, int, int, int]]:
    """Composite one text watermark and return the image plus its alpha bounding box."""
    layer = Image.new("RGBA", base.size, (0, 0, 0, 0))
    shadow = Image.new("RGBA", base.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)
    shadow_draw = ImageDraw.Draw(shadow)
    face = font(spec["size"], spec.get("cjk", True))
    text = spec["text"]
    x, y = spec["xy"]
    anchor = spec.get("anchor", "la")
    alpha = int(255 * spec.get("opacity", 0.8))
    shadow_strength = spec.get("shadow", 0.26)
    shadow_draw.text((x + 2, y + 3), text, font=face, fill=(0, 0, 0, int(255 * shadow_strength)), anchor=anchor)
    shadow = shadow.filter(ImageFilter.GaussianBlur(radius=spec.get("shadowBlur", 3.2)))
    draw.text((x, y), text, font=face, fill=(255, 255, 255, alpha), anchor=anchor)
    box = layer.getbbox()
    assert box is not None
    merged = Image.alpha_composite(base.convert("RGBA"), shadow)
    merged = Image.alpha_composite(merged, layer)
    return merged, box


def draw_logo_item(base: Image.Image, spec: dict) -> tuple[Image.Image, tuple[int, int, int, int]]:
    """Composite a small wordmark: a geometric mountain emblem plus label."""
    layer = Image.new("RGBA", base.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)
    x, y = spec["xy"]
    opacity = int(255 * spec.get("opacity", 0.82))
    color = (255, 255, 255, opacity)
    size = spec.get("size", 46)
    # Emblem: an open circle with a two-peak mountain mark.
    r = size
    cx = x + r
    cy = y + r
    draw.ellipse((cx - r, cy - r, cx + r, cy + r), outline=color, width=max(2, size // 11))
    draw.polygon([(cx - r * 0.58, cy + r * 0.34), (cx - r * 0.16, cy - r * 0.42), (cx + r * 0.1, cy + r * 0.06), (cx + r * 0.33, cy - r * 0.22), (cx + r * 0.62, cy + r * 0.34)], fill=color)
    draw.text((x + int(r * 2.45), y + int(r * 0.35)), spec["text"], font=font(int(r * 0.95), True), fill=color)
    # A soft shadow makes the wordmark legible over varied illustration tones.
    shadow = Image.new("RGBA", base.size, (0, 0, 0, 0))
    shadow.putalpha(layer.getchannel("A").filter(ImageFilter.GaussianBlur(3.2)).point(lambda p: int(p * 0.28)))
    merged = Image.alpha_composite(base.convert("RGBA"), shadow)
    merged = Image.alpha_composite(merged, layer)
    box = layer.getbbox()
    assert box is not None
    return merged, box


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def save_png(image: Image.Image, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    image.convert("RGB").save(path, "PNG", optimize=True)


def save_demo(image: Image.Image, path: Path, size: int = 1280, quality: int = 88) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    copy = image.convert("RGB").copy()
    copy.thumbnail((size, size), Image.Resampling.LANCZOS)
    copy.save(path, "JPEG", quality=quality, optimize=True, progressive=True)


def main() -> None:
    BENCH.mkdir(parents=True, exist_ok=True)
    DEMO.mkdir(parents=True, exist_ok=True)
    ridge = make_ridge()
    coast = make_coast()
    atelier = make_atelier()

    samples = []

    def add_sample(
        sample_id: str,
        base: Image.Image,
        category: str,
        overlay_text: str | None,
        items: list[dict],
        expected_kind: str = "watermarked",
        group: str = "development-regression",
    ) -> None:
        clean_path = BENCH / f"{sample_id}__clean.png"
        save_png(base, clean_path)
        if not items:
            watermarked = base
            boxes = []
        else:
            watermarked = base
            boxes = []
            for item in items:
                if item.get("kind") == "logo":
                    watermarked, box = draw_logo_item(watermarked, item)
                else:
                    watermarked, box = draw_text_item(watermarked, item)
                boxes.append(
                    {
                        "x": int(box[0]),
                        "y": int(box[1]),
                        "w": int(box[2] - box[0]),
                        "h": int(box[3] - box[1]),
                    }
                )
            save_png(watermarked, BENCH / f"{sample_id}__input.png")
            mask = Image.new("L", base.size, 0)
            md = ImageDraw.Draw(mask)
            for box in boxes:
                md.rectangle((box["x"], box["y"], box["x"] + box["w"] - 1, box["y"] + box["h"] - 1), fill=255)
            mask.save(BENCH / f"{sample_id}__truth-mask.png", optimize=True)
        input_path = BENCH / (f"{sample_id}__input.png" if items else f"{sample_id}__clean.png")
        samples.append(
            {
                "id": sample_id,
                "group": group,
                "expected": expected_kind,
                "category": category,
                "overlay": overlay_text,
                "size": {"width": base.width, "height": base.height},
                "boxes": boxes,
                "clean": clean_path.name,
                "input": input_path.name,
                "inputSha256": sha256(input_path),
                "cleanSha256": sha256(clean_path),
                "authorization": "procedurally generated for this project; owned test asset",
            }
        )

    add_sample(
        "ridge_text",
        ridge,
        "image/text/single/semi-transparent/smooth",
        "山野手记",
        [{"text": "山野手记", "xy": (1380, 900), "anchor": "rb", "size": 42, "opacity": 0.76}],
    )
    add_sample(
        "coast_text",
        coast,
        "image/text/single/portrait/medium",
        "潮汐手帖",
        [{"text": "潮汐手帖", "xy": (68, 1258), "anchor": "lb", "size": 48, "opacity": 0.67}],
    )
    add_sample(
        "atelier_multi",
        atelier,
        "image/text/multiple/textured",
        "ATELIER 07 + 样张存档",
        [
            {"text": "ATELIER 07", "xy": (70, 66), "anchor": "la", "size": 40, "opacity": 0.68, "cjk": False},
            {"text": "样张存档", "xy": (1200, 878), "anchor": "rb", "size": 36, "opacity": 0.6},
        ],
    )
    add_sample(
        "ridge_logo",
        ridge,
        "image/logo/wordmark/semi-transparent/smooth",
        "山野手记 wordmark",
        [{"kind": "logo", "text": "山野手记", "xy": (1240, 858), "size": 32, "opacity": 0.84}],
    )
    add_sample(
        "ridge_clean_control",
        ridge,
        "image/control/no-watermark",
        None,
        [],
        expected_kind="clean",
    )
    add_sample(
        "coast_low_opacity",
        coast,
        "image/text/single/low-opacity",
        "低透明度探索样张",
        [{"text": "低透明度", "xy": (72, 1228), "anchor": "lb", "size": 44, "opacity": 0.34}],
        expected_kind="watermarked-challenge",
    )

    manifest = {
        "version": "1.0.0",
        "note": "All artwork is procedurally generated. Watermarked inputs overlay owned text/wordmark artwork on the clean originals.",
        "raster": {"width": 1280, "height": 960},
        "samples": samples,
    }
    (BENCH / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), "utf-8")

    # Ship only two small demo assets in the mini program package.
    ridge_wm, _ = draw_text_item(ridge, {"text": "山野手记", "xy": (1380, 900), "anchor": "rb", "size": 42, "opacity": 0.76})
    coast_wm, _ = draw_text_item(coast, {"text": "潮汐手帖", "xy": (68, 1258), "anchor": "lb", "size": 48, "opacity": 0.67})
    save_demo(ridge_wm, DEMO / "ridge.jpg")
    save_demo(coast_wm, DEMO / "coast.jpg")
    print(f"Wrote {len(samples)} benchmark samples to {BENCH}")
    print("Demo assets:", [p.name for p in sorted(DEMO.glob('*.jpg'))])


if __name__ == "__main__":
    main()
