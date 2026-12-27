# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo.tests import tagged

from .common import BarcodeCase


@tagged("post_install", "-at_install")
class TestFilter(BarcodeCase):
    """Scanning on the list of an operation type: what waits there with it."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.warehouse.out_type_id.auto_batch = False
        cls._put(cls.product, 10)
        cls.one, cls.two = (
            cls._transfer("outgoing", (cls.product, 1)) for _i in range(2)
        )
        cls.nuts = cls._transfer("outgoing", (cls.other, 1))
        cls.receipt = cls._transfer("incoming", (cls.product, 1))

    def _found(self, code):
        found = self.app.scan([code], self.warehouse.out_type_id.id)
        cards = found.get("transfers") or [found]
        return found["kind"], {card.get("id") for card in cards}

    def test_product(self):
        self.assertEqual(
            self._found(self.product.barcode), ("list", {self.one.id, self.two.id})
        )
        self.assertEqual(self._found(self.other.barcode), ("document", {self.nuts.id}))

    def test_package(self):
        pallet, box = self.env["stock.package"].create(
            [{"name": "PALLET-F"}, {"name": "BOX-F"}]
        )
        box.parent_package_id = pallet
        self._put(self.serial, 1, package_id=box)
        self.serial.tracking = "none"
        packed = self._transfer("outgoing", (self.serial, 1))
        self.assertEqual(packed.move_line_ids.package_id, box)
        for name in ("BOX-F", "PALLET-F"):
            self.assertEqual(self._found(name), ("document", {packed.id}))

    def test_transfer(self):
        self.assertEqual(self._found(self.one.name), ("document", {self.one.id}))
        self.one.origin = self.two.origin = "SO-F"
        self.assertEqual(self._found("SO-F"), ("list", {self.one.id, self.two.id}))

    def test_nothing_waits(self):
        """Then it is as on the first screen."""
        self.assertEqual(
            self._found(self.receipt.name), ("document", {self.receipt.id})
        )
        self.assertEqual(self._found(self.shelf_a.barcode)[0], "info")
        self.assertEqual(self._found("NO-SUCH")[0], "none")
