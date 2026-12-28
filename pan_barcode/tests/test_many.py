# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo.exceptions import UserError
from odoo.tests import tagged

from .common import BarcodeCase


@tagged("post_install", "-at_install")
class TestMany(BarcodeCase):
    """One barcode with several in it: all of it or nothing, once, and taken back at once."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.env["ir.config_parameter"].set_param("stock.barcode_separator", ",")

    def _many(self, product, names, **more):
        parts = [
            {"kind": "add", "product": product.id, "lot_name": name, "qty": 1, **more}
            for name in names
        ]
        return {"kind": "many", "scans": parts}

    def _numbers(self, picking):
        """What is on hand, per serial number, straight from the table."""
        self.env.flush_all()
        self.env.cr.execute(
            """SELECT lot.name, sum(quant.quantity) FROM stock_quant quant
                 JOIN stock_lot lot ON lot.id = quant.lot_id
                 JOIN stock_location place ON place.id = quant.location_id
                WHERE place.parent_path LIKE %s AND quant.quantity != 0 GROUP BY lot.name""",
            [self.stock.parent_path + "%"],
        )
        return dict(self.env.cr.fetchall())

    def test_receive(self):
        """Twenty new numbers in one code: twenty in stock, one of each."""
        names = [f"SN{at}" for at in range(20)]
        receipt = self._transfer("incoming", (self.serial, 20))
        scan = {"uid": "many-1", **self._many(self.serial, names)}
        [result] = self._scan(receipt, scan)
        self.assertTrue(result["ok"])
        self.assertEqual(len(result["booked"]), 20)
        [again] = self._scan(receipt, scan)
        self.assertTrue(again["again"])
        self.assertEqual((self._picked(receipt), self._waiting(receipt)), (20, 0))
        self.assertTrue(self.app.validate(receipt._name, receipt.id)["done"])
        self.assertEqual(self._numbers(receipt), dict.fromkeys(names, 1))

    def test_by_hand(self):
        """What may not be entered by hand may not in a code with several in it either."""
        receipt = self._transfer("incoming", (self.serial, 2))
        receipt.picking_type_id.pan_barcode_tracking = "required"
        [result] = self._scan(
            receipt, self._many(self.serial, ["A", "B"], hand=["lot"])
        )
        self.assertEqual(result["code"], "hand")
        self.assertEqual(self._picked(receipt), 0)
        [result] = self._scan(receipt, self._many(self.serial, ["A", "B"]))
        self.assertTrue(result["ok"])

    def test_all_or_nothing(self):
        """One of them was scanned before, or is twice in it: that one is named, nothing is booked."""
        receipt = self._transfer("incoming", (self.serial, 5))
        self._scan(receipt, {"product": self.serial.id, "lot_name": "B"})
        for names in (["A", "B", "C"], ["D", "D"]):
            with self.subTest(names=names):
                [result] = self._scan(receipt, self._many(self.serial, names))
                self.assertEqual(result["code"], "serial")
                self.assertIn(f"{names[1]} was already scanned.", result["message"])
                self.assertIn("Nothing of this barcode", result["message"])
        lines = receipt.move_line_ids.filtered("picked")
        self.assertEqual(lines.mapped("lot_name"), ["B"])
        self.assertEqual((self._picked(receipt), self._waiting(receipt)), (1, 4))

    def test_sentences(self):
        picking = self._transfer("outgoing", (self.product, 1))
        picking.picking_type_id.pan_barcode_source = "required"
        many = {"kind": "many", "scans": [{"product": self.product.id, "qty": 1}]}
        [refused] = self._scan(picking, many)
        self.assertEqual(
            refused["message"],
            "Scan the location first. Nothing of this barcode was counted.",
        )

    def test_undo(self):
        receipt = self._transfer("incoming", (self.serial, 3), (self.product, 4))
        many = self._many(self.serial, ["A", "B", "C"])
        many["scans"].append({"kind": "add", "product": self.product.id, "qty": 3})
        [result] = self._scan(receipt, many)
        self.assertEqual((self._picked(receipt), self._waiting(receipt)), (6, 1))
        self._undo(receipt, result)
        self.assertEqual((self._picked(receipt), self._waiting(receipt)), (0, 7))

    def test_place_and_pack(self):
        receipt = self._transfer("incoming", (self.serial, 3))
        [result] = self._scan(receipt, self._many(self.serial, ["A", "B", "C"]))
        [placed] = self._place(receipt, self.shelf_a, result)
        [packed] = self._scan(
            receipt, {"kind": "pack", "name": "BOX", "of": [result["uid"]]}
        )
        self.assertEqual(self._codes([placed, packed]), ["ok", "ok"])
        self.app.validate(receipt._name, receipt.id)
        quants = self.env["stock.quant"].search([("location_id", "=", self.shelf_a.id)])
        self.assertEqual(sorted(quants.lot_id.mapped("name")), ["A", "B", "C"])
        self.assertEqual(quants.package_id.name, "BOX")

    def test_deliver(self):
        """Serial numbers from two shelves, and one that is not there: nothing is taken."""
        for name, shelf in (("A", self.shelf_a), ("B", self.shelf_b)):
            lot = self.env["stock.lot"].create(
                {"name": name, "product_id": self.serial.id}
            )
            self._put(self.serial, 1, shelf, lot_id=lot)
        delivery = self._transfer("outgoing", (self.serial, 2))
        parts = self._many(self.serial, ["A", "B"])
        parts["scans"][0]["location"] = self.shelf_a.id
        parts["scans"][1]["location"] = self.shelf_b.id
        wrong = {"kind": "many", "scans": [*parts["scans"], {**parts["scans"][0]}]}
        wrong["scans"][2]["lot_name"] = "NONE"
        results = self._scan(delivery, wrong, parts)
        self.assertEqual(self._codes(results), ["lot", "ok"])
        self.app.validate(delivery._name, delivery.id)
        self.assertEqual(self._numbers(delivery), {})

    def test_count(self):
        many = self._many(self.serial, ["A", "B", "C"], expected=0)
        [result] = self._scan(self.shelf_a, many)
        self.assertTrue(result["ok"])
        [twice] = self._scan(self.shelf_a, self._many(self.serial, ["D", "A"]))
        self.assertEqual(twice["code"], "serial")
        self._undo(self.shelf_a, result)
        self._scan(self.shelf_a, self._many(self.serial, ["A", "C"], expected=0))
        self.assertTrue(self.app.apply_count(self.shelf_a.id, {"rest": "keep"})["done"])
        self.assertEqual(self._numbers(None), {"A": 1, "C": 1})

    def test_from_a_device(self):
        """No undo, package or another list in it, and no other transfer."""
        receipt, other = (
            self._transfer("incoming", (self.serial, 5)) for _i in range(2)
        )
        parts = self._many(self.serial, ["A"])["scans"]
        results = self._scan(
            receipt,
            {"kind": "many", "scans": []},
            {"kind": "many", "scans": "A"},
            {"kind": "many", "scans": parts * 1001},
            {"kind": "many", "scans": [{"kind": "many", "scans": parts}]},
            self._many(self.serial, ["A"], dest=self.customers.id),
        )
        self.assertEqual(self._codes(results).count("ok"), 0)
        self.assertEqual((self._picked(receipt), self._picked(other)), (0, 0))

    def test_found_at_once(self):
        """The screen asks about all numbers in one question."""
        lots = self.env["stock.lot"].create(
            [{"name": f"N{at}", "product_id": self.serial.id} for at in range(120)]
        )
        self._put(self.serial, 1, lot_id=lots[0])
        receipt = self._transfer("incoming", (self.product, 1))
        codes = ["X", self.serial.barcode, *lots.mapped("name")]
        found = self.app.find(receipt._name, receipt.id, codes)
        self.assertEqual(len(found["records"]["lots"]), 120)
        self.assertEqual(list(found["serials"]), [lots[0].id])
        settings = self.app.open_document(receipt._name, receipt.id)["settings"]
        self.assertEqual(settings["separator"], ",")

    def test_waits_on_the_device(self):
        """Opened again while the code still waits: its products go along."""
        receipt = self._transfer("incoming", (self.product, 1))
        scan = {"uid": "w", **self._many(self.serial, ["A"])}
        payload = self.app.open_document(receipt._name, receipt.id, [scan])
        known = {product["id"] for product in payload["records"]["products"]}
        self.assertIn(self.serial.id, known)

    def test_print(self):
        """Every code can be scanned by itself, and what does not fit in one is told."""
        names = [f"SERIAL-{at:03}" for at in range(60)]
        receipt = self._transfer("incoming", (self.serial, 61), (self.lotted, 7))
        lots = [{"product": self.lotted.id, "lot_name": "L", "qty": 7}]
        lots += [{"product": self.serial.id, "lot_name": "A,B"}]
        self._scan(receipt, self._many(self.serial, names), *lots)
        groups = {group["product"]: group for group in receipt._pan_barcode_codes()}
        codes = [one["code"] for one in groups[self.serial]["codes"]]
        self.assertGreater(len(codes), 1)
        self.assertLessEqual(max(map(len, codes)), 400)
        inside = []
        for code in codes:
            first, *rest = code.split(",")
            self.assertEqual(first, self.serial.barcode)
            inside += rest
        self.assertEqual(inside, names)
        self.assertEqual(groups[self.serial]["apart"], [{"name": "A,B", "qty": 1}])
        # Without GS1 there is no place for a quantity.
        self.assertEqual(groups[self.lotted]["codes"], [])
        self.env.company.nomenclature_id = self.env.ref(
            "barcodes_gs1_nomenclature.default_gs1_nomenclature"
        )
        groups = {group["product"]: group for group in receipt._pan_barcode_codes()}
        self.assertEqual(
            groups[self.lotted]["codes"][0]["code"], "TEST-Glue,300000000710L"
        )
        self.assertIn(",21SERIAL-000,", groups[self.serial]["codes"][0]["code"])
        html, _type = self.env["ir.actions.report"]._render_qweb_html(
            "pan_barcode.report_transfer_lots", receipt.ids
        )
        self.assertIn(b"SERIAL-059", html)
        self.app.validate(receipt._name, receipt.id)
        made = self.env["stock.lot"].search([("name", "in", names)])
        html, _type = self.env["ir.actions.report"]._render_qweb_html(
            "pan_barcode.report_lots", made.ids
        )
        self.assertIn(b"SERIAL-059", html)
        self.env["ir.config_parameter"].set_param("stock.barcode_separator", False)
        with self.assertRaises(UserError):
            receipt._pan_barcode_codes()
