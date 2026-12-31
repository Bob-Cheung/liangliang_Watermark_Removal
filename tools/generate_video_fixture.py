"""Owned raw RGBA frame used only by the simulator's mock video adapter test."""
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
out = ROOT / "tests" / "fixtures" / "video"
out.mkdir(parents=True, exist_ok=True)
image = Image.open(ROOT / "tests" / "fixtures" / "benchmark" / "ridge_text__input.png").convert("RGBA")
frame = image.resize((320, 212), Image.Resampling.LANCZOS)
target = out / "mock-frame-320x212.rgba"
target.write_bytes(frame.tobytes())
assert target.stat().st_size == 320 * 212 * 4
print(target, target.stat().st_size)
