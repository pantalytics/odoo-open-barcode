# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
import json
import logging
import struct
import time
import zlib
from unittest.mock import patch

from odoo.tests import mute_logger

from ..services import barcodelookup, openfoodfacts, web
from .common import LookupCase
from .fake import BOOK, KEY, SHOE, SPREAD, picture

JSON = "application/json"
PAID, FOOD = "/v3/products", "/api/v3.6/product/"


class TestServices(LookupCase):
    def test_real_addresses(self):
        """What the tests replace: the services' own hosts, over https."""
        source = (
            open(barcodelookup.__file__).read() + open(openfoodfacts.__file__).read()
        )
        for address in (
            '"https://api.barcodelookup.com"',
            '"https://images.barcodelookup.com"',
            '"https://world.openfoodfacts.org"',
            '"https://images.openfoodfacts.org"',
        ):
            self.assertIn(address, source)

    def test_what_goes_out(self):
        """The barcode and the key to one, the barcode and a language to the other. Nobody's name."""
        self.look_up(SPREAD)
        [(paid, headers), (food, more)] = self.fake.asked[:2]
        self.assertEqual(paid, f"{PAID}?barcode={SPREAD}&key={KEY}")
        self.assertTrue(food.startswith(f"{FOOD}{SPREAD}?fields=code%2Cproduct_name"))
        self.assertTrue(food.endswith("&lc=en"))
        for sent in (headers, more):
            self.assertEqual(
                set(sent),
                {"Host", "User-Agent", "Accept-Encoding", "Accept", "Connection"},
            )
            self.assertEqual(sent["User-Agent"], web.USER_AGENT)

    def test_nothing_found(self):
        answer = self.look_up("4006381333931")
        self.assertEqual(
            (answer["state"], answer["message"]),
            ("none", "Nothing found for 4006381333931."),
        )
        self.assertEqual(len(self.fake.asked), 2)

    def test_service_down(self):
        for status, body in (
            (500, b""),
            (200, b"<html>"),
            (200, b"[1]"),
            (200, b"[" * 100000),
        ):
            self.fake.answers[PAID] = (status, JSON, body, {})
            answer = self.look_up(BOOK)
            self.assertEqual(answer["state"], "error")
            self.assertIn(
                "Barcode Lookup does not answer. Try again later.", answer["message"]
            )
        self.use(key=KEY)
        with patch.object(barcodelookup, "API", "http://127.0.0.1:1"):
            answer = self.look_up(BOOK)
        self.assertEqual(
            answer["message"], "Barcode Lookup does not answer. Try again later."
        )

    def test_other_source_when_one_fails(self):
        self.fake.answers[PAID] = (500, JSON, b"", {})
        answer = self.look_up(SPREAD)
        self.assertEqual(
            (answer["state"], answer["source"]["id"]), ("found", "openfoodfacts")
        )
        self.assertEqual(
            answer["message"], "Barcode Lookup does not answer. Try again later."
        )

    def test_wrong_key(self):
        self.use(key="wrong-key", food=False)
        answer = self.look_up(BOOK)
        self.assertEqual(answer["state"], "error")
        self.assertEqual(
            answer["message"],
            "Barcode Lookup refuses the API key. Check it in Settings.",
        )

    def test_plan_is_used_up(self):
        self.use(key=KEY)
        self.fake.answers[PAID] = (429, JSON, b"", {})
        self.assertIn("The limit of your plan", self.look_up(BOOK)["message"])

    def test_fifteen_a_minute(self):
        """The sixteenth is not sent, whoever asks; a minute later it is."""
        self.use(food=True)
        for _ in range(15):
            self.assertEqual(self.look_up("4006381333931")["state"], "none")
        answer = self.look_up(SPREAD)
        self.assertEqual((answer["state"], len(self.fake.paths(FOOD))), ("error", 15))
        self.assertRegex(
            answer["message"],
            r"^Open Food Facts allows 15 products a minute. Try again in \d+ sec",
        )
        self.env.flush_all()
        self.env.cr.execute(
            "UPDATE pan_product_lookup_call SET called_at = called_at - INTERVAL '1 minute'"
        )
        self.assertEqual(self.look_up(SPREAD)["state"], "found")

    def test_open_food_facts_is_busy(self):
        self.use(food=True)
        for status in (429, 503):
            self.fake.answers[FOOD] = (status, JSON, b"", {})
            self.assertEqual(
                self.look_up(SPREAD)["message"],
                "Open Food Facts is busy. Try again in a minute.",
            )

    def test_no_redirects(self):
        """Not for the answer, and not for the image."""
        away = {"Location": f"{self.fake.base}/elsewhere"}
        self.fake.answers[PAID] = (302, JSON, b"", away)
        self.fake.answers[FOOD] = (302, JSON, b"", away)
        self.assertEqual(self.look_up(SPREAD)["state"], "error")
        self.fake.answers.clear()
        self.fake.answers["/image/"] = (302, "image/png", b"", away)
        self.assertFalse(self.look_up(SPREAD)["values"]["image_1920"])
        self.assertFalse(self.fake.paths("/elsewhere"))

    def test_too_large(self):
        self.fake.answers[PAID] = (
            200,
            JSON,
            b'{"products": "' + b"x" * web.MAX_JSON + b'"}',
            {},
        )
        self.assertEqual(self.look_up(BOOK)["state"], "error")

    def test_too_slow(self):
        """A service that sends a little at a time does not hold the worker."""
        self.use(key=KEY)
        self.fake.answers[PAID] = (200, JSON, [b" " * 5000] * 20, {})
        with patch.object(web, "DEADLINE", 0.5):
            start = time.monotonic()
            self.assertEqual(self.look_up(BOOK)["state"], "error")
        self.assertLess(time.monotonic() - start, 3)

    def test_time_out(self):
        sent = {}

        def get(url, **more):
            sent.update(more)
            raise web.requests.Timeout(url)

        with patch.object(web.requests, "get", get):
            self.assertEqual(self.look_up(BOOK)["state"], "error")
        self.assertEqual(sent["timeout"], 8)
        self.assertIs(sent["allow_redirects"], False)

    def test_answer_about_another_barcode(self):
        other = json.dumps({"products": [self.fake.paid[BOOK]]}).encode()
        self.fake.answers[PAID] = (200, JSON, other, {})
        self.fake.answers[FOOD] = (
            200,
            JSON,
            json.dumps({"product": self.fake.food[SPREAD]}).encode(),
            {},
        )
        self.assertEqual(self.look_up(SHOE)["state"], "none")

    def test_strange_answers(self):
        """Not what the documentation says: no error on the screen."""
        for product in (
            None,
            5,
            {},
            {"barcode_number": BOOK},
            {"barcode_number": BOOK, "title": ["x"]},
        ):
            self.fake.answers[PAID] = (
                200,
                JSON,
                json.dumps({"products": [product]}).encode(),
                {},
            )
            self.assertEqual(self.look_up(BOOK)["state"], "none", product)
        odd = dict.fromkeys(
            ("category", "weight", "images", "stores", "features", "description"), 5
        )
        for value in ([odd], [[1, None, {}]], {"a": 1}):
            product = {
                **dict.fromkeys(odd, value),
                "barcode_number": BOOK,
                "title": "Odd",
            }
            self.fake.answers[PAID] = (
                200,
                JSON,
                json.dumps({"products": [product]}).encode(),
                {},
            )
            values = self.look_up(BOOK)["values"]
            self.assertEqual(values.pop("name"), "Odd")
            self.assertTrue(values.pop("weight_unit") and values.pop("volume_unit"))
            self.assertFalse(any(values.values()), values)

    def test_key_stays_inside(self):
        """Not in a log at any level, not in an answer, not in an error."""
        self.env.flush_all()  # setting it is a query, and not what is tried here
        with self.assertLogs(level=logging.DEBUG) as logs:
            answers = [self.look_up(BOOK), self.look_up(SHOE)]
            with patch.object(barcodelookup, "API", "http://127.0.0.1:1"):
                answers.append(self.look_up(BOOK))
        # Odoo's own guard on requests in tests writes the address: only there.
        lines = "\n".join(
            record.getMessage()
            for record in logs.records
            if record.name != "odoo.tests.common.requests"
        )
        self.assertIn("key=***", lines)
        self.assertNotIn(KEY, lines)
        self.assertNotIn(KEY, json.dumps(answers))
        with (
            patch.object(barcodelookup, "API", "http://127.0.0.1:1"),
            self.assertRaises(web.ServiceError) as caught,
        ):
            barcodelookup.find(BOOK, KEY)
        self.assertIsNone(caught.exception.__context__)
        self.assertNotIn(KEY, repr(caught.exception))

    def test_image_is_drawn_again(self):
        """What is hidden in a file does not come along."""
        body = picture("JPEG", (3000, 1500), comment=b"<script>") + b"<?php evil"
        with web.Image.open(web.io.BytesIO(web.redraw(body))) as image:
            self.assertEqual((image.format, image.size), ("JPEG", (1024, 512)))
        self.assertNotIn(b"<script>", web.redraw(body))
        self.assertNotIn(b"evil", web.redraw(body))

    @mute_logger("odoo.addons.pan_product_lookup.services.web")
    def test_not_an_image(self):
        def chunk(kind, data):
            return (
                struct.pack(">I", len(data))
                + kind
                + data
                + struct.pack(">I", zlib.crc32(kind + data))
            )

        # A small file of 40000 x 40000 pixels.
        bomb = b"\x89PNG\r\n\x1a\n" + chunk(
            b"IHDR", struct.pack(">IIBBBBB", 40000, 40000, 8, 0, 0, 0, 0)
        )
        bomb += chunk(b"IDAT", zlib.compress(b"\0" * 1000)) + chunk(b"IEND", b"")
        svg = b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
        for body in (svg, b"<html>", b"", picture()[:30], bomb, picture("BMP")):
            self.fake.answers["/image/"] = (200, "image/png", body, {})
            answer = self.look_up(SHOE)
            self.assertEqual(answer["state"], "found")
            self.assertFalse(answer["values"]["image_1920"], body[:20])

    def test_image_from_another_host(self):
        """Not asked for, whatever the answer says."""
        port = self.fake.server.server_port
        for url in (
            f"http://localhost:{port}/image/1.png",
            f"http://127.0.0.1:{port}@evil.example/image/1.png",
            f"https://127.0.0.1:{port}/image/1.png",
            "file:///etc/passwd",
            "http://[bad",
            7,
        ):
            self.fake.asked.clear()
            with patch.dict(self.fake.paid[BOOK], images=[url]):
                self.assertFalse(self.look_up(BOOK)["values"]["image_1920"], url)
            self.assertEqual(len(self.fake.asked), 1, url)
