"""Regenerate Windows multi-size icons from the existing 1024px brand source (Pillow)."""
from pathlib import Path
from PIL import Image, ImageChops, ImageDraw

root = Path(__file__).resolve().parent.parent
source = Image.open(root / "assets/app-icon-source.png").convert("RGBA")
mask = Image.new("L", source.size, 0)
ImageDraw.Draw(mask).rounded_rectangle((3, 3, 1020, 1020), radius=230, fill=255)
source.putalpha(ImageChops.multiply(source.getchannel("A"), mask))
icons = root / "src-tauri/icons"
source.save(icons / "icon.png")
for size, filename in [(32, "32x32.png"), (128, "128x128.png"), (256, "128x128@2x.png")]:
    source.resize((size, size), Image.Resampling.LANCZOS).save(icons / filename)
source.resize((256, 256), Image.Resampling.LANCZOS).save(root / "src/assets/app-icon.png")
source.save(icons / "icon.ico", sizes=[(size, size) for size in (16, 20, 24, 32, 40, 48, 64, 96, 128, 192, 256)])
print("Generated 1024px PNG and 11 ICO sizes up to Windows native 256px.")
