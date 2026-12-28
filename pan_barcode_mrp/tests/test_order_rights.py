# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
import inspect
from uuid import uuid4

from odoo.exceptions import AccessError
from odoo.tests import new_test_user, tagged

from .common import OrderCase


@tagged("post_install", "-at_install")
class TestOrderRights(OrderCase):
    def _calls(self, order):
        scan = {"uid": uuid4().hex, "kind": "add", **self._add(self.table)}
        document = (order._name, order.id)
        return {
            "open_document": document,
            "check": (*document, ""),
            "find": (*document, [self.product.barcode]),
            "save": (*document, [scan]),
            "validate": (*document, {"all": True}),
            "cancel": document,
            "print_document": document,
            "transfers": (self.make.id,),
            "next_lot": (*document, self.table.id),
            "search_products": (*document, "bolt"),
            "product_records": (*document, self.product.id),
            "search_locations": (*document, "source", ""),
            "search_lots": (*document, self.lotted.id),
            "create_product": (*document, {"name": "New", "barcode": "NEW-1"}),
            "product_to_make": ([self.table.barcode],),
            "new_order": (self.table.id, 1),
        }

    def test_without_the_rights(self):
        """Of an employee and of a user of Inventory without Manufacturing nothing is taken."""
        order = self._order(qty=1)
        calls = self._calls(order)
        public = {
            name
            for base in type(self.env["pan.barcode"]).mro()
            if base.__module__.startswith("odoo.addons.pan_barcode_mrp.")
            for name, value in vars(base).items()
            if inspect.isfunction(value) and not name.startswith("_")
        }
        self.assertLessEqual(public, set(calls))
        office = new_test_user(self.env, login="office", groups="base.group_user")
        for user in (office, self.user):
            app = self.env["pan.barcode"].with_user(user)
            for name, args in calls.items():
                with self.subTest(login=user.login, method=name):
                    try:
                        answer = getattr(app, name)(*args)
                    except AccessError:
                        continue
                    self.assertTrue(answer.get("refused"), answer)
        self.assertEqual((order.state, order.qty_producing), ("confirmed", 0))

    def test_inventory_only(self):
        """Manufacturing is not on their first screen, and an order is not found."""
        order = self._order(qty=1)
        app = self.env["pan.barcode"].with_user(self.user)
        self.assertNotIn(
            "mrp_operation", [kind["code"] for kind in app.home()["types"]]
        )
        self.assertEqual(app.scan([order.name])["kind"], "none")
        found = app.scan([self.table.barcode])
        self.assertEqual((found["transfers"], "make" in found), ([], False))

    def test_maker_is_enough(self):
        order = self._order(qty=1)
        for name, args in self._calls(order).items():
            if name != "cancel":
                with self.subTest(method=name):
                    self.assertIsNotNone(getattr(self.app, name)(*args))

    def test_records_of_something_else(self):
        order = self._order(qty=2)
        good = self._add(self.product)
        transfer = self._transfer("outgoing", (self.product, 1))
        elsewhere = self.env["stock.location"].create(
            {"name": "Elsewhere", "usage": "internal"}
        )
        wrong = self._lot(self.serial, "S-1")
        results = self._scan(
            order,
            {**good, "picking": transfer.id},
            {**good, "location": elsewhere.id},
            {**good, "dest": self.shelf_a.id},
            {**self._add(self.table), "location": self.shelf_a.id},
            {**self._add(self.table), "dest": elsewhere.id},
            {**self._add(self.lotted), "lot": wrong.id},
            {**good, "qty": 1e300},
        )
        self.assertEqual(
            self._codes(results),
            ["gone", *["location"] * 4, "lot", "quantity"],
        )

    def test_another_company(self):
        company = self.env["res.company"].create({"name": "Second Company"})
        order = self.env["mrp.production"].create(
            {"product_id": self.table.id, "product_qty": 1, "company_id": company.id}
        )
        self.assertEqual(self.app.scan([order.name])["kind"], "none")
        with self.assertRaises(AccessError):
            self.app.open_document(order._name, order.id)
        self.maker.company_ids |= company
        app = self.app.with_context(allowed_company_ids=self.env.company.ids)
        self.assertIn("Second Company", app.scan([order.name])["message"])
