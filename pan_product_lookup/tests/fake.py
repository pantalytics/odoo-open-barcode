# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
"""Both services, on this machine: answers in the shape of their public documentation. Nothing in the
tests or the lab asks the real ones."""

import io
import json
import threading
import time
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from PIL import Image

from odoo.addons.pan_product_lookup.services import barcodelookup, openfoodfacts

KEY = "fake-key-of-the-tests"
SHOE = "0886736874135"
BOOK = "9780141439518"
SPREAD = "3017620422003"
DRINK = "5449000000996"


def picture(kind="PNG", size=(40, 30), **more):
    out = io.BytesIO()
    Image.new("RGB", size, (200, 30, 30)).save(out, kind, **more)
    return out.getvalue()


def shoe(base):
    return {
        "barcode_number": "886736874135",
        "barcode_formats": "UPC-A 886736874135, EAN-13 0886736874135",
        "mpn": "CE-XLR3200",
        "title": "Red Running Shoes - Size 10",
        "category": "Apparel > Clothing > Running Shoes",
        "manufacturer": "Xerox",
        "brand": "Xerox",
        "color": "red",
        "size": "7 US",
        "length": "50 cm",
        "width": "40 cm",
        "height": "100 cm",
        "weight": "7 lb",
        "description": "One of a kind &amp; great for <b>running</b>.<script>alert(1)</script>",
        "features": ["Rugged construction", "5 year warranty"],
        "images": [f"{base}/image/1.png", f"{base}/image/2.png"],
        "stores": [
            {
                "name": "Pound Store",
                "currency": "GBP",
                "price": "31.38",
                "sale_price": "25.99",
            },
            {
                "name": "Dollar Store",
                "currency": "USD",
                "price": "41.38",
                "sale_price": "35.99",
            },
            {
                "name": "Euro Store",
                "currency": "EUR",
                "price": "39.95",
                "sale_price": "",
            },
        ],
    }


def spread(base):
    return {
        "code": SPREAD,
        "product_name": "Pate a tartiner",
        "product_name_en": "Hazelnut spread",
        "product_name_nl": "Hazelnootpasta",
        "brands": "Some Brand",
        "quantity": "400 g",
        "product_quantity": "400",
        "product_quantity_unit": "g",
        "categories_tags": ["en:breakfasts", "en:hazelnut-spreads"],
        "ingredients_text": "Sugar, palm oil, hazelnuts",
        "selected_images": {
            "front": {"best": {"100": "", "400": f"{base}/image/front.400.jpg"}}
        },
    }


class Fake:
    """`products`: what each service has. `answers`: {path start: (status, type, body, headers)}, for a
    service that misbehaves. `asked`: every request it got."""

    def __init__(self):
        self.asked, self.answers, self.slow = [], {}, 0
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                fake.asked.append((self.path, dict(self.headers)))
                try:
                    fake._answer(self)
                except (BrokenPipeError, ConnectionResetError):
                    pass

            def log_message(self, *args):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.base = f"http://127.0.0.1:{self.server.server_port}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        book = {
            "barcode_number": BOOK,
            "title": "A Book",
            "description": "Read it.",
            "images": [f"{self.base}/image/none"],
            "stores": [{"name": "Dollar Store", "currency": "USD", "price": "9.99"}],
        }
        self.paid = {SHOE.lstrip("0"): shoe(self.base), BOOK: book}
        self.food = {SPREAD: spread(self.base)}
        self.food[DRINK] = {"code": DRINK, "product_name": "Cola", "quantity": "330 ml"}

    def _answer(self, handler):
        url = urlsplit(handler.path)
        for start, (status, kind, body, headers) in self.answers.items():
            if url.path.startswith(start):
                return self._send(handler, status, kind, body, headers)
        time.sleep(self.slow)
        if url.path == "/v3/products":
            query = {name: values[0] for name, values in parse_qs(url.query).items()}
            if query.get("key") != KEY:
                return self._send(handler, 403, "application/json", b"{}")
            product = self.paid.get(query["barcode"].lstrip("0"))
            return self._json(handler, {"products": [product]} if product else None)
        if url.path.startswith("/api/v3.6/product/"):
            product = self.food.get(url.path.rpartition("/")[2])
            return self._json(
                handler, {"status": "success", "product": product} if product else None
            )
        if url.path.startswith("/image/") and url.path != "/image/none":
            return self._send(handler, 200, "image/png", picture())
        return self._send(handler, 404, "text/plain", b"")

    def _json(self, handler, data):
        body = json.dumps(data or {"status": "failure"}).encode()
        self._send(handler, 200 if data else 404, "application/json", body)

    def _send(self, handler, status, kind, body, headers=None):
        handler.send_response(status)
        handler.send_header("Content-Type", kind)
        for name, value in (headers or {}).items():
            handler.send_header(name, value)
        handler.end_headers()
        # A list is sent with a pause between the parts.
        for part in body if isinstance(body, list) else [body]:
            handler.wfile.write(part)
            handler.wfile.flush()
            if isinstance(body, list):
                time.sleep(0.3)

    def paths(self, start=""):
        return [path for path, _headers in self.asked if path.startswith(start)]

    @contextmanager
    def instead(self):
        """The services are here. Only a test can say so: the addresses are fixed in the code."""
        with (
            patch.object(barcodelookup, "API", self.base),
            patch.object(barcodelookup, "IMAGES", self.base),
            patch.object(openfoodfacts, "API", self.base),
            patch.object(openfoodfacts, "IMAGES", self.base),
        ):
            yield self

    def stop(self):
        self.server.shutdown()
        self.server.server_close()
