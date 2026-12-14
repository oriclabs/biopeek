"""Makes the guide's WebP pictures from those of tests/screenshots:

    npm run build
    npx playwright test tests/screenshots --workers=1
    python scripts/guide-pictures.py        (needs Pillow)
"""
from pathlib import Path

from PIL import Image

root = Path(__file__).resolve().parents[1]
to = root / "src" / "extension" / "common" / "screenshots"
guide = (to.parent / "help.html").read_text(encoding="utf-8")
for picture in sorted((root / "tests" / "screenshots" / "output").glob("*.png")):
    if f"screenshots/{picture.stem}.webp" in guide:
        Image.open(picture).convert("RGB").save(to / f"{picture.stem}.webp", quality=82, method=6)
for old in to.glob("*.webp"):
    if f"screenshots/{old.name}" not in guide:
        print("not in the guide:", old.name)
