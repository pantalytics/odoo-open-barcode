# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo.tests import new_test_user, tagged

from .common import BarcodeCase


@tagged("post_install", "-at_install")
class TestHand(BarcodeCase):
    """The lists to choose from, and a new product: only what this user may see and do here."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.keeper = new_test_user(
            cls.env,
            login="keeper",
            groups="stock.group_stock_user,product.group_product_manager",
        )

    def _products(self, document, text):
        found = self.app.search_products(document._name, document.id, text)
        return [product["name"] for product in found["products"]]

    def _locations(self, document, side, text=""):
        found = self.app.search_locations(document._name, document.id, side, text)
        names = {
            record["id"]: record["name"] for record in found["records"]["locations"]
        }
        return {names[res_id].split("/")[-1] for res_id in found["locations"]}

    def _lots(self, document, product, location=None, text=""):
        found = self.app.search_lots(
            document._name, document.id, product.id, location and location.id, text
        )
        return {lot["name"]: lot["qty"] for lot in found["lots"]}

    # -- products ------------------------------------------------------------------------------

    def test_search_products(self):
        """By name, reference, barcode and the barcode of a packaging; every word counts."""
        hinge = self._product("Hinge Zinc Left", default_code="HZ-77")
        self._product("Hinge Zinc Right")
        uom = self.env.ref("uom.product_uom_dozen")
        self.env["product.uom"].create(
            {"product_id": hinge.id, "uom_id": uom.id, "barcode": "BOX-HINGE"}
        )
        self._product("Hinge Zinc Old").active = False
        self._product("Hinge Zinc Service", type="service", is_storable=False)
        picking = self._transfer("incoming")
        self.assertEqual(
            self._products(picking, "zinc hinge"),
            ["Hinge Zinc Left", "Hinge Zinc Right"],
        )
        for text in ("left zinc", "hz-77", "TEST-Hinge Zinc Left", "BOX-HINGE"):
            with self.subTest(text=text):
                self.assertEqual(self._products(picking, text), ["Hinge Zinc Left"])
        self.assertLessEqual(len(self._products(picking, "")), 40)
        for text in (None, 5, ["x"], {"a": 1}):
            with self.subTest(text=text):
                self.assertTrue(self._products(picking, text))

    def test_exact_first(self):
        """The product with this reference, however many others have it in their name."""
        for number in range(45):
            self._product(f"AAA bracket X1 {number:02}")
        self._product("Zzz", default_code="X1")
        self.assertEqual(self._products(self._transfer("incoming"), "X1")[0], "Zzz")

    def test_products_of_another_company(self):
        company = self.env["res.company"].create({"name": "Second Company"})
        product = self._product("Hinge Theirs", company_id=company.id)
        picking = self._transfer("incoming")
        self.user.company_ids |= company
        app = self.app.with_context(
            allowed_company_ids=[self.env.company.id, company.id]
        )
        document = (picking._name, picking.id)
        self.assertEqual(app.search_products(*document, "Hinge Theirs")["products"], [])
        for product_id in (product.id, 999999999, "x", None, [product.id]):
            with self.subTest(product_id=product_id):
                self.assertTrue(
                    app.product_records(*document, product_id).get("refused")
                )

    def test_products_not_asked(self):
        """Where products that nobody asked for are refused, they are not in the list."""
        picking = self._transfer("incoming", (self.product, 1))
        self.assertIn("Nut", self._products(picking, "nut"))
        picking.picking_type_id.pan_barcode_extra = "refuse"
        self.assertEqual(self._products(picking, "nut"), [])
        self.assertEqual(self._products(picking, "bolt"), ["Bolt"])
        # Without a plan everything is new.
        self.assertIn("Nut", self._products(self._transfer("incoming"), "nut"))

    def test_products_to_count(self):
        """Only what Odoo keeps stock of can be counted."""
        self._product("Hinge Loose", is_storable=False)
        self._product("Hinge Kept")
        self.assertEqual(self._products(self.stock, "hinge"), ["Hinge Kept"])

    def test_chosen_product_comes_with_its_stock(self):
        lot = self.env["stock.lot"].create({"name": "G1", "product_id": self.lotted.id})
        self._put(self.lotted, 4, self.shelf_a, lot_id=lot)
        self.lotted.uom_ids = self.env.ref("uom.product_uom_pack_6")
        picking = self._transfer("internal")
        answer = self.app.product_records(picking._name, picking.id, self.lotted.id)
        [product] = answer["records"]["products"]
        self.assertEqual(product["packs"], self.env.ref("uom.product_uom_pack_6").ids)
        self.assertEqual(
            [
                (quant["location"], quant["lot"], quant["qty"])
                for quant in answer["stock"]
            ],
            [(self.shelf_a.id, lot.id, 4)],
        )
        # A count does not show what Odoo thinks there is.
        count = self.app.product_records(
            self.shelf_a._name, self.shelf_a.id, self.lotted.id
        )
        self.assertEqual(count["stock"], [])

    # -- locations -----------------------------------------------------------------------------

    def test_search_locations(self):
        """Only where a scan of the location would be accepted."""
        self.env["stock.location"].create({"name": "Elsewhere A", "usage": "internal"})
        self.env["stock.location"].create(
            {"name": "Gone", "location_id": self.stock.id, "active": False}
        )
        move = self._transfer("internal")
        for side in ("source", "dest"):
            with self.subTest(side=side):
                self.assertEqual(self._locations(move, side), {"Stock", "A", "B"})
                self.assertEqual(self._locations(move, side, "BRC-A"), {"A"})
        receipt = self._transfer("incoming", (self.product, 1))
        self.assertEqual(self._locations(receipt, "source"), set())
        self.assertEqual(self._locations(receipt, "dest"), {"Stock", "A", "B"})
        delivery = self._transfer("outgoing", (self.product, 1))
        self.assertEqual(self._locations(delivery, "dest"), set())
        for side in ("x", None, 5):
            self.assertEqual(self._locations(move, side), set())
        # Each of them is accepted as the place of a scan.
        found = self.app.search_locations(move._name, move.id, "dest")["locations"]
        self._put(self.product, 10)
        pieces = [
            {"product": self.product.id, "location": self.stock.id, "dest": dest}
            for dest in found
        ]
        self.assertEqual(self._codes(self._scan(move, *pieces)), ["ok"] * 3)

    # -- lots ----------------------------------------------------------------------------------

    def test_search_lots(self):
        """What is taken from stock: the lots there, with how many. What comes in: all that are known."""
        first, second, empty = self.env["stock.lot"].create(
            [
                {"name": name, "product_id": self.lotted.id}
                for name in ("G-1", "G-2", "G-3")
            ]
        )
        self._put(self.lotted, 4, self.shelf_a, lot_id=first)
        self._put(self.lotted, 3, self.shelf_b, lot_id=first)
        self._put(self.lotted, 2, self.shelf_b, lot_id=second)
        delivery = self._transfer("outgoing", (self.lotted, 1))
        self.assertEqual(self._lots(delivery, self.lotted), {"G-1": 7, "G-2": 2})
        self.assertEqual(self._lots(delivery, self.lotted, self.shelf_a), {"G-1": 4})
        self.assertEqual(self._lots(delivery, self.lotted, text="-2"), {"G-2": 2})
        # A location that is not where this transfer takes from does not count.
        self.assertEqual(
            self._lots(delivery, self.lotted, self.vendors), {"G-1": 7, "G-2": 2}
        )
        receipt = self._transfer("incoming", (self.lotted, 1))
        receipt.picking_type_id.use_existing_lots = True
        known = dict.fromkeys(("G-1", "G-2", empty.name), False)
        self.assertEqual(self._lots(receipt, self.lotted), known)
        self.assertEqual(self._lots(self.shelf_a, self.lotted), known)
        receipt.picking_type_id.use_existing_lots = False
        self.assertEqual(self._lots(receipt, self.lotted), {})

    def test_lots_do_not_tell_what_is_hidden(self):
        """A blind count, or a requested one that hides what Odoo expects: no amount here either."""
        first, second = self.env["stock.lot"].create(
            [{"name": name, "product_id": self.lotted.id} for name in ("G-1", "G-2")]
        )
        self._put(self.lotted, 4, self.shelf_a, lot_id=first)
        self._put(self.lotted, 2, self.shelf_a, lot_id=second)
        delivery = self._transfer("outgoing", (self.lotted, 1))
        quant = self.env["stock.quant"].search([("lot_id", "=", first.id)])
        quant.write({"user_id": self.user.id, "inventory_date": "2020-01-01"})
        self.assertEqual(self._lots(delivery, self.lotted), {"G-1": False, "G-2": 2})
        self.env.company.pan_barcode_blind = True
        self.assertEqual(
            self._lots(delivery, self.lotted), {"G-1": False, "G-2": False}
        )

    def test_search_serials(self):
        """A number that is in stock cannot come in again; it can be counted."""
        here, new = self.env["stock.lot"].create(
            [{"name": name, "product_id": self.serial.id} for name in ("S-1", "S-2")]
        )
        self._put(self.serial, 1, self.shelf_a, lot_id=here)
        receipt = self._transfer("incoming", (self.serial, 1))
        receipt.picking_type_id.use_existing_lots = True
        self.assertEqual(self._lots(receipt, self.serial), {new.name: False})
        self.assertEqual(
            self._lots(self.shelf_a, self.serial), {"S-1": False, "S-2": False}
        )

    # -- a new product -------------------------------------------------------------------------

    def _create(self, document, user=None, **values):
        app = self.app.with_user(user or self.keeper)
        return app.create_product(document._name, document.id, values)

    def _named(self, barcode):
        return self.env["product.product"].search([("barcode", "=", barcode)])

    def _creates(self, document, user=None):
        app = self.app.with_user(user or self.keeper)
        return app.open_document(document._name, document.id)["settings"]["creates"]

    def test_create_product(self):
        """It is counted with the next scan, and it is stock after validating."""
        picking = self._transfer("incoming")
        unit = self.env.ref("uom.product_uom_unit")
        self.assertEqual(self._creates(picking)["uom"], unit.id)
        answer = self._create(
            picking, name=" New  Lamp ", barcode="LAMP-1", uom=unit.id, storable=True
        )
        product = self._named("LAMP-1")
        self.assertEqual(
            (product.name, product.is_storable, product.type, product.uom_id),
            ("New Lamp", True, "consu", unit),
        )
        self.assertEqual(
            [record["id"] for record in answer["records"]["products"]], product.ids
        )
        self._scan(picking, {"product": product.id, "qty": 3}, user=self.keeper)
        app = self.app.with_user(self.keeper)
        self.assertTrue(app.validate(picking._name, picking.id)["done"])
        self.assertEqual(self._on_hand(product), 3)

    def test_create_product_twice(self):
        """Pressed again because the answer got lost, or by two people: one product."""
        picking = self._transfer("incoming")
        first = self._create(picking, name="Lamp", barcode="LAMP-1")
        again = self._create(picking, name="Lamp again", barcode="LAMP-1")
        self.assertEqual(
            first["records"]["products"][0]["id"],
            again["records"]["products"][0]["id"],
        )
        self.assertEqual(self._named("LAMP-1").name, "Lamp")

    def test_create_product_archived(self):
        """The barcode is of a product that was archived: that one is named, there is no second."""
        picking = self._transfer("incoming")
        lamp = self.env["product.product"].create(
            {"name": "Old Lamp", "barcode": "LAMP-1", "active": False}
        )
        refused = self._create(picking, name="Lamp", barcode="LAMP-1")
        self.assertEqual(refused["refused"], "barcode")
        self.assertIn("Old Lamp", refused["message"])
        everything = self.env["product.product"].with_context(active_test=False)
        self.assertEqual(everything.search([("barcode", "=", "LAMP-1")]), lamp)

    def test_create_product_refused(self):
        """Not by who may not in Odoo, not where it could not be counted, not with a code in use."""
        receipt = self._transfer("incoming", (self.product, 1))
        batchless = {"name": "Lamp", "barcode": "LAMP-1"}
        self.assertFalse(self._creates(receipt, self.user))
        self.assertEqual(
            self._create(receipt, self.user, **batchless)["refused"], "rights"
        )
        delivery = self._transfer("outgoing", (self.product, 1))
        done = self._transfer("incoming", (self.product, 1))
        done.button_validate()
        for document in (delivery, done, self.stock):
            with self.subTest(document=document._name, state=document):
                self.assertFalse(self._creates(document))
                self.assertEqual(
                    self._create(document, **batchless)["refused"], "rights"
                )
        self.assertTrue(self._creates(receipt))
        for values in (
            {"name": "", "barcode": "LAMP-1"},
            {"name": "Lamp", "barcode": " "},
            {"name": "x" * 500, "barcode": "LAMP-1"},
        ):
            self.assertEqual(self._create(receipt, **values)["refused"], "name")
        package = self.env["stock.package"].create({"name": "PACK-77"})
        for code in (self.shelf_a.barcode, package.name):
            with self.subTest(code=code):
                answer = self._create(receipt, name="Lamp", barcode=code)
                self.assertEqual(answer["refused"], "barcode")
        receipt.picking_type_id.pan_barcode_extra = "refuse"
        self.assertFalse(self._creates(receipt))
        self.assertEqual(self._create(receipt, **batchless)["refused"], "rights")
        self.assertFalse(self._named("LAMP-1"))
