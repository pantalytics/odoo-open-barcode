# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo.exceptions import AccessError
from odoo.tests import HttpCase, new_test_user, tagged

from .common import LookupCase
from .fake import KEY, SPREAD


class TestRights(LookupCase):
    def test_who_may_look_up(self):
        """Who may create products. Nobody else, and then nothing is sent."""
        portal = new_test_user(self.env, "customer", "base.group_portal")
        for user in (self.employee, portal):
            with self.assertRaises(AccessError):
                self.env["product.template"].with_user(user).pan_lookup_barcode(SPREAD)
            with self.assertRaises(AccessError):
                self.env["pan.product.lookup"].with_user(user)._find(SPREAD)
        self.assertFalse(self.fake.asked)
        self.assertEqual(self.look_up(SPREAD)["state"], "found")

    def test_who_may_read_the_key(self):
        name = "pan_product_lookup.barcodelookup_key"
        for user in (self.employee, self.maker):
            with self.assertRaises(AccessError):
                self.env["ir.config_parameter"].with_user(user).get_param(name)
            with self.assertRaises(AccessError):
                self.env["res.config.settings"].with_user(user).default_get(
                    ["pan_barcodelookup_key"]
                )
        admin = new_test_user(self.env, "boss", "base.group_system")
        self.assertEqual(
            self.env["ir.config_parameter"].with_user(admin).get_param(name), KEY
        )


@tagged("post_install", "-at_install")
class TestRpc(HttpCase):
    def test_over_rpc(self):
        new_test_user(self.env, "employee", "base.group_user")
        new_test_user(
            self.env, "maker", "base.group_user,product.group_product_manager"
        )

        def call(method, *args, model="product.template"):
            params = {"model": model, "method": method, "args": args, "kwargs": {}}
            answer = self.url_open(
                "/web/dataset/call_kw", json={"params": params}
            ).json()
            return answer.get("result") or answer["error"]["data"]["name"]

        self.authenticate("employee", "employee")
        self.assertEqual(
            call("pan_lookup_barcode", SPREAD), "odoo.exceptions.AccessError"
        )
        self.authenticate("maker", "maker")
        self.assertEqual(call("pan_lookup_barcode", "123")["state"], "invalid")
        for private in ("_find", "_create_values", "_setting", "_ask"):
            refused = call(private, "barcodelookup_key", model="pan.product.lookup")
            self.assertEqual(refused, "odoo.exceptions.AccessError")
