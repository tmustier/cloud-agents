"""Print one bounded PNG or JPEG and its coordinate mapping for an image read."""

import base64
import io
import json
import math
import sys

try:
    from PIL import Image
except ModuleNotFoundError:
    sys.exit(78)

path, options = sys.argv[1:]
request = json.loads(options)
region = request.get("region")
max_width, max_height = request["maxWidth"], request["maxHeight"]
max_bytes = request["maxBytes"] // 4 * 3


def encode(image):
    output = io.BytesIO()
    image.save(output, "PNG")
    if region is not None or output.tell() <= max_bytes:
        return output.getvalue()
    if "A" in image.getbands():
        background = Image.new("RGB", image.size, "white")
        background.paste(image, mask=image.getchannel("A"))
        image = background
    output = io.BytesIO()
    # agent-default (not a user rule): 2026-12-29 — use JPEG for a preview too noisy to fit losslessly.
    image.save(output, "JPEG", quality=92)
    return output.getvalue()


def prepare(source):
    width, height = source.size
    frame = " First frame only." if getattr(source, "is_animated", False) else ""
    original = f"{width}x{height}"
    if region is not None:
        x, y, w, h = (region[k] for k in ("x", "y", "width", "height"))
        if x + w > width or y + h > height:
            raise ValueError(f"Region goes outside the {original} original. Coordinates start at (0,0).")
        if w > max_width or h > max_height:
            raise ValueError(f"For full resolution, read regions up to {max_width}x{max_height} pixels.")
        image = source.crop((x, y, x + w, y + h))
    else:
        source.thumbnail((max_width, max_height), Image.Resampling.LANCZOS)
        image = source
    if image.mode not in ("RGB", "RGBA", "L", "LA") or "transparency" in image.info:
        image = image.convert("RGBA" if "transparency" in image.info else "RGB")
    image.info.clear()
    while True:
        data = encode(image)
        if len(data) <= max_bytes:
            break
        if region is not None:
            raise ValueError("That region is too large in bytes for a lossless PNG. Read smaller regions.")
        if image.size == (1, 1):
            raise ValueError("The model's byte limit is too small for an image.")
        factor = (max_bytes / len(data)) ** 0.5
        image.thumbnail(
            (max(1, int(image.width * factor)), max(1, int(image.height * factor))),
            Image.Resampling.LANCZOS,
        )
    if region is not None:
        message = f"Full-resolution {w}x{h} region of {original}. Add ({x},{y}) to map coordinates to the original."
    else:
        w, h = image.size
        # agent-default (not a user rule): 2026-12-29 — suggest a crop that fits even for noisy RGBA images.
        side = math.isqrt(max_bytes // 5)
        example = {"x": 0, "y": 0, "width": min(width, max_width, side), "height": min(height, max_height, side)}
        message = (
            f"Original {original}; preview {w}x{h}. For original coordinates multiply x by {width/w:.8g} "
            f"and y by {height/h:.8g}. Small details such as handwriting may be lost. "
            f"Read the same path at full resolution with region={json.dumps(example, separators=(',', ':'))} "
            "(original pixels from top left)."
        )
    return {"message": message + frame, "data": base64.b64encode(data).decode("ascii")}


try:
    with Image.open(path, formats=["JPEG", "PNG", "GIF", "WEBP"]) as source:
        print(json.dumps(prepare(source)))
except (OSError, ValueError, Image.DecompressionBombError) as error:
    print(json.dumps({"error": str(error)}))
