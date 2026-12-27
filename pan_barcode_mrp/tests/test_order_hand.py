# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo.tests import tagged

from .common import OrderCase


@tagged("post_install", "-at_install")
class TestOrderHand(OrderCase):
    """By hand on an order, and what its operation type wants scanned."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls._put(cls.product, 10, cls.shelf_a)

    def _set(self, **settings):
        self.make.write(
            {f"pan_barcode_{name}": value for name, value in settings.items()}
        )

    def _products(self, order, text=""):
        found = self.app.search_products(order._name, order.id, text)
        return {product["name"] for product in found["products"]}

    def test_lists(self):
        order = self._order(qty=1)
        self.assertIn("Nut", self._products(order, "nut"))
        lots = self.app.search_lots(order._name, order.id, self.lotted.id)["lots"]
        self.assertEqual([(lot["name"], lot["qty"]) for lot in lots], [("GLUE-1", 20)])
        for side in ("source", "dest"):
            found = self.app.search_locations(order._name, order.id, side)
            self.assertIn(self.shelf_a.id, found["locations"])
        # Nothing else can go in when the bill of materials says so.
        self.bom.consumption = "strict"
        strict = self._order(qty=1)
        self.assertEqual(self._products(strict, "nut"), set())
        self.assertEqual(self._products(strict), {"Bolt", "Glue", "Table"})
        answer = self.app.create_product(
            order._name, order.id, {"name": "New", "barcode": "NEW-1"}
        )
        self.assertEqual(answer["refused"], "rights")

    def test_by_hand(self):
        """Component, finished product, lot, location: optional takes it, required does not."""
        bolt = self._add(self.product, location=self.stock.id)
        kinds = {
            "product": ("product", bolt),
            "lot": ("tracking", self._add(self.lotted, 0.5, lot_name="GLUE-1")),
            "source": ("source", {**bolt, "here": self.stock.id}),
            "dest": ("destination", self._add(self.table)),
        }
        for hand, (setting, piece) in kinds.items():
            with self.subTest(hand=hand):
                order = self._order(qty=3)
                self._set(**{setting: "required"})
                results = self._scan(order, {**piece, "hand": [hand]}, piece)
                self.assertEqual(self._codes(results), ["hand", "ok"])
                self._set(**{setting: "optional"})
                results = self._scan(order, {**piece, "hand": [hand]})
                self.assertEqual(self._codes(results), ["ok"])

    def test_scrap(self):
        """Scrap is work like any other: nothing by hand and nothing from another shelf."""
        order = self._order(qty=1)
        self._set(product="required", source="required")
        piece = {
            "kind": "scrap",
            **self._add(self.product, location=self.shelf_a.id),
        }
        here = {"here": self.shelf_a.id}
        results = self._scan(
            order,
            {**piece, **here, "hand": ["product"]},
            piece,
            {**piece, "here": self.shelf_b.id},
            {**piece, **here},
        )
        self.assertEqual(self._codes(results), ["hand", "source", "source", "ok"])
        self.assertEqual(self._on_hand(self.product, self.shelf_a), 9)

    def test_source_first(self):
        """Only for components: what is made comes out of the production."""
        order = self._order(qty=2)
        self._set(source="required")
        bolt = self._add(self.product, location=self.stock.id)
        results = self._scan(
            order, bolt, {**bolt, "here": self.stock.id}, self._add(self.table)
        )
        self.assertEqual(self._codes(results), ["source", "ok", "ok"])

    def test_destination_and_package(self):
        order = self._order(qty=1)
        self._set(destination="required", pack="required")
        [made] = self._scan(order, self._add(self.table))
        answers = {"components": True}
        self.assertEqual(self._close(order, **answers)["refused"], "unpacked")
        self._scan(order, {"kind": "pack", "name": "P-1", "of": [made["uid"]]})
        self.assertEqual(self._close(order, **answers)["refused"], "unplaced")
        self._place(order, self.shelf_b, made)
        self.assertTrue(self._close(order, **answers)["done"])
        self.assertEqual(self._on_hand(self.table, self.shelf_b), 1)

    def test_rules(self):
        """Products not on the order, more than asked, typing, and validating without a scan."""
        order = self._order(qty=1)
        nut = self._add(self.other, location=self.stock.id, yes=["extra", "stock"])
        more = self._add(self.table, 2, yes=["over"])
        typed = {"kind": "set", **self._add(self.table, 1)}
        self._set(extra="refuse", over="refuse", typing=False, all=False)
        results = self._scan(order, nut, more, typed)
        self.assertEqual(self._codes(results), ["extra", "over", "typing"])
        self.assertEqual(self._close(order, all=True)["refused"], "nothing")
        self._set(extra="ask", over="ask", typing=True, all=True)
        self.assertEqual(self._codes(self._scan(order, nut, more)), ["ok", "ok"])

    def test_other_lot(self):
        other = self._lot(self.lotted, "GLUE-2")
        self._put(self.lotted, 5, self.shelf_b, lot_id=other)
        order = self._order(qty=1)
        glue = self._add(
            self.lotted,
            0.5,
            lot_name="GLUE-2",
            location=self.shelf_b.id,
            yes=["lot"],
        )
        self._set(lot="refuse")
        self.assertEqual(self._codes(self._scan(order, glue)), ["lot"])
        self._set(lot="ask")
        self.assertEqual(self._codes(self._scan(order, glue)), ["ok"])
