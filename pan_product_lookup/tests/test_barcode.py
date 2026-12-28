# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo.tests import BaseCase

from ..services.barcode import is_internal, number, same
from ..services.text import measure, plain


class TestBarcode(BaseCase):
    def test_check_digit(self):
        for good in (
            "3017620422003",
            "886736874135",
            "96385074",
            "9780141439518",
            "10614141000415",
        ):
            self.assertEqual(number(good), good)
        for bad in (
            "3017620422004",
            "886736874136",
            "96385075",
            "301762042200",
            "123",
            "",
            None,
            5,
        ):
            self.assertIsNone(number(bad), bad)

    def test_only_digits(self):
        """Other digits, addresses and parameters are no barcode."""
        for bad in (
            "../../admin",
            "3017620422003&key=x",
            "3017620422003/..",
            "٣٠١٧٦٢٠٤٢٢٠٠٣",
            "3017620422003\n1",
        ):
            self.assertIsNone(number(bad), bad)
        self.assertEqual(number(" 978-0-14-143951-8 "), "9780141439518")

    def test_upce(self):
        """The short UPC on a small pack is asked for by its long number."""
        self.assertEqual(number("04252614"), "042100005264")
        self.assertIn("0042100005264", same("04252614"))
        self.assertIn("04252614", same("04252614"))

    def test_other_zeros(self):
        self.assertLessEqual(
            {"886736874135", "0886736874135", "00886736874135"}, same("0886736874135")
        )

    def test_internal(self):
        """A shop's own numbers and weight codes."""
        for own in ("2012345678900", "0212345678909", "20123451", "0412345678907"):
            self.assertTrue(is_internal(own), own)
        for sold in ("3017620422003", "886736874135", "96385074", "9780141439518"):
            self.assertFalse(is_internal(sold), sold)

    def test_measure(self):
        """A unit that is not sure is not guessed."""
        self.assertAlmostEqual(measure("7 lb", "weight"), 3.17514659)
        self.assertAlmostEqual(measure("400 g", "weight"), 0.4)
        self.assertAlmostEqual(measure("45 in", "length"), 1.143)
        for unsure in (
            "7",
            "7 stone",
            "1,5 kg",
            "7 in",
            "",
            None,
            7,
            "-1 kg",
            "1e9 kg",
        ):
            self.assertIsNone(measure(unsure, "weight"), unsure)

    def test_plain(self):
        self.assertEqual(plain("<b>A &amp; B</b>\u202e\x00 C\n D", 50), "A & B C D")
        self.assertEqual(
            plain("One<br/>two<script>x()</script>.<style>a", 50), "One two ."
        )
        self.assertEqual(plain("x" * 500, 20), "x" * 20)
        self.assertEqual([plain(value, 5) for value in (None, 5, ["a"], {})], [""] * 4)
