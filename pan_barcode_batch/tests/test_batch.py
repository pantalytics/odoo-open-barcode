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
        both = [
            {
                "product": self.product.id,
                "qty": 1,
                "picking": picking.id,
                "location": self.stock.id,
            }
            for picking in (self.one, self.two)
        ]
        results = self._scan(
            self.batch,
            self._piece(outside),
            {**self._piece(self.one), "product": self.other.id, "extra": True},
            self._piece(self.one),
            self._piece(self.two),
            {"kind": "pack", "name": "BOTH", "items": both},
        )
        self.assertEqual(self._codes(results), ["gone", "extra", "ok", "ok", "package"])
        self.assertEqual(self._picked(outside), 0)
        self.assertFalse(self.env["stock.package"].search([("name", "=", "BOTH")]))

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
