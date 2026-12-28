# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo.tests import TransactionCase, new_test_user

from .fake import KEY, Fake


class LookupCase(TransactionCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.company = cls.env["res.company"].create(
            {"name": "Lookup", "currency_id": cls.env.ref("base.EUR").id}
        )
        cls.other = cls.env["res.company"].create({"name": "Other"})
        cls.maker = new_test_user(
            cls.env,
            "maker",
            "base.group_user,product.group_product_manager",
            company_id=cls.company.id,
            company_ids=[(6, 0, cls.company.ids)],
        )
        cls.employee = new_test_user(cls.env, "employee", "base.group_user")
        cls.fake = Fake()
        cls.addClassCleanup(cls.fake.stop)

    def setUp(self):
        super().setUp()
        # The count of requests has a cursor of its own: here that is this test's.
        self.registry_enter_test_mode()
        self.env["pan.product.lookup.call"].search([]).unlink()
        self.fake.asked.clear()
        self.fake.answers.clear()
        services = self.fake.instead()
        services.__enter__()
        self.addCleanup(services.__exit__, None, None, None)
        self.use(key=KEY, food=True)
        self.Template = self.env["product.template"].with_user(self.maker)

    def use(self, key=False, food=False):
        settings = self.env["ir.config_parameter"].sudo()
        settings.set_param("pan_product_lookup.barcodelookup_key", key)
        settings.set_param("pan_product_lookup.open_food_facts", food)

    def look_up(self, barcode, **more):
        return self.Template.pan_lookup_barcode(barcode, **more)
