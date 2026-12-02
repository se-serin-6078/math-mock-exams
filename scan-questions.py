import csv
import io
import json
import re
import subprocess
import sys

from PIL import Image


def scan(path):
    result = subprocess.run(
        ["tesseract", path, "stdout", "-l", "kor+eng", "--psm", "11", "tsv"],
        check=True,
        stdout=subprocess.PIPE,
        text=True,
        timeout=20,
    )
    with Image.open(path) as image:
        rgb = image.convert("RGB")
    width, height = rgb.size
    pixels = rgb.load()
    labels = []
    for word in csv.DictReader(io.StringIO(result.stdout), delimiter="\t", quoting=csv.QUOTE_NONE):
        text = (word.get("text") or "").strip().replace("–", "-")
        match = re.fullmatch(r"0*([1-9][0-9]{0,2})(-[1-9][0-9]?)?", text)
        if not match:
            continue
        left, top, box_width, box_height = (
            int(word[field]) for field in ("left", "top", "width", "height")
        )
        x, y = left / width, top / height
        if not ((.06 <= x <= .125 or .515 <= x <= .56) and .11 <= y <= .90):
            continue
        colored = sum(
            max(pixel) - min(pixel) >= 19 and min(pixel) < 175
            for py in range(top, min(height, top + box_height), 2)
            for px in range(left, min(width, left + box_width), 2)
            for pixel in (pixels[px, py],)
        )
        if colored >= 5:
            labels.append({
                "number": match[1] + (match[2] or ""),
                "x": x,
                "y": y,
                "column": int(x > .5),
            })
    return {"width": width, "height": height, "labels": labels}


if __name__ == "__main__":
    print(json.dumps(scan(sys.argv[1])))
