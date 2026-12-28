# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import Command
from odoo.addons.pan_barcode.tests.common import BarcodeCase
from odoo.tests import new_test_user

MAKER = "stock.group_stock_user,mrp.group_mrp_user"


class OrderCase(BarcodeCase):
    """A table of 4 bolts and 0.5 glue (a lot)."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.maker = new_test_user(cls.env, login="maker", groups=MAKER)
        cls.colleague = new_test_user(cls.env, login="colleague", groups=MAKER)
        cls.app = cls.env["pan.barcode"].with_user(cls.maker)
        cls.make = cls.warehouse.manu_type_id
        cls.table = cls._product("Table")
        cls.lot = cls._lot(cls.lotted, "GLUE-1")
        cls._put(cls.product, 100)
        cls._put(cls.lotted, 20, lot_id=cls.lot)
        cls.bom = cls._bom(cls.table, (cls.product, 4), (cls.lotted, 0.5))

    @classmethod
    def _lot(cls, product, name):
        return cls.env["stock.lot"].create({"name": name, "product_id": product.id})

    @classmethod
    def _bom(cls, product, *lines, made=(), **vals):
        return cls.env["mrp.bom"].create(
            {
                "product_tmpl_id": product.product_tmpl_id.id,
                "product_qty": 1,
                "bom_line_ids": [
                    Command.create({"product_id": part.id, "product_qty": qty})
                    for part, qty in lines
                ],
                "byproduct_ids": [
                    Command.create({"product_id": part.id, "product_qty": qty})
                    for part, qty in made
                ],
                **vals,
            }
        )

    @classmethod
    def _order(cls, product=None, qty=10, **vals):
        order = cls.env["mrp.production"].create(
            {
                "product_id": (product or cls.table).id,
                "product_qty": qty,
                "picking_type_id": cls.make.id,
                **vals,
            }
        )
        order.action_confirm()
        order.action_assign()
        return order

    def _add(self, product, qty=1, **more):
        """What the screen sends: the server says itself which side a product is on."""
        return {"product": product.id, "qty": qty, **more}

    def _close(self, order, user=None, **answers):
        app = self.app.with_user(user) if user else self.app
        return app.validate(order._name, order.id, answers)

    def _used(self, order, product):
        return sum(
            order.move_raw_ids.filtered(
                lambda move: move.product_id == product and move.state == "done"
            )
            .filtered(lambda move: move.location_dest_id.usage == "production")
            .move_line_ids.mapped("quantity_product_uom")
        )

    def _lines(self, order, product):
        lines = (order.move_raw_ids | order.move_finished_ids).move_line_ids
        return lines.filtered(lambda line: line.product_id == product and line.picked)
