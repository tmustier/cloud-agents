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


def tile_axis(start, size, limit):
    if size <= limit:
        return size, str(start)
    # agent-default (not a user rule): 2026-12-30 — overlap so lettering at a join can be read on either tile.
    overlap = min(32, limit // 2)
    intervals = math.ceil((size - limit) / (limit - overlap))
    stride = math.ceil((size - overlap) / (intervals + 1))
    length = stride + overlap
    last = start + size - length
    # agent-default (not a user rule): 2026-12-30 — keep the coordinate list compact for very long images.
    if intervals <= 8:
        return length, ", ".join(map(str, [*range(start, last, stride), last]))
    return length, f"{start} up to but not including {last} in steps of {stride}, then {last}"


def tiles(x, y, w, h, max_width, max_height, max_bytes):
    # agent-default (not a user rule): 2026-12-30 — budget for incompressible RGBA plus PNG overhead.
    pixels = max(1, max_bytes // 5)
    side = math.isqrt(pixels)
    tw, xs = tile_axis(x, w, min(max_width, pixels // min(side, h)))
    th, ys = tile_axis(y, h, min(max_height, pixels // tw))
    example = {"x": x, "y": y, "width": tw, "height": th}
    return (
        f"Read overlapping full-resolution tiles: region={json.dumps(example, separators=(',', ':'))}. "
        f"Use every combination of x: {xs}; y: {ys}."
    )


def prepare(source):
    width, height = source.size
    frame = " First frame only." if getattr(source, "is_animated", False) else ""
    original = f"{width}x{height}"
    if region is not None:
        x, y, w, h = (region[k] for k in ("x", "y", "width", "height"))
        if x >= width or y >= height:
            raise ValueError(f"Region starts outside the {original} original. Coordinates start at (0,0).")
        clipped = x + w > width or y + h > height
        w, h = min(w, width - x), min(h, height - y)
        edge = f"Clipped to {w}x{h} full-resolution pixels of {original} at ({x},{y}). " if clipped else ""
        if w > max_width or h > max_height:
            raise ValueError(
                f"{edge}Full-resolution regions can be at most {max_width}x{max_height} pixels. "
                + tiles(x, y, w, h, max_width, max_height, max_bytes)
            )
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
            raise ValueError(
                f"{edge}That region is too large in bytes for a lossless PNG. "
                + tiles(x, y, w, h, max_width, max_height, max_bytes)
            )
        if image.size == (1, 1):
            raise ValueError("The model's byte limit is too small for an image.")
        factor = (max_bytes / len(data)) ** 0.5
        image.thumbnail(
            (max(1, int(image.width * factor)), max(1, int(image.height * factor))),
            Image.Resampling.LANCZOS,
        )
    if region is not None:
        message = (edge or f"Full-resolution {w}x{h} region of {original}. ") + (
            f"Add ({x},{y}) to map coordinates to the original."
        )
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
