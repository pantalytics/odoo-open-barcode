# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
import inspect
from uuid import uuid4

from odoo.addons.pan_barcode.models.pan_barcode import PanBarcode
from odoo.exceptions import AccessError, UserError
from odoo.tests import HttpCase, new_test_user, tagged
from odoo.tools import mute_logger

from .common import BarcodeCase


@tagged("post_install", "-at_install")
class TestRights(BarcodeCase):
    def _calls(self, picking):
        scan = {"uid": uuid4().hex, "kind": "add", "product": self.product.id, "qty": 1}
        document = (picking._name, picking.id)
        lot = self.env["stock.lot"].create(
            {"name": "OF-RIGHTS", "product_id": self.lotted.id}
        )
        return {
            "home": (),
            "transfers": (picking.picking_type_id.id,),
            "new_transfer": (picking.picking_type_id.id,),
            "scan": ([picking.name],),
            "open_document": document,
            "check": (*document, ""),
            "find": (*document, [self.product.barcode]),
            "save": (*document, [scan]),
            "validate": (*document, {"all": True}),
            "cancel": document,
            "print_document": document,
            "print_choices": document,
            "print_choice": (*document, "products"),
            "print_label": (lot._name, lot.id),
            "sign": (*document, "iVBORw0KGgo="),
            "make_return": (picking.id,),
            "search_products": (*document, "bolt"),
            "product_records": (*document, self.product.id),
            "search_locations": (*document, "dest", ""),
            "search_lots": (*document, self.lotted.id),
            "create_product": (*document, {"name": "New", "barcode": "NEW-1"}),
            "apply_count": (self.stock.id, {"rest": "zero"}),
            "clear_count": (self.stock.id,),
        }

    def test_without_inventory(self):
        """Every method, also one that is added later: an employee without Inventory is refused."""
        picking = self._transfer("incoming", (self.product, 1))
        calls = self._calls(picking)
        public = {
            name
            for base in type(self.env["pan.barcode"]).mro()
            if base.__module__.startswith("odoo.addons.pan_barcode.")
            for name, value in vars(base).items()
            if inspect.isfunction(value) and not name.startswith("_")
        }
        self.assertTrue(issubclass(type(self.env["pan.barcode"]), PanBarcode))
        self.assertEqual(public, set(calls))
        for login, groups in (
            ("office", "base.group_user"),
            ("client", "base.group_portal"),
        ):
            app = self.env["pan.barcode"].with_user(
                new_test_user(self.env, login=login, groups=groups)
            )
            for name, args in calls.items():
                with (
                    self.subTest(login=login, method=name),
                    self.assertRaises(AccessError),
                ):
                    getattr(app, name)(*args)
        self.assertEqual((picking.state, self._picked(picking)), ("assigned", 0))

    def test_inventory_user_is_enough(self):
        picking = self._transfer("incoming", (self.product, 1))
        for name, args in self._calls(picking).items():
            with self.subTest(method=name):
                self.assertIsNotNone(getattr(self.app, name)(*args))

    def test_records_of_something_else(self):
        """What the device names is checked: a line, lot, place or package from elsewhere is refused."""
        mine, elsewhere = (
            self._transfer("incoming", (self.lotted, 5)) for _i in range(2)
        )
        lot = self.env["stock.lot"].create({"name": "X", "product_id": self.serial.id})
        scrap = self.env["stock.location"].create(
            {"name": "Elsewhere", "usage": "internal"}
        )
        good = {"product": self.lotted.id, "lot_name": "L"}
        results = self._scan(
            mine,
            {**good, "picking": elsewhere.id},
            {**good, "lot": lot.id},
            {**good, "dest": scrap.id},
            {**good, "location": self.shelf_a.id},
            {**good, "product": 999999999},
            {"kind": "place", "dest": scrap.id, "of": []},
            {"kind": "unlink", **good},
        )
        self.assertEqual(
            self._codes(results),
            ["gone", "lot", "location", "location", "gone", "location", "error"],
        )
        self.assertEqual((self._picked(mine), self._picked(elsewhere)), (0, 0))

    def test_another_company(self):
        company = self.env["res.company"].create({"name": "Second Company"})
        warehouse = self.env["stock.warehouse"].search(
            [("company_id", "=", company.id)], limit=1
        )
        picking = self.env["stock.picking"].create(
            {"picking_type_id": warehouse.in_type_id.id, "company_id": company.id}
        )
        self.assertEqual(self.app.scan([picking.name])["kind"], "none")
        with self.assertRaises(AccessError):
            self.app.open_document(picking._name, picking.id)
        # Who may work there is told where to look; a transfer is not opened from the wrong company.
        self.user.company_ids |= company
        found = self.app.with_context(allowed_company_ids=self.env.company.ids).scan(
            [picking.name]
        )
        self.assertEqual(found["kind"], "company")
        self.assertIn("Second Company", found["message"])

    def test_made_up_values(self):
        """Refused one by one: the good scan between them is booked."""
        picking = self._transfer("incoming", (self.product, 5))
        good = {"product": self.product.id}
        results = self._scan(
            picking,
            {**good, "qty": 1e300, "yes": ["over"]},
            {**good, "qty": "inf", "yes": ["over"]},
            {**good, "qty": "x"},
            {**good, "kind": "set", "qty": [1]},
            good,
            {"kind": "undo"},
            {"kind": "undo", "of": ["made up"]},
        )
        self.assertEqual(
            self._codes(results), [*["quantity"] * 4, "ok", "gone", "gone"]
        )
        with mute_logger("odoo.addons.pan_barcode.models.pan_barcode_save"):
            [strange, fine] = self._scan(picking, {"product": "x"}, good)
        self.assertEqual((strange["ok"], fine["ok"]), (False, True))
        self.assertEqual(self._picked(picking), 2)
        [count] = self._scan(self.stock, {**good, "qty": 1e300})
        self.assertEqual(count["code"], "quantity")
        for res_id in ("x", [picking.id], True):
            with self.subTest(res_id=res_id), self.assertRaises(UserError):
                self.app.open_document("stock.picking", res_id)

    def test_other_models_are_not_documents(self):
        for model in ("res.users", "stock.move.line", "ir.config_parameter"):
            with self.subTest(model=model), self.assertRaises(Exception):
                self.app.open_document(model, 1)
        self.assertEqual(
            self.app.open_document("stock.picking", 999999999)["refused"], "gone"
        )


@tagged("post_install", "-at_install")
class TestRpc(HttpCase):
    @mute_logger("odoo.http")
    def test_over_rpc(self):
        """The same over the wire, and the log of scans is nobody's to change."""
        uid = uuid4().hex
        scan_model = self.env["pan.barcode.scan"]
        self.assertEqual(scan_model._name, "pan.barcode.scan")
        for login, groups, home in (
            ("office", "base.group_user", False),
            ("client", "base.group_portal", False),
            ("picker", "stock.group_stock_user", True),
        ):
            new_test_user(self.env, login=login, groups=groups)
            self.authenticate(login, login)
            with self.subTest(login=login):
                self.assertEqual("result" in self._rpc("pan.barcode", "home", []), home)
                self.assertIn(
                    "error", self._rpc("pan.barcode.scan", "create", [{"uid": uid}])
                )
                self.assertIn(
                    "error",
                    self._rpc(
                        "pan.barcode",
                        "_take",
                        [None, None, "stock.picking", 1, {"uid": uid}],
                    ),
                )

    def _rpc(self, model, method, args):
        params = {"model": model, "method": method, "args": args, "kwargs": {}}
        return self.url_open(
            f"/web/dataset/call_kw/{model}/{method}",
            json={"jsonrpc": "2.0", "method": "call", "params": params},
        ).json()
