#!/usr/bin/env python3
"""Regenerate the Latin subsets of Inter used by the web build.

The desktop app ships the full Inter files (about 116 kB each). A phone only needs the Latin
range for the interface and most titles, so the web build loads a small subset first and falls
back to the full file through `unicode-range` when a title needs another script.

Needs fontTools with brotli: `pip install fonttools[woff]`. Run from the repository root:

    python3 scripts/subset-inter.py
"""
from pathlib import Path

from fontTools import subset

# The unicode-range Google Fonts, Fontsource and friends publish for "latin".
LATIN = (
    "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,"
    "U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD"
)
WEIGHTS = {"regular": 400, "medium": 500, "semibold": 600, "bold": 700}


def main() -> None:
    fonts = Path("src/ui/assets/fonts")
    target = Path("src/ui/assets/fonts-latin")
    target.mkdir(parents=True, exist_ok=True)
    for name in WEIGHTS:
        source = fonts / f"inter_{name}.woff2"
        output = target / f"inter_{name}.latin.woff2"
        options = subset.Options()
        options.flavor = "woff2"
        options.layout_features = ["*"]
        options.name_IDs = ["*"]
        options.notdef_outline = True
        options.recalc_bounds = True
        font = subset.load_font(str(source), options)
        subsetter = subset.Subsetter(options)
        subsetter.populate(unicodes=subset.parse_unicodes(LATIN))
        subsetter.subset(font)
        subset.save_font(font, str(output), options)
        print(f"{output}: {output.stat().st_size // 1024} kB from {source.stat().st_size // 1024} kB")


if __name__ == "__main__":
    main()
