"""Stitch walkthrough frames (NN.png + captions.json) into a captioned GIF.

    python infra/e2e/scripts/frames-to-gif.py infra/e2e/.walkthrough/merch [--width 960] [--ms 2200]

Writes walkthrough.gif next to the frames. Needs Pillow (pip install pillow).
"""

import argparse
import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

YELLOW = (255, 199, 44)
BAR = (12, 10, 9)


def font(size: int) -> ImageFont.ImageFont:
    for name in ("seguisb.ttf", "segoeui.ttf", "DejaVuSans-Bold.ttf", "Arial.ttf"):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    return ImageFont.load_default()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("frames", type=Path)
    ap.add_argument("--width", type=int, default=960)
    ap.add_argument("--ms", type=int, default=2200, help="milliseconds per frame")
    args = ap.parse_args()

    captions = json.loads((args.frames / "captions.json").read_text(encoding="utf-8"))
    bar_h = 54
    f = font(22)
    step_f = font(16)
    frames = []
    for i, item in enumerate(captions, 1):
        img = Image.open(args.frames / item["file"]).convert("RGB")
        h = round(img.height * args.width / img.width)
        img = img.resize((args.width, h), Image.LANCZOS)
        canvas = Image.new("RGB", (args.width, h + bar_h), BAR)
        canvas.paste(img, (0, bar_h))
        d = ImageDraw.Draw(canvas)
        d.rectangle([0, bar_h - 3, args.width, bar_h], fill=YELLOW)
        step = f"{i}/{len(captions)}"
        d.text((16, bar_h / 2 - 2), step, font=step_f, fill=YELLOW, anchor="lm")
        d.text((70, bar_h / 2 - 2), item["caption"], font=f, fill=(255, 255, 255), anchor="lm")
        frames.append(canvas.quantize(colors=128, method=Image.MEDIANCUT, dither=Image.NONE))

    out = args.frames / "walkthrough.gif"
    durations = [args.ms] * len(frames)
    durations[-1] = args.ms * 2  # linger on the last frame
    frames[0].save(out, save_all=True, append_images=frames[1:], duration=durations, loop=0, optimize=True)
    print(f"{out}  ({len(frames)} frames, {out.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
