# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
"""The only way out: fixed hosts, no redirects, a time and size limit, and no key in any log or error."""

import io
import json
import logging
import re
import time
from urllib.parse import urlsplit

import requests
from PIL import Image, ImageOps

_logger = logging.getLogger(__name__)

# Seconds to connect or to wait for the next bytes, and for all of the answer.
TIMEOUT = 8
DEADLINE = 12
MAX_JSON = 2 * 1024 * 1024
MAX_IMAGE = 8 * 1024 * 1024
MAX_PIXELS = 40_000_000
IMAGE_SIZE = (1024, 1024)
# Names the app and nobody who uses it.
USER_AGENT = "PanProductLookup/1.0 (https://github.com/pantalytics/odoo-open-barcode)"


class ServiceError(Exception):
    """`reason`: key, busy, down, or wait (`seconds`). Never says what was asked: the address has the
    key in it."""

    def __init__(self, reason, seconds=0):
        super().__init__(reason)
        self.reason, self.seconds = reason, seconds


class _HideKey(logging.Filter):
    """The HTTP library writes every address in the debug log, with the key."""

    def filter(self, record):
        text = record.getMessage()
        if "key=" in text:
            record.msg = re.sub(r"key=[^&\s\"']+", "key=***", text)
            record.args = None
        return True


logging.getLogger("urllib3.connectionpool").addFilter(_HideKey())


def _get(url, limit, params=None, accept="application/json"):
    """(status, body). The body is empty when the status is not 200."""
    # What went wrong names the address: nothing of it goes on, not even as the cause.
    reason = None
    try:
        with requests.get(
            url,
            params=params,
            headers={"User-Agent": USER_AGENT, "Accept": accept},
            timeout=TIMEOUT,
            allow_redirects=False,
            stream=True,
        ) as answer:
            if answer.status_code != 200:
                return answer.status_code, b""
            end, body = time.monotonic() + DEADLINE, bytearray()
            for piece in answer.iter_content(4096):
                body += piece
                if len(body) > limit or time.monotonic() > end:
                    reason = "too much or too slow"
                    break
            else:
                return 200, bytes(body)
    except (requests.RequestException, OSError, ValueError) as error:
        reason = type(error).__name__
    _logger.info("Product lookup: no answer from %s (%s)", urlsplit(url).netloc, reason)
    raise ServiceError("down")


def get_json(url, params):
    """(status, what the service says). An answer that is no JSON object is no answer."""
    status, body = _get(url, MAX_JSON, params)
    if status != 200:
        return status, {}
    try:
        data = json.loads(body)
    except (ValueError, RecursionError):
        data = None
    if not isinstance(data, dict):
        raise ServiceError("down")
    return status, data


def get_image(url, host):
    """The image as a new JPEG or PNG, or None. Only from this host (scheme included)."""
    if not isinstance(url, str) or len(url) > 500:
        return None
    try:
        parts = urlsplit(url)
        if f"{parts.scheme}://{parts.netloc}" != host:
            return None
        status, body = _get(url, MAX_IMAGE, accept="image/*")
    except (ServiceError, ValueError):
        return None
    return redraw(body) if status == 200 else None


def redraw(body):
    """Drawn again from its pixels: what else was in the file stays out. None when it is no image."""
    try:
        with Image.open(
            io.BytesIO(body), formats=("JPEG", "PNG", "WEBP", "GIF")
        ) as image:
            if image.width * image.height > MAX_PIXELS:
                return None
            image = ImageOps.exif_transpose(image)
            see_through = "transparency" in image.info or "A" in image.getbands()
            image = image.convert("RGBA" if see_through else "RGB")
            image.thumbnail(IMAGE_SIZE)
            clean, out = Image.new(image.mode, image.size), io.BytesIO()
            clean.paste(image)
            clean.save(out, "PNG" if see_through else "JPEG", quality=90)
            return out.getvalue()
    except Exception as error:  # Pillow raises all sorts on a broken file
        _logger.info("Product lookup: not an image (%s)", type(error).__name__)
        return None
