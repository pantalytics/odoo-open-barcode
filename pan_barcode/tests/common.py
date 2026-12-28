# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from uuid import uuid4

from odoo.tests import TransactionCase, new_test_user


class BarcodeCase(TransactionCase):
    """A warehouse with two shelves, and a user who is a plain Inventory user."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        groups = (
            "group_stock_multi_locations",
            "group_production_lot",
            "group_tracking_lot",
            "group_tracking_owner",
        )
        everybody = cls.env.ref("base.group_user")
        everybody.implied_ids |= cls.env.ref("uom.group_uom")
        for group in groups:
            everybody.implied_ids |= cls.env.ref(f"stock.{group}")
        cls.warehouse = cls.env["stock.warehouse"].create(
            {"name": "Barcode", "code": "BRC"}
        )
        cls.stock = cls.warehouse.lot_stock_id
        cls.shelf_a, cls.shelf_b = cls.env["stock.location"].create(
            [
                {"name": name, "barcode": f"BRC-{name}", "location_id": cls.stock.id}
                for name in ("A", "B")
            ]
        )
        cls.vendors = cls.env.ref("stock.stock_location_suppliers")
        cls.customers = cls.env.ref("stock.stock_location_customers")
        cls.product = cls._product("Bolt")
        cls.other = cls._product("Nut")
        cls.lotted = cls._product("Glue", tracking="lot")
        cls.serial = cls._product("Drill", tracking="serial")
        cls.user = new_test_user(
            cls.env, login="picker", groups="stock.group_stock_user"
        )
        cls.mate = new_test_user(cls.env, login="mate", groups="stock.group_stock_user")
        cls.app = cls.env["pan.barcode"].with_user(cls.user)

    @classmethod
    def _product(cls, name, **vals):
        return cls.env["product.product"].create(
            {"name": name, "is_storable": True, "barcode": f"TEST-{name}", **vals}
        )

    @classmethod
    def _transfer(cls, code, *lines):
        kind = {
            "incoming": cls.warehouse.in_type_id,
            "outgoing": cls.warehouse.out_type_id,
            "internal": cls.warehouse.int_type_id,
        }[code]
        source = cls.vendors if code == "incoming" else cls.stock
        dest = cls.customers if code == "outgoing" else cls.stock
        ends = {"location_id": source.id, "location_dest_id": dest.id}
        moves = [
            (0, 0, {"product_id": product.id, "product_uom_qty": qty, **ends})
            for product, qty in lines
        ]
        picking = cls.env["stock.picking"].create(
            {"picking_type_id": kind.id, "move_ids": moves, **ends}
        )
        if lines:
            picking.action_confirm()
            picking.action_assign()
        return picking

    @classmethod
    def _put(cls, product, qty, location=None, **more):
        cls.env["stock.quant"]._update_available_quantity(
            product, location or cls.stock, qty, **more
        )

    def _scan(self, document, *scans, user=None):
        """Send scans; the answers."""
        ops = [{"uid": uuid4().hex, "kind": "add", "qty": 1, **scan} for scan in scans]
        app = self.app.with_user(user) if user else self.app
        return app.save(document._name, document.id, ops)["results"]

    def _uids(self, results):
        return [result["uid"] for result in results]

    def _undo(self, document, *results, **more):
        return self._scan(document, {"kind": "undo", "of": self._uids(results)}, **more)

    def _place(self, document, location, *results, **more):
        place = {"kind": "place", "dest": location.id, "of": self._uids(results)}
        return self._scan(document, place, **more)

    def _codes(self, results):
        return [result.get("code") or "ok" for result in results]

    def _picked(self, picking):
        return sum(
            picking.move_line_ids.filtered("picked").mapped("quantity_product_uom")
        )

    def _waiting(self, picking):
        return sum(
            picking.move_line_ids.filtered(lambda line: not line.picked).mapped(
                "quantity_product_uom"
            )
        )

    def _on_hand(self, product, location=None, **more):
        return self.env["stock.quant"]._get_available_quantity(
            product, location or self.stock, allow_negative=True, **more
        )
