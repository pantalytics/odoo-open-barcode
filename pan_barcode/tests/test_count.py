# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo.tests import tagged

from .common import BarcodeCase


@tagged("post_install", "-at_install")
class TestCount(BarcodeCase):
    def _apply(self, **answers):
        return self.app.apply_count(self.shelf_a.id, answers)

    def test_count_and_apply(self):
        self._put(self.product, 5, self.shelf_a)
        results = self._scan(
            self.shelf_a,
            *[{"product": self.product.id}] * 3,
            {"product": self.other.id, "qty": 2},
        )
        self.assertEqual(self._codes(results), ["ok"] * 4)
        self.assertEqual(self._on_hand(self.product, self.shelf_a), 5)
        self.assertTrue(self._apply()["done"])
        self.assertEqual(
            (
                self._on_hand(self.product, self.shelf_a),
                self._on_hand(self.other, self.shelf_a),
            ),
            (3, 2),
        )

    def test_not_counted(self):
        self._put(self.product, 5, self.shelf_a)
        self._put(self.other, 4, self.shelf_a)
        self._scan(self.shelf_a, {"product": self.product.id})
        asked = self._apply()
        self.assertEqual((asked["ask"], len(asked["names"])), ("rest", 1))
        self.assertEqual(self._on_hand(self.product, self.shelf_a), 5)
        self._apply(rest="keep")
        self.assertEqual(
            (
                self._on_hand(self.product, self.shelf_a),
                self._on_hand(self.other, self.shelf_a),
            ),
            (1, 4),
        )
        self._scan(self.shelf_a, {"product": self.product.id})
        self._apply(rest="zero")
        self.assertEqual(self._on_hand(self.other, self.shelf_a), 0)

    def test_moved_after_counting(self):
        self._put(self.product, 5, self.shelf_a)
        self._scan(self.shelf_a, {"product": self.product.id, "qty": 4})
        self._put(self.product, -1, self.shelf_a)
        self.assertEqual(
            self._codes(self._scan(self.shelf_a, {"product": self.product.id})),
            ["outdated"],
        )
        self.assertEqual(self._apply()["ask"], "moved")
        self.assertEqual(self._apply(moved="again")["again"], self.product.ids)
        self._scan(self.shelf_a, {"product": self.product.id, "qty": 3})
        self.assertTrue(self._apply()["done"])
        self.assertEqual(self._on_hand(self.product, self.shelf_a), 3)

    def test_serial_and_somebody_else(self):
        results = self._scan(
            self.shelf_a,
            {"product": self.serial.id, "lot_name": "S1"},
            {"product": self.serial.id, "lot_name": "S1"},
            {"product": self.serial.id},
            {"product": self.product.id, "qty": 3},
            {"kind": "set", "product": self.product.id, "qty": 9, "base": 1},
            {"product": self.product.id, "qty": -4},
        )
        self.assertEqual(
            self._codes(results), ["ok", "serial", "lot", "ok", "changed", "zero"]
        )

    def test_start_again(self):
        self._put(self.product, 5, self.shelf_a)
        self._scan(self.shelf_a, {"product": self.product.id})
        self.app.clear_count(self.shelf_a.id)
        self.assertEqual(self._apply()["refused"], "nothing")
        self.assertEqual(self._on_hand(self.product, self.shelf_a), 5)
