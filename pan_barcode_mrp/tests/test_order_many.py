# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo.tests import tagged

from .common import OrderCase


@tagged("post_install", "-at_install")
class TestOrderMany(OrderCase):
    """One code with several numbers on an order, and reserved lots that are not told."""

    def _many(self, *parts):
        return {"kind": "many", "scans": [{"kind": "add", **part} for part in parts]}

    def test_used_and_made(self):
        parts = [self._lot(self.serial, f"PART-{at}") for at in range(3)]
        for lot in parts:
            self._put(self.serial, 1, lot_id=lot)
        machine = self._product("Machine", tracking="serial")
        self._bom(machine, (self.serial, 1))
        order = self._order(machine, qty=2)
        used = [
            self._add(self.serial, lot_name=f"PART-{at}", yes=["lot"]) for at in (0, 2)
        ]
        made = [self._add(machine, lot_name=f"MADE-{at}") for at in range(2)]
        [wrong] = self._scan(order, self._many(*used, *made, made[0]))
        self.assertFalse(wrong["ok"])
        self.assertIn("MADE-0", wrong["message"])
        self.assertFalse(self._lines(order, self.serial) | self._lines(order, machine))
        [result] = self._scan(order, self._many(*used, *made))
        self.assertTrue(result["ok"])
        self.assertEqual(order.qty_producing, 2)
        self._undo(order, result)
        self.assertEqual(order.qty_producing, 0)
        self._scan(order, self._many(*used, *made))
        self.assertTrue(self._close(order)["done"])
        self.assertEqual(self._used(order, self.serial), 2)
        self.assertEqual(
            [self._on_hand(self.serial, lot_id=lot) for lot in parts], [0, 1, 0]
        )
        lots = self.env["stock.lot"].search([("product_id", "=", machine.id)])
        self.assertEqual(sorted(lots.mapped("name")), ["MADE-0", "MADE-1"])
        self.assertEqual([self._on_hand(machine, lot_id=lot) for lot in lots], [1, 1])

    def test_hidden_lot(self):
        self.make.pan_barcode_hide_lots = True
        order = self._order(qty=2)
        payload = self.app.open_document(order._name, order.id)
        names = {line["lot_name"] for line in payload["lines"]}
        self.assertEqual(names, {""})
        self.assertNotIn(
            order.id, [card["id"] for card in self.app.scan(["GLUE-1"])["transfers"]]
        )
        self._scan(order, self._add(self.lotted, 1, lot_name="GLUE-1"))
        payload = self.app.open_document(order._name, order.id)
        self.assertIn("GLUE-1", {line["lot_name"] for line in payload["lines"]})
