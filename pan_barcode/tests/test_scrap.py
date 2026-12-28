# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from uuid import uuid4

from odoo.tests import tagged

from .common import BarcodeCase


@tagged("post_install", "-at_install")
class TestScrap(BarcodeCase):
    """Every booking is compared with what the quants and the scraps of Odoo say after it."""

    def _scrap(self, document, product, qty=1, **more):
        return self._scan(
            document, {"kind": "scrap", "product": product.id, "qty": qty, **more}
        )

    def _there(self, product, location, **more):
        quants = self.env["stock.quant"].search(
            [("product_id", "=", product.id), ("location_id", "=", location.id)]
            + [(name, "=", record.id) for name, record in more.items()]
        )
        return sum(quants.mapped("quantity"))

    def _scrapped(self, picking):
        scraps = self.env["stock.scrap"].search([("picking_id", "=", picking.id)])
        self.assertEqual(set(scraps.mapped("state")) - {"done"}, set())
        return sum(scraps.mapped("scrap_qty"))

    def test_of_a_delivery_before_it_is_done(self):
        """What is broken is off the shelf at once, what was scanned stays, the rest is reserved again."""
        self._put(self.product, 5, self.shelf_a)
        self._put(self.product, 5, self.shelf_b)
        picking = self._transfer("outgoing", (self.product, 4))
        self.assertEqual(self._waiting(picking), 4)
        place = {"location": self.shelf_a.id}
        self.assertEqual(
            self._codes(self._scrap(picking, self.product, 3, **place)), ["ok"]
        )
        self.assertEqual(self._there(self.product, self.shelf_a), 2)
        self.assertEqual(self._scrapped(picking), 3)
        # Two are left on A, so two come from B now.
        self.assertEqual((self._waiting(picking), self._picked(picking)), (4, 0))
        self.assertEqual(picking.state, "assigned")
        results = self._scan(
            picking,
            {"product": self.product.id, "location": self.shelf_a.id, "qty": 2},
            {"product": self.product.id, "location": self.shelf_b.id, "qty": 2},
            {"kind": "scrap", "product": self.product.id, "qty": 1, **place},
        )
        # The two on A are in the box of the customer.
        self.assertEqual(self._codes(results), ["ok", "ok", "stock"])
        self.assertTrue(self.app.validate(picking._name, picking.id)["done"])
        self.assertEqual(self._there(self.product, self.shelf_a), 0)
        self.assertEqual(self._there(self.product, self.shelf_b), 3)
        self.assertEqual(self._there(self.product, self.customers), 4)
        # The goods are with the customer: nothing here to scrap.
        self.assertEqual(self._codes(self._scrap(picking, self.product)), ["scrap"])

    def test_the_location_has_to_be_scanned(self):
        """The settings of the operation type hold for what is broken too."""
        self._put(self.product, 5, self.shelf_a)
        picking = self._transfer("outgoing", (self.product, 4))
        picking.picking_type_id.pan_barcode_source = "required"
        place, here = {"location": self.shelf_a.id}, {"here": self.shelf_a.id}
        results = [
            *self._scrap(picking, self.product, **place),
            *self._scrap(picking, self.product, **place, **here, hand=["source"]),
            *self._scrap(picking, self.product, **place, **here),
        ]
        self.assertEqual(self._codes(results), ["source", "hand", "ok"])
        self.assertEqual(self._scrapped(picking), 1)

    def test_box_off_its_pallet(self):
        """Odoo reserves again after a scrap, and then sees both boxes of the pallet on the transfer.
        The one that was scanned still goes by itself."""
        pallet = self.env["stock.package"].create({"name": "PALLET"})
        boxes = self.env["stock.package"].create(
            [{"name": name, "parent_package_id": pallet.id} for name in ("B1", "B2")]
        )
        self._put(self.product, 6, self.shelf_a, package_id=boxes[0])
        self._put(self.product, 2, self.shelf_a, package_id=boxes[1])
        self._put(self.product, 5, self.shelf_b)
        picking = self._transfer("outgoing", (self.product, 24))
        results = self._scan(
            picking,
            {"kind": "take", "package": boxes[0].id},
            {
                "kind": "scrap",
                "product": self.product.id,
                "location": self.shelf_b.id,
                "qty": 2,
            },
        )
        self.assertEqual(self._codes(results), ["ok", "ok"])
        self.assertFalse(boxes[0].package_dest_id)
        self.app.validate(picking._name, picking.id, {"backorder": True})
        self.assertEqual(picking.state, "done")
        self.assertEqual(self._there(self.product, self.customers), 6)
        self.assertEqual(self._there(self.product, self.shelf_a), 2)
        self.assertEqual(self._there(self.product, self.shelf_b), 3)
        self.assertEqual((boxes[1] | pallet).location_id, self.shelf_a)

    def test_sent_twice_and_not_undone(self):
        self._put(self.product, 5)
        picking = self._transfer("outgoing", (self.product, 2))
        place = {"location": self.stock.id}
        op = {"kind": "scrap", "uid": uuid4().hex, "product": self.product.id, **place}
        [first] = self._scan(picking, op)
        [again] = self._scan(picking, op)
        self.assertEqual((first["ok"], again["ok"], again["again"]), (True, True, True))
        self._undo(picking, first)
        self.assertEqual(self._there(self.product, self.stock), 4)
        self.assertEqual(self._scrapped(picking), 1)

    def test_after_a_receipt(self):
        """A receipt has nothing to scrap before it is done; after that its goods are here."""
        picking = self._transfer("incoming", (self.product, 5))
        self.assertEqual(self._codes(self._scrap(picking, self.product)), ["scrap"])
        self._scan(picking, {"product": self.product.id, "qty": 5})
        self.app.validate(picking._name, picking.id)
        place = {"location": self.stock.id}
        results = self._scan(
            picking,
            {"kind": "scrap", "product": self.product.id, "qty": 2, **place},
            {"kind": "scrap", "product": self.product.id, "qty": 4, **place},
            {"kind": "scrap", "product": self.other.id, "qty": 1, **place},
            {"product": self.product.id, "qty": 1},
        )
        self.assertEqual(self._codes(results), ["ok", "stock", "extra", "closed"])
        self.assertEqual(self._there(self.product, self.stock), 3)
        self.assertEqual((self._scrapped(picking), picking.state), (2, "done"))
        payload = self.app.open_document(picking._name, picking.id)
        self.assertEqual(sum(line["base"] for line in payload["lines"]), 5)
        self.assertEqual(sum(quant["qty"] for quant in payload["stock"]), 3)

    def test_after_a_move(self):
        """Where the goods went, not where they came from: there are others there."""
        self._put(self.product, 5, self.shelf_a)
        picking = self._transfer("internal", (self.product, 2))
        picking.move_ids.location_dest_id = self.shelf_b
        picking.location_dest_id = self.shelf_b
        self._scan(
            picking,
            {"product": self.product.id, "location": self.shelf_a.id, "qty": 2},
        )
        self.app.validate(picking._name, picking.id)
        results = self._scan(
            picking,
            {
                "kind": "scrap",
                "product": self.product.id,
                "location": self.shelf_a.id,
            },
            {
                "kind": "scrap",
                "product": self.product.id,
                "location": self.shelf_b.id,
            },
        )
        self.assertEqual(self._codes(results), ["location", "ok"])
        self.assertEqual(self._there(self.product, self.shelf_a), 3)
        self.assertEqual(self._there(self.product, self.shelf_b), 1)

    def test_lot_package_and_serial(self):
        lots = self.env["stock.lot"].create(
            [
                {"name": name, "product_id": product.id}
                for name, product in (
                    ("L1", self.lotted),
                    ("L2", self.lotted),
                    ("S1", self.serial),
                )
            ]
        )
        box = self.env["stock.package"].create({"name": "BOX-1"})
        self._put(self.lotted, 5, lot_id=lots[0], package_id=box)
        self._put(self.lotted, 5, lot_id=lots[1])
        self._put(self.serial, 1, lot_id=lots[2])
        picking = self._transfer("outgoing", (self.lotted, 2), (self.serial, 1))
        place = {"location": self.stock.id}
        glue = {"kind": "scrap", "product": self.lotted.id, "qty": 2, **place}
        drill = {"kind": "scrap", "product": self.serial.id, **place}
        results = self._scan(
            picking,
            glue,
            {**glue, "lot_name": "L1"},
            {**glue, "lot_name": "L9"},
            {**glue, "lot_name": "L1", "package": box.id},
            {**drill, "lot_name": "S1", "qty": 2},
            {**drill, "lot_name": "S1", "qty": 1},
        )
        codes = self._codes(results)
        self.assertEqual(
            (codes[0], codes[1], codes[3:]),
            ("lot", "stock", ["ok", "serial", "ok"]),
        )
        self.assertFalse(results[2]["ok"])
        self.assertFalse(self.env["stock.lot"].search([("name", "=", "L9")]))
        self.assertEqual(self._there(self.lotted, self.stock, lot_id=lots[0]), 3)
        self.assertEqual(self._there(self.lotted, self.stock, lot_id=lots[1]), 5)
        self.assertEqual(self._there(self.serial, self.stock), 0)

    def test_the_next_scan_is_not_on_the_scrap(self):
        """With only the scrap of a product left, a new scan of it gets a move of its own."""
        self._put(self.product, 5)
        picking = self._transfer("internal")
        place = {"location": self.stock.id}
        [scanned] = self._scan(picking, {"product": self.product.id, **place})
        self.assertEqual(
            self._codes(self._scrap(picking, self.product, 1, **place)), ["ok"]
        )
        self._undo(picking, scanned)
        [again] = self._scan(picking, {"product": self.product.id, "qty": 2, **place})
        self.assertTrue(again["ok"])
        lines = picking.move_line_ids.filtered(lambda line: not line.move_id.scrap_id)
        self.assertEqual(sum(lines.mapped("quantity")), 2)
        self.assertNotIn("done", lines.move_id.mapped("state"))
        self.assertEqual(self._there(self.product, self.stock), 4)

    def test_only_scrap_is_not_scanned(self):
        """On the first screen a transfer with only scrap was not started."""
        self._put(self.product, 5)
        picking = self._transfer("outgoing", (self.product, 2))
        self._scrap(picking, self.product, 1, location=self.stock.id)
        cards = self.app.transfers(picking.picking_type_id.id)["transfers"]
        [card] = [card for card in cards if card["id"] == picking.id]
        self.assertEqual((card["lines"], card["started"]), (1, False))
        self.assertEqual(self.app.validate(picking._name, picking.id)["ask"], "all")

    def test_cancelled(self):
        self._put(self.product, 5)
        picking = self._transfer("outgoing", (self.product, 2))
        picking.action_cancel()
        self.assertEqual(
            self._codes(self._scrap(picking, self.product, location=self.stock.id)),
            ["closed"],
        )
        self.assertEqual(self._there(self.product, self.stock), 5)

    def test_what_a_count_hides(self):
        """A blind count hides what Odoo has: the screen of a scrap is told that it is hidden, and a
        refusal does not say it."""
        self._put(self.product, 41739, self.shelf_a)
        picking = self._transfer("outgoing", (self.product, 1))
        for blind in (False, True):
            self.env.company.pan_barcode_blind = blind
            with self.subTest(blind=blind):
                payload = self.app.open_document(picking._name, picking.id)
                self.assertEqual(
                    [quant.get("hidden", False) for quant in payload["stock"]], [blind]
                )
                [refused] = self._scrap(
                    picking, self.product, 50000, location=self.shelf_a.id
                )
                self.assertEqual(refused["code"], "stock")
                self.assertNotIn("41739", refused["message"])

    def test_not_what_a_colleague_has(self):
        """What was scanned for another delivery is in stock until that is validated, and not on the
        shelf any more. Before, the scrap took it and the stock went under zero."""
        self._put(self.product, 6, self.shelf_a)
        mine, other = (
            self._transfer("outgoing", (self.product, qty)) for qty in (1, 5)
        )
        place = {"location": self.shelf_a.id}
        self._scan(other, {"product": self.product.id, "qty": 5, **place})
        results = [
            *self._scrap(mine, self.product, 2, **place),
            *self._scrap(mine, self.product, 1, **place),
        ]
        self.assertEqual(self._codes(results), ["stock", "ok"])
        self.assertTrue(self.app.validate(other._name, other.id)["done"])
        self.assertEqual(self._there(self.product, self.shelf_a), 0)
