"""Create an owned JPEG with GPS EXIF for the privacy/export audit."""
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "tests" / "fixtures" / "privacy"
OUT.mkdir(parents=True, exist_ok=True)

image = Image.open(ROOT / "tests" / "fixtures" / "benchmark" / "ridge_text__input.png").convert("RGB")
image.thumbnail((1280, 1280), Image.Resampling.LANCZOS)
exif = Image.Exif()
exif[0x010F] = "JingyinQA"
exif[0x0110] = "Synthetic QA Camera"
exif[0x0112] = 1
exif[0x8825] = {1: "N", 2: (30.0, 15.0, 0.0), 3: "E", 4: (120.0, 10.0, 0.0)}
target = OUT / "gps_ridge.jpg"
image.save(target, "JPEG", quality=90, optimize=True, progressive=True, exif=exif)
check = Image.open(target)
gps = check.getexif().get_ifd(0x8825)
assert gps.get(2) == (30.0, 15.0, 0.0)
assert gps.get(4) == (120.0, 10.0, 0.0)
print(target, target.stat().st_size, check.size, "GPS OK")
