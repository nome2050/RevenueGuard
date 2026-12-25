"""Scanned pages: the AI reads the words, code straightens the page and finds where each row is."""
import io
import re
from threading import Lock

import pypdfium2 as pdfium
from PIL import Image, ImageFilter, ImageOps, ImageSequence

from . import llm

IMAGES = (".png", ".jpg", ".jpeg", ".jfif", ".webp", ".bmp", ".gif", ".tif", ".tiff")
MOST_PAGES = 20
SCALE = 3  # at 2 the AI misread digits
MAX_SIDE = 5000  # pixels: a page of 200 inches at SCALE would need gigabytes
pdf_lock = Lock()  # the PDF library cannot do two things at once, and crashes the server if asked to
# A table row whose cell separators the AI left out: a code, words, then three numbers.
TABLE_ROW = re.compile(r"^(\S+) (\S.*?) (-?[\d,.]+) (-?[\d,.]+) (-?[\d,.]+)$", re.M)


def pages(name: str, data: bytes) -> list[Image.Image]:
    if name.lower().endswith(IMAGES):
        photos = []
        for frame in ImageSequence.Iterator(Image.open(io.BytesIO(data))):  # a TIFF may hold several pages
            if len(photos) == MOST_PAGES:
                raise ValueError(f"a scan may have {MOST_PAGES} pages at most")
            # Clear parts are white paper, not black ink
            photo = ImageOps.exif_transpose(frame).convert("RGBA")
            photo = Image.alpha_composite(Image.new("RGBA", photo.size, "white"), photo).convert("L")
            photo.thumbnail((2500, 2500))
            photos.append(straighten(photo))
        return photos
    with pdf_lock:
        pdf = pdfium.PdfDocument(data)
        try:
            if len(pdf) > MOST_PAGES:
                raise ValueError(f"a scan may have {MOST_PAGES} pages at most")
            images = [render(p, SCALE).convert("L") for p in pdf]
        finally:
            pdf.close()
    return [straighten(p) for p in images]


def pdf_text(data: bytes) -> str:
    with pdf_lock:
        pdf = pdfium.PdfDocument(data)
        try:
            return "\n".join(p.get_textpage().get_text_range() for p in pdf)
        finally:
            pdf.close()


def render(page, scale: float) -> Image.Image:
    """Call with pdf_lock held."""
    return page.render(scale=min(scale, MAX_SIDE / max(page.get_size()))).to_pil()


def straighten(page: Image.Image) -> Image.Image:
    """Undo a small tilt: rows of text are sharpest in profile when they are level."""
    small = ImageOps.invert(page.resize((page.width // 2, page.height // 2)))

    def sharpness(angle: float) -> int:
        profile = small.rotate(angle, Image.Resampling.BILINEAR).resize((1, small.height), Image.Resampling.BOX).tobytes()
        return sum((a - b) ** 2 for a, b in zip(profile, profile[1:]))
    best = max((a / 5 for a in range(-15, 16)), key=lambda a: (sharpness(a), -abs(a)))
    return page.rotate(best, Image.Resampling.BICUBIC, fillcolor=255)


def row_bands(page: Image.Image) -> list[tuple[int, int]]:
    """Top and bottom of every printed row. Thin bands are ruled lines, not text."""
    profile = page.point(lambda v: 255 if v < 140 else 0).resize((1, page.height), Image.Resampling.BOX).tobytes()
    dark = "".join("x" if v else " " for v in profile)
    return [m.span() for m in re.finditer(r"x+", dark) if len(m[0]) >= 4 * SCALE]


def png(page: Image.Image) -> bytes:
    out = io.BytesIO()
    page.save(out, "PNG")
    return out.getvalue()


def read(images: list[Image.Image], size: float) -> tuple[str, list[dict]]:
    """One reading: the text, and its rows with their place on the page (0 to 1)."""
    texts, rows = [], []
    for n, page in enumerate(images):
        ink = page.filter(ImageFilter.MedianFilter(3)).point(lambda v: 255 if v < 140 else 0)
        area = page.crop(ink.getbbox())  # the AI misread digits when most of the picture was blank
        text = llm.read_image(png(area.resize((round(area.width * size), round(area.height * size))))).replace("|", "   ")
        texts.append(TABLE_ROW.sub(r"\1   \2   \3   \4   \5", text))
        lines, bands = [ln for ln in texts[-1].splitlines() if ln.strip()], row_bands(page)
        if len(bands) == len(lines):  # otherwise the places are not certain, and no box beats a wrong box
            rows += [{"page": n, "text": ln, "box": [.05, a / page.height, .95, b / page.height]} for ln, (a, b) in zip(lines, bands)]
    return "\n".join(texts), rows
