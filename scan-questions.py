import csv
import io
import json
import re
import subprocess
import sys

from PIL import Image


DASHES = str.maketrans("‐‑‒–—―−", "-------")


def word_box(word):
    return tuple(int(word[field]) for field in ("left", "top", "width", "height"))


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
    words = [
        (word["text"].strip().translate(DASHES), word_box(word))
        for word in csv.DictReader(io.StringIO(result.stdout), delimiter="\t", quoting=csv.QUOTE_NONE)
        if word.get("text", "").strip()
    ]
    for text, (left, top, box_width, box_height) in words:
        if re.fullmatch(r"\d+-?", text):
            nearby = sorted(
                ((x, part) for part, (x, y, _, _) in words
                 if left < x <= left + box_width + width * .025 and abs(y - top) <= height * .008)
            )
            for _, part in nearby[:2]:
                if not re.fullmatch(r"-|-?(?:[1-9][0-9]?|[Il])", part):
                    break
                if not (text.endswith("-") or part.startswith("-")):
                    break
                suffix = part.lstrip("-")
                if suffix:
                    text = text.rstrip("-") + "-" + ("1" if suffix in ("I", "l") else suffix)
                    break
                text = text.rstrip("-") + "-"
        match = re.fullmatch(r"0*([1-9][0-9]{0,2})(-[1-9][0-9]?)?", text)
        if not match:
            continue
        x, y = left / width, top / height
        if not ((.055 <= x <= .135 or .503 <= x <= .565) and .105 <= y <= .925):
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
