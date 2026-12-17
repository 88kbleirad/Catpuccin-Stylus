#!/usr/bin/env python3
"""Dominant colour inside a rectangle of a PNG, for the PoC's pixel assertions.

    sample-pixels.py <png> <x0> <y0> <x1> <y1> [more rectangles...]

Prints one "#rrggbb" per rectangle. Firefox paints the surfaces this harness
checks with flat colours, so the dominant colour is the painted colour; the
rectangles deliberately avoid text.

Needs Python 3 with Pillow (Debian/Ubuntu package: python3-pil), the same
requirement .github/workflows/ci.yml installs for the live Firefox gates.
"""
import sys
from collections import Counter
from PIL import Image

path, *rest = sys.argv[1:]
image = Image.open(path).convert("RGB")
for i in range(0, len(rest), 4):
    x0, y0, x1, y1 = (int(value) for value in rest[i : i + 4])
    counter = Counter(image.getpixel((x, y)) for y in range(y0, y1) for x in range(x0, x1))
    colour, _ = counter.most_common(1)[0]
    print("#%02x%02x%02x" % colour)
