# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo.addons.pan_barcode.tests.common import BarcodeCase
from odoo.exceptions import AccessError
from odoo.tests import new_test_user, tagged


@tagged("post_install", "-at_install")
class TestBatch(BarcodeCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls._put(cls.product, 10)
        # Odoo batches deliveries of a new warehouse by itself: here each test says what is in a batch.
        cls.warehouse.out_type_id.auto_batch = False
        cls.one, cls.two = (
            cls._transfer("outgoing", (cls.product, 2)) for _i in range(2)
        )
        cls.batch = cls.env["stock.picking.batch"].create(
            {
                "picking_type_id": cls.warehouse.out_type_id.id,
                "picking_ids": [(6, 0, (cls.one | cls.two).ids)],
            }
        )
        cls.batch.action_confirm()

    def _piece(self, picking, **more):
        return {
            "product": self.product.id,
            "picking": picking.id,
            "location": self.stock.id,
            **more,
        }

    def test_batch_is_one_document(self):
        self._scan(
            self.batch, self._piece(self.one, qty=2), self._piece(self.two, qty=2)
        )
        self.assertEqual((self._picked(self.one), self._picked(self.two)), (2, 2))
        self.assertTrue(self.app.validate(self.batch._name, self.batch.id)["done"])
        self.assertEqual(
            (self.batch.state, self.one.state, self.two.state), ("done", "done", "done")
        )
        self.assertEqual(self._on_hand(self.product), 6)
        self.assertTrue(self.app.validate(self.batch._name, self.batch.id)["closed"])
        self.assertEqual(self._on_hand(self.product), 6)

    def test_refused(self):
        """A transfer outside the batch, a product nobody asked for, one package for two customers."""
        outside = self._transfer("outgoing", (self.product, 1))
        results = self._scan(
            self.batch,
            self._piece(outside),
            {**self._piece(self.one), "product": self.other.id, "yes": ["extra"]},
            self._piece(self.one),
            self._piece(self.two),
        )
        both = {"kind": "pack", "name": "BOTH", "of": self._uids(results)}
        results += self._scan(self.batch, both)
        self.assertEqual(self._codes(results), ["gone", "extra", "ok", "ok", "package"])
        self.assertEqual(self._picked(outside), 0)
        self.assertFalse(self.env["stock.package"].search([("name", "=", "BOTH")]))

    def test_package_for_two_transfers(self):
        """A package of 4 for two deliveries of 2 goes to neither as a whole."""
        package = self.env["stock.package"].create({"name": "FOUR"})
        self._put(self.product, 4, package_id=package)
        take = {
            "kind": "take",
            "package": package.id,
            "seen": {str(self.product.id): 4},
            "yes": ["over"],
        }
        results = self._scan(
            self.batch,
            {**take, "picking": self.one.id},
            {**take, "picking": self.two.id},
        )
        self.assertEqual(self._codes(results), ["package", "package"])
        self.assertEqual((self._picked(self.one), self._picked(self.two)), (0, 0))

    def test_a_new_package_for_each_transfer(self):
        results = self._scan(self.batch, self._piece(self.one), self._piece(self.two))
        [packed] = self._scan(self.batch, {"kind": "pack", "of": self._uids(results)})
        packages = {pieces[0]["result"] for pieces in packed["moved"].values()}
        self.assertEqual(len(packages - {False}), 2)
        self._undo(self.batch, results[0])
        self.assertEqual((self._picked(self.one), self._picked(self.two)), (0, 1))

    def test_transfer_that_was_not_scanned(self):
        """It is said before, and then stays open, outside the batch."""
        self._scan(self.batch, self._piece(self.one, qty=2))
        self.assertEqual(
            self.app.validate(self.batch._name, self.batch.id)["ask"], "backorder"
        )
        self.assertEqual(self.one.state, "assigned")
        self.assertTrue(
            self.app.validate(self.batch._name, self.batch.id, {"backorder": True})[
                "done"
            ]
        )
        self.assertEqual(
            (self.one.state, self.two.state, self.two.batch_id.id),
            ("done", "assigned", False),
        )
        self.assertEqual(
            self.env["stock.quant"]._get_available_quantity(
                self.product, self.customers
            ),
            2,
        )

    def test_found_on_the_first_screen(self):
        self.assertEqual(self.app.scan([self.batch.name])["id"], self.batch.id)
        self.assertEqual(
            [
                batch["id"]
                for batch in self.app.transfers(self.batch.picking_type_id.id)[
                    "batches"
                ]
            ],
            self.batch.ids,
        )

    def test_rights(self):
        app = self.env["pan.barcode"].with_user(
            new_test_user(self.env, login="office", groups="base.group_user")
        )
        for call in ("open_document", "validate", "cancel", "print_document"):
            with self.subTest(call=call), self.assertRaises(AccessError):
                getattr(app, call)(self.batch._name, self.batch.id)
        with self.assertRaises(AccessError):
            app.save(
                self.batch._name,
                self.batch.id,
                [{"uid": "x" * 16, "kind": "add", **self._piece(self.one), "qty": 1}],
            )
        self.assertEqual(self.batch.state, "in_progress")

    def test_responsible(self):
        """The first who scans a batch does it, and Odoo puts that on its transfers."""
        self.batch.user_id = False
        self._scan(self.batch, self._piece(self.one))
        self.assertEqual(self.batch.user_id, self.user)
        self.assertEqual((self.one | self.two).user_id, self.user)
        self._scan(self.batch, self._piece(self.two), user=self.mate)
        self.assertEqual(self.batch.user_id, self.user)

    def test_scrap(self):
        """Linked to the transfer that has the product; the batch keeps what it asks."""
        scrap = {"kind": "scrap", "product": self.product.id, "qty": 3}
        results = self._scan(
            self.batch,
            {**scrap, "location": self.stock.id},
            {**scrap, "location": self.stock.id, "qty": 8},
        )
        self.assertEqual(self._codes(results), ["ok", "stock"])
        [found] = self.env["stock.scrap"].search([("product_id", "=", self.product.id)])
        self.assertEqual((found.picking_id, found.scrap_qty), (self.one, 3))
        quants = self.env["stock.quant"].search(
            [
                ("product_id", "=", self.product.id),
                ("location_id", "=", self.stock.id),
            ]
        )
        self.assertEqual(sum(quants.mapped("quantity")), 7)
        self.assertEqual((self._waiting(self.one), self._waiting(self.two)), (2, 2))

    def test_print(self):
        names = [
            choice["name"]
            for choice in self.app.print_choices(self.batch._name, self.batch.id)
        ]
        self.assertEqual(names, ["batch", "operations", "slip", "products"])
        for name in names[:3]:
            action = self.app.print_choice(self.batch._name, self.batch.id, name)
            self.assertEqual(action["type"], "ir.actions.report")
