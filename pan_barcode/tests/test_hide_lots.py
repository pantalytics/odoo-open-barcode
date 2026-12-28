# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
import json

from odoo.tests import tagged

from .common import BarcodeCase


@tagged("post_install", "-at_install")
class TestHideLots(BarcodeCase):
    """Hide Reserved Lots: nowhere is said which one was reserved."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.lots = cls.env["stock.lot"].create(
            [{"name": name, "product_id": cls.lotted.id} for name in ("ONE", "TWO")]
        )
        for lot in cls.lots:
            cls._put(cls.lotted, 5, lot_id=lot)
        cls.type = cls.warehouse.out_type_id
        cls.type.pan_barcode_hide_lots = True
        cls.delivery = cls._transfer("outgoing", (cls.lotted, 5))
        cls.reserved = cls.delivery.move_line_ids.lot_id
        cls.free = cls.lots - cls.reserved

    def _piece(self, lot, **more):
        return {"product": self.lotted.id, "lot_name": lot.name, "qty": 2, **more}

    def test_payload(self):
        self.assertEqual(len(self.reserved), 1)
        payload = self.app.open_document(self.delivery._name, self.delivery.id)
        self.assertTrue(payload["settings"]["type"]["hide_lots"])
        waiting = [line for line in payload["lines"] if not line["picked"]]
        self.assertEqual(
            [(line["lot"], line["lot_name"]) for line in waiting], [(False, "")]
        )
        # Both lots are in stock; no difference between them says which one it is.
        self.assertEqual({quant["qty"] for quant in payload["stock"]}, {5})
        self.type.pan_barcode_hide_lots = False
        payload = self.app.open_document(self.delivery._name, self.delivery.id)
        self.assertEqual(payload["lines"][0]["lot_name"], self.reserved.name)

    def test_only_reserved(self):
        """A reserved lot that is not in the stock that is sent, is not sent at all."""
        self.env["stock.quant"].search(
            [("lot_id", "=", self.reserved.id)]
        ).sudo().quantity = 0
        payload = self.app.open_document(self.delivery._name, self.delivery.id)
        self.assertNotIn(self.reserved.name, json.dumps(payload))

    def test_other_lot(self):
        """Another one than reserved is no question; it is what goes out."""
        [result] = self._scan(self.delivery, self._piece(self.free, qty=5))
        self.assertTrue(result["ok"])
        self.app.validate(self.delivery._name, self.delivery.id)
        self.assertEqual(
            [
                self._on_hand(self.lotted, lot_id=lot)
                for lot in (self.reserved, self.free)
            ],
            [5, 0],
        )

    def test_refused(self):
        self.type.pan_barcode_lot = "refuse"
        answer = self.app.save(
            self.delivery._name,
            self.delivery.id,
            [{"uid": "r", "kind": "add", **self._piece(self.free, yes=["lot"])}],
        )
        self.assertEqual(answer["results"][0]["code"], "lot")
        self.assertNotIn(self.reserved.name, answer["results"][0]["message"])
        self.assertEqual(answer["part"]["lines"][0]["lot_name"], "")
        [result] = self._scan(self.delivery, self._piece(self.reserved))
        self.assertTrue(result["ok"])

    def test_first_screen(self):
        """Scanning lots there does not tell either which one a transfer waits for."""
        for lot in self.lots:
            self.assertEqual(self.app.scan([lot.name])["transfers"], [])
        self._scan(self.delivery, self._piece(self.free))
        found = self.app.scan([self.free.name])["transfers"]
        self.assertEqual([card["id"] for card in found], self.delivery.ids)
        self.type.pan_barcode_hide_lots = False
        found = self.app.scan([self.reserved.name])["transfers"]
        self.assertEqual([card["id"] for card in found], self.delivery.ids)
