"""Makes the guide's WebP pictures from those of tests/screenshots:

    npm run build
    npx playwright test tests/screenshots --workers=1
    GUIDE_THEME=light npx playwright test tests/screenshots --workers=1
    python scripts/guide-pictures.py        (needs Pillow)
"""
from pathlib import Path

from PIL import Image

root = Path(__file__).resolve().parents[1]
to = root / "src" / "extension" / "common" / "screenshots"
guide = (to.parent / "help.html").read_text(encoding="utf-8")
output = root / "tests" / "screenshots" / "output"
for folder, ending in [(output, ""), (output / "light", "-light")]:
    for picture in sorted(folder.glob("*.png")):
        # A picture of one theme (data-fixed in the guide) has no light version.
        if f'src="screenshots/{picture.stem}.webp"' in guide and not (ending and picture.stem.startswith("theme-")):
            Image.open(picture).convert("RGB").save(to / f"{picture.stem}{ending}.webp", quality=82, method=6)
for old in to.glob("*.webp"):
    if f"screenshots/{old.name.replace('-light.webp', '.webp')}" not in guide and f"screenshots/{old.name}" not in guide:
        print("not in the guide:", old.name)
