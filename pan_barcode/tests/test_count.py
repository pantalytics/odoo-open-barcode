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

    def test_answer_is_for_what_was_shown(self):
        """Goods that come in while the question is open are not set to 0 by its answer."""
        self._put(self.product, 5, self.shelf_a)
        self._put(self.other, 4, self.shelf_a)
        self._scan(self.shelf_a, {"product": self.product.id})
        asked = self._apply()
        new = self._product("Came in")
        self._put(new, 7, self.shelf_a)
        again = self._apply(rest="zero", sig=asked["sig"])
        self.assertEqual((again.get("ask"), len(again["names"])), ("rest", 2))
        self.assertEqual(self._on_hand(new, self.shelf_a), 7)
        self.assertTrue(self._apply(rest="zero", sig=again["sig"])["done"])
        self.assertEqual(self._on_hand(new, self.shelf_a), 0)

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
            {"kind": "set", "product": self.product.id, "qty": -4, "base": 3},
        )
        self.assertEqual(
            self._codes(results),
            ["ok", "serial", "lot", "ok", "changed", "zero", "zero"],
        )

    def test_start_again(self):
        self._put(self.product, 5, self.shelf_a)
        self._scan(self.shelf_a, {"product": self.product.id})
        self.app.clear_count(self.shelf_a.id)
        self.assertEqual(self._apply()["refused"], "nothing")
        self.assertEqual(self._on_hand(self.product, self.shelf_a), 5)

    def test_undo_a_count(self):
        """The first scan taken back is not a count of 0, and a colleague's count stays."""
        self._put(self.product, 5, self.shelf_a)
        mine = self._scan(self.shelf_a, {"product": self.product.id})
        self._undo(self.shelf_a, *mine)
        self.assertEqual(self._apply()["refused"], "nothing")
        self._scan(self.shelf_a, {"product": self.product.id, "qty": 4}, user=self.mate)
        refused = self._scan(self.shelf_a, {"product": self.lotted.id})
        self._undo(self.shelf_a, *refused)
        mine = self._scan(self.shelf_a, {"product": self.product.id})
        self._undo(self.shelf_a, *mine)
        self._undo(self.shelf_a, *mine)
        self.assertTrue(self._apply()["done"])
        self.assertEqual(self._on_hand(self.product, self.shelf_a), 4)

    def test_undo_of_what_is_gone(self):
        """Typed over, cleared or applied: the scan is in the total, and taking it back would take
        a colleague's piece."""
        scan = {"product": self.product.id}
        typed = {**scan, "kind": "set", "qty": 14, "base": 1}
        for gone in ("typed", "cleared", "applied"):
            mine = self._scan(self.shelf_a, scan)
            if gone == "typed":
                self._scan(self.shelf_a, typed, user=self.mate)
            else:
                if gone == "cleared":
                    self.app.with_user(self.mate).clear_count(self.shelf_a.id, True)
                else:
                    self.app.with_user(self.mate).apply_count(self.shelf_a.id)
                self._scan(self.shelf_a, {**scan, "qty": 14}, user=self.mate)
            with self.subTest(gone):
                self.assertEqual(
                    self._codes(self._undo(self.shelf_a, *mine)), ["changed"]
                )
                self.app.apply_count(self.shelf_a.id)
                self.assertEqual(self._on_hand(self.product, self.shelf_a), 14)

    def test_moved_while_offline(self):
        """Ten counted without a connection, four of them delivered before the count came in:
        applying it would silently put those four back."""
        self._put(self.product, 10, self.shelf_a)
        self._put(self.product, -4, self.shelf_a)
        counted = {"product": self.product.id, "expected": 10}
        self.assertEqual(
            self._codes(self._scan(self.shelf_a, {**counted, "qty": 9}, counted)),
            ["ok", "ok"],
        )
        self.assertEqual(self._apply()["ask"], "moved")
        self.assertEqual(self._on_hand(self.product, self.shelf_a), 6)
        self._apply(moved="keep")
        self.assertEqual(self._on_hand(self.product, self.shelf_a), 10)

    def test_typed_while_offline(self):
        self._put(self.product, 10, self.shelf_a)
        self._put(self.product, -4, self.shelf_a)
        typed = {"kind": "set", "product": self.product.id, "qty": 10, "base": 0}
        self._scan(self.shelf_a, {**typed, "expected": 10})
        self.assertEqual(self._apply()["ask"], "moved")

    def test_serial_beside_the_package(self):
        """Odoo takes a serial number once per location: not in a package while it lies loose there."""
        lot = self.env["stock.lot"].create({"name": "S1", "product_id": self.serial.id})
        self._put(self.serial, 1, self.shelf_a, lot_id=lot)
        pack = self.env["stock.package"].create({"name": "PACK1"})
        scan = {"product": self.serial.id, "lot_name": "S1"}
        [refused] = self._scan(
            self.shelf_a, {**scan, "package": pack.id, "yes": ["serial"]}
        )
        self.assertEqual(refused["code"], "serial")
        self.assertEqual(self._codes(self._scan(self.shelf_a, scan)), ["ok"])

    def test_serial_somewhere_else(self):
        """Counted here while Odoo has it on another shelf: asked first, with where it is."""
        lot = self.env["stock.lot"].create({"name": "S1", "product_id": self.serial.id})
        self._put(self.serial, 1, self.shelf_b, lot_id=lot)
        scan = {"product": self.serial.id, "lot_name": "S1"}
        [refused] = self._scan(self.shelf_a, scan)
        self.assertEqual(refused["code"], "serial")
        self.assertIn(self.shelf_b.name, refused["message"])
        found = self.app.find("stock.location", self.shelf_a.id, ["S1"])
        self.assertIn(self.shelf_b.name, found["serials"][lot.id])
        self.assertEqual(
            self._codes(self._scan(self.shelf_a, {**scan, "yes": ["serial"]})), ["ok"]
        )

    def test_blind_count_tells_no_quantity(self):
        self._put(self.product, 5, self.shelf_a)
        self._put(self.other, 47, self.shelf_a)
        self._scan(self.shelf_a, {"product": self.product.id})
        self.assertIn("47", self._apply()["names"][0])
        self.env.company.pan_barcode_blind = True
        [name] = self._apply()["names"]
        self.assertIn(self.other.name, name)
        self.assertNotIn("47", name)

    def test_start_again_asks_for_a_colleague(self):
        self._scan(self.shelf_a, {"product": self.product.id}, user=self.mate)
        self._scan(self.shelf_a, {"product": self.other.id})
        asked = self.app.clear_count(self.shelf_a.id)
        self.assertEqual((asked["ask"], len(asked["names"])), ("others", 1))
        self.assertIn(self.mate.name, asked["names"][0])
        self.assertEqual(self._apply()["done"], True)
        self._scan(self.shelf_a, {"product": self.product.id}, user=self.mate)
        self.app.clear_count(self.shelf_a.id, True)
        self.assertEqual(self._apply()["refused"], "nothing")
