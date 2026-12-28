# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo.addons.pan_barcode.tests.common import BarcodeCase
from odoo.tests import tagged


@tagged("post_install", "-at_install")
class TestBox(BarcodeCase):
    """Picking for two transfers at once, each in the box that is on its lines already."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls._put(cls.product, 10)
        cls.warehouse.out_type_id.auto_batch = False
        cls.one, cls.two = (
            cls._transfer("outgoing", (cls.product, 3)) for _i in range(2)
        )
        cls.box_one, cls.box_two, cls.other_box = cls.env["stock.package"].create(
            [{"name": name} for name in ("BOX-1", "BOX-2", "BOX-3")]
        )
        cls.one.move_line_ids.result_package_id = cls.box_one
        cls.two.move_line_ids.result_package_id = cls.box_two
        cls.batch = cls.env["stock.picking.batch"].create(
            {
                "picking_type_id": cls.warehouse.out_type_id.id,
                "picking_ids": [(6, 0, (cls.one | cls.two).ids)],
            }
        )
        cls.batch.action_confirm()

    def _piece(self, picking, box, **more):
        return {
            "product": self.product.id,
            "picking": picking.id,
            "location": self.stock.id,
            "box": box.id,
            "result": box.id,
            **more,
        }

    def _boxes(self, picked):
        lines = self.batch.move_line_ids.filtered(lambda line: line.picked == picked)
        found = {}
        for line in lines:
            key = (line.picking_id, line.result_package_id.name)
            found[key] = found.get(key, 0) + line.quantity_product_uom
        return found

    def test_goes_in_it(self):
        self._scan(
            self.batch,
            self._piece(self.one, self.box_one, qty=3),
            self._piece(self.two, self.box_two, qty=2),
        )
        self.assertEqual(
            self._boxes(True), {(self.one, "BOX-1"): 3, (self.two, "BOX-2"): 2}
        )
        self.assertEqual(self._boxes(False), {(self.two, "BOX-2"): 1})
        self._scan(self.batch, self._piece(self.two, self.box_two))
        self.assertTrue(self.app.validate(self.batch._name, self.batch.id)["done"])
        for box in (self.box_one, self.box_two):
            self.assertEqual(sum(box.quant_ids.mapped("quantity")), 3)
            self.assertEqual(box.location_id, self.customers)

    def test_undo(self):
        """It waits for its box again, also when it went in another one."""
        results = self._scan(
            self.batch,
            self._piece(self.one, self.box_one, qty=2),
            self._piece(self.two, self.box_two),
        )
        [packed] = self._scan(
            self.batch,
            {"kind": "pack", "package": self.other_box.id, "of": [results[0]["uid"]]},
        )
        self.assertTrue(packed["ok"])
        self.assertEqual(
            self._boxes(True), {(self.one, "BOX-3"): 2, (self.two, "BOX-2"): 1}
        )
        self._undo(self.batch, *results)
        self.assertEqual(self._boxes(True), {})
        self.assertEqual(
            self._boxes(False), {(self.one, "BOX-1"): 3, (self.two, "BOX-2"): 3}
        )

    def test_confirm(self):
        """Scanning the box itself changes nothing. After it, another one is refused as ever."""
        [result] = self._scan(self.batch, self._piece(self.one, self.box_one))
        pack = {"kind": "pack", "of": [result["uid"]]}
        [same] = self._scan(self.batch, {**pack, "package": self.box_one.id})
        self.assertTrue(same["ok"])
        self.assertEqual(self._boxes(True), {(self.one, "BOX-1"): 1})
        both = self._scan(
            self.batch,
            self._piece(self.one, self.box_one),
            self._piece(self.two, self.box_two),
        )
        [refused] = self._scan(
            self.batch,
            {"kind": "pack", "package": self.other_box.id, "of": self._uids(both)},
        )
        self.assertEqual(refused["code"], "package")
        self.assertEqual(
            self._boxes(True), {(self.one, "BOX-1"): 2, (self.two, "BOX-2"): 1}
        )

    def test_checked(self):
        """One box for two transfers, or one that stands on a shelf, is refused."""
        standing = self.env["stock.package"].create({"name": "BOX-S"})
        self._put(self.other, 1, self.shelf_a, package_id=standing)
        results = self._scan(
            self.batch,
            self._piece(self.one, self.box_one),
            self._piece(self.two, self.box_one),
            self._piece(self.two, standing),
            {**self._piece(self.two, self.box_two), "picking": False},
            {**self._piece(self.two, self.box_two), "box": False},
        )
        self.assertEqual(
            self._codes(results), ["ok", "package", "package", "package", "ok"]
        )
        self.assertEqual(
            self._boxes(True), {(self.one, "BOX-1"): 1, (self.two, False): 1}
        )

    def test_typed(self):
        typed = {**self._piece(self.one, self.box_one), "kind": "set", "base": 0}
        [result] = self._scan(self.batch, {**typed, "qty": 2})
        self.assertTrue(result["ok"])
        self.assertEqual(self._boxes(True), {(self.one, "BOX-1"): 2})
        self._scan(self.batch, {**typed, "qty": 0, "base": 2})
        self.assertEqual(self._boxes(True), {})
        self.assertEqual(self._boxes(False)[self.one, "BOX-1"], 3)

    def test_filter(self):
        """On the list of the operation type: the batch that has it, and the transfer itself."""
        other = self._transfer("outgoing", (self.other, 1))
        for code in (self.one.name, "BOX-1"):
            found = self.app.scan([code], self.warehouse.out_type_id.id)
            self.assertEqual(
                [(card["model"], card["id"]) for card in found["transfers"]],
                [(self.batch._name, self.batch.id), (self.one._name, self.one.id)],
            )
        found = self.app.scan([self.product.barcode], self.warehouse.out_type_id.id)
        self.assertEqual(len(found["transfers"]), 3)
        for code, record in ((self.batch.name, self.batch), (other.name, other)):
            found = self.app.scan([code], self.warehouse.out_type_id.id)
            self.assertEqual((found["model"], found["id"]), (record._name, record.id))

    def test_scrap(self):
        """Odoo reserves somewhere else what was there: the box that was planned stays."""
        shelves = self.shelf_a | self.shelf_b
        for shelf in shelves:
            self._put(self.product, 4, shelf)
        [scrapped] = self._scan(
            self.batch,
            {
                "kind": "scrap",
                "product": self.product.id,
                "qty": 9,
                "location": self.stock.id,
            },
        )
        self.assertTrue(scrapped["ok"])
        lines = self.batch.move_line_ids
        self.assertTrue(lines.location_id & shelves)
        self.assertEqual(
            self._boxes(False), {(self.one, "BOX-1"): 3, (self.two, "BOX-2"): 3}
        )
