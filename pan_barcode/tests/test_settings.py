# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo.tests import tagged

from .common import BarcodeCase


@tagged("post_install", "-at_install")
class TestSettings(BarcodeCase):
    """What an operation type wants is held here too, whatever the device says."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.lot = cls.env["stock.lot"].create(
            {"name": "G1", "product_id": cls.lotted.id}
        )
        cls._put(cls.product, 50, cls.shelf_a)
        cls._put(cls.product, 50, cls.shelf_b)
        cls._put(cls.lotted, 50, cls.shelf_a, lot_id=cls.lot)

    def _open(self, code, *lines, **settings):
        picking = self._transfer(code, *lines)
        picking.picking_type_id.write(
            {f"pan_barcode_{name}": value for name, value in settings.items()}
        )
        return picking

    def _bolt(self, code, **more):
        place = {} if code == "incoming" else {"location": self.shelf_a.id}
        return {"product": self.product.id, **place, **more}

    def _glue(self, code, **more):
        place = {} if code == "incoming" else {"location": self.shelf_a.id}
        return {"product": self.lotted.id, "lot_name": "G1", **place, **more}

    def test_by_hand(self):
        """Every kind of thing by hand, on every kind of transfer: optional takes it, required does not."""
        kinds = {
            "product": ("product", self._bolt),
            "lot": ("tracking", self._glue),
            "source": ("source", self._bolt),
            "dest": ("destination", self._bolt),
        }
        for code in ("incoming", "outgoing", "internal"):
            for hand, (setting, piece) in kinds.items():
                with self.subTest(code=code, hand=hand):
                    values = piece(code, hand=[hand], here=self.shelf_a.id)
                    picking = self._open(code, **{setting: "optional"})
                    self.assertEqual(self._codes(self._scan(picking, values)), ["ok"])
                    self.assertEqual(self._picked(picking), 1)
                    picking = self._open(code, **{setting: "required"})
                    scanned = {**values, "hand": []}
                    self.assertEqual(
                        self._codes(self._scan(picking, values, scanned)),
                        ["hand", "ok"],
                    )
                    self.assertEqual(self._picked(picking), 1)
                    picking.picking_type_id[f"pan_barcode_{setting}"] = "optional"

    def test_by_hand_in_every_kind_of_scan(self):
        """Not only a product: a quantity that was typed, a place, a package."""
        package = self.env["stock.package"].create({"name": "PACK-S"})
        self._put(self.product, 5, self.shelf_a, package_id=package)
        picking = self._open("internal", product="required", destination="required")
        [first] = self._scan(picking, self._bolt("internal"))
        results = self._scan(
            picking,
            {"kind": "set", **self._bolt("internal", qty=4, base=0, hand=["product"])},
            {
                "kind": "place",
                "of": [first["uid"]],
                "dest": self.shelf_b.id,
                "hand": ["dest"],
            },
            {"kind": "take", "package": package.id, "hand": ["product"]},
        )
        self.assertEqual(self._codes(results), ["hand"] * 3)
        self.assertEqual(self._picked(picking), 1)

    def test_strange_marks(self):
        """What a device makes up there does not stop a good scan."""
        picking = self._open("incoming", product="required")
        good = self._bolt("incoming")
        marks = ("product", {"product": 1}, 5, None, ["x", [1], None])
        results = self._scan(picking, *({**good, "hand": hand} for hand in marks))
        self.assertEqual(self._codes(results), ["ok"] * len(marks))

    def test_quantity_by_hand(self):
        """An added product with its number is a typed quantity."""
        picking = self._open("incoming", typing=False)
        piece = self._bolt("incoming", qty=5)
        results = self._scan(
            picking, {**piece, "hand": ["quantity"]}, {"kind": "set", **piece}, piece
        )
        self.assertEqual(self._codes(results), ["typing", "typing", "ok"])
        self.assertEqual(self._picked(picking), 5)

    def test_source_first(self):
        """The location that was scanned has to be the one it is taken from."""
        for code in ("outgoing", "internal"):
            with self.subTest(code=code):
                picking = self._open(code, source="required")
                results = self._scan(
                    picking,
                    self._bolt(code),
                    self._bolt(code, here=self.shelf_b.id),
                    self._bolt(code, here="x"),
                    self._bolt(code, here=self.vendors.id),
                    {"kind": "set", **self._bolt(code, qty=3, base=0)},
                    self._bolt(code, here=self.shelf_a.id),
                    self._bolt(code, here=self.stock.id),
                )
                self.assertEqual(
                    self._codes(results),
                    ["source"] * 2 + ["gone"] + ["source"] * 2 + ["ok"] * 2,
                )
                # What was counted already had its location: that number can be typed over.
                typed = {"kind": "set", **self._bolt(code, qty=6, base=2)}
                self.assertEqual(self._codes(self._scan(picking, typed)), ["ok"])
                self.assertEqual(self._picked(picking), 6)
        # A receipt comes from nowhere that can be scanned.
        receipt = self._open("incoming", source="required")
        self.assertEqual(
            self._codes(self._scan(receipt, self._bolt("incoming"))), ["ok"]
        )

    def test_source_first_for_a_package(self):
        package = self.env["stock.package"].create({"name": "PACK-S"})
        self._put(self.product, 5, self.shelf_a, package_id=package)
        picking = self._open("internal", source="required")
        take = {"kind": "take", "package": package.id}
        results = self._scan(
            picking,
            take,
            {**take, "here": self.shelf_b.id},
            {**take, "here": self.shelf_a.id},
        )
        self.assertEqual(self._codes(results), ["source", "source", "ok"])
        self.assertEqual(self._picked(picking), 5)

    def test_source_without_locations(self):
        """Who works without locations never sees one: nothing to scan."""
        everybody = self.env.ref("base.group_user")
        group = self.env.ref("stock.group_stock_multi_locations")
        picking = self._open("internal", source="required")
        everybody.implied_ids -= group
        self.user.group_ids -= group
        self.assertFalse(self.user.has_group("stock.group_stock_multi_locations"))
        self.assertEqual(
            self._codes(self._scan(picking, self._bolt("internal"))), ["ok"]
        )

    def test_destination_and_package_before_validating(self):
        for code in ("incoming", "internal"):
            with self.subTest(code=code):
                picking = self._open(code, destination="required", pack="required")
                document = (picking._name, picking.id)
                [scan] = self._scan(picking, self._bolt(code))
                self.assertEqual(self.app.validate(*document)["refused"], "unpacked")
                self._scan(
                    picking, {"kind": "pack", "name": f"P-{code}", "of": [scan["uid"]]}
                )
                self.assertEqual(self.app.validate(*document)["refused"], "unplaced")
                self._place(picking, self.shelf_b, scan)
                self.assertTrue(self.app.validate(*document)["done"])
        # A delivery goes to the customer: there is no location to scan.
        picking = self._open("outgoing", destination="required", pack="optional")
        self._scan(picking, self._bolt("outgoing"))
        self.assertTrue(self.app.validate(picking._name, picking.id)["done"])

    def test_nobody_asked(self):
        for code in ("incoming", "outgoing", "internal"):
            for rule in ("ask", "refuse"):
                with self.subTest(code=code, rule=rule):
                    picking = self._open(code, (self.lotted, 1), extra=rule, over=rule)
                    extra = self._bolt(code)
                    more = self._glue(code, qty=2)
                    results = self._scan(
                        picking,
                        extra,
                        more,
                        {**extra, "yes": ["extra"]},
                        {**more, "yes": ["over"]},
                    )
                    end = {"ask": ["ok", "ok"], "refuse": ["extra", "over"]}[rule]
                    self.assertEqual(self._codes(results), ["extra", "over", *end])
                    self.assertEqual(self._picked(picking), 3 if rule == "ask" else 0)

    def test_other_lot(self):
        other = self.env["stock.lot"].create(
            {"name": "G2", "product_id": self.lotted.id}
        )
        for code in ("outgoing", "internal"):
            for rule in ("ask", "refuse"):
                with self.subTest(code=code, rule=rule):
                    picking = self._open(code, (self.lotted, 1), lot=rule)
                    reserved = picking.move_line_ids.lot_id
                    self.assertEqual(reserved, self.lot)
                    self._put(self.lotted, 1, self.shelf_b, lot_id=other)
                    piece = {
                        "product": self.lotted.id,
                        "lot_name": "G2",
                        "location": self.shelf_b.id,
                    }
                    results = self._scan(picking, piece, {**piece, "yes": ["lot"]})
                    self.assertEqual(
                        self._codes(results),
                        ["lot", "ok" if rule == "ask" else "lot"],
                    )
                    picking.action_cancel()
                    self._put(self.lotted, -1, self.shelf_b, lot_id=other)

    def test_validate_without_scanning(self):
        for code in ("incoming", "outgoing", "internal"):
            with self.subTest(code=code):
                picking = self._open(code, (self.product, 2), all=False)
                document = (picking._name, picking.id)
                self.assertEqual(
                    self.app.validate(*document, {"all": True})["refused"], "nothing"
                )
                picking.picking_type_id.pan_barcode_all = True
                self.assertEqual(self.app.validate(*document)["ask"], "all")
                self.assertTrue(self.app.validate(*document, {"all": True})["done"])
