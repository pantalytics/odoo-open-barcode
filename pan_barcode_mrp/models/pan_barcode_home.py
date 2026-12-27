# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import _, api, models
from odoo.addons.pan_barcode.models.pan_barcode import Refused
from odoo.addons.pan_barcode.models.pan_barcode_home import PAGE
from odoo.exceptions import AccessError, UserError, ValidationError
from odoo.fields import Domain
from odoo.tools import format_datetime

from .pan_barcode import ORDER

WAITING = ("confirmed", "progress", "to_close")


class PanBarcode(models.AbstractModel):
    """Manufacturing on the first screen, for who may do it."""

    _inherit = "pan.barcode"

    @api.model
    def _may_make(self):
        return self.env.user.has_group("mrp.group_mrp_user")

    @api.model
    def _type_codes(self):
        codes = super()._type_codes()
        return [*codes, "mrp_operation"] if self._may_make() else codes

    @api.model
    def _type_counts(self, picking_type):
        if picking_type.code != "mrp_operation":
            return super()._type_counts(picking_type)
        orders = self.env[ORDER].search(self._waiting_orders(picking_type.id))
        ready = orders.filtered(lambda order: self._order_state(order)[0] == "assigned")
        return {
            "ready": len(ready),
            "waiting": len(orders - ready),
            "late": picking_type.count_mo_late,
        }

    @api.model
    def _waiting_orders(self, type_id):
        return Domain("picking_type_id", "=", type_id) & Domain("state", "in", WAITING)

    @api.model
    def _order_values(self, orders):
        values = []
        for order in orders:
            state, state_name = self._order_state(order)
            qty = f"{order.product_qty:g} {order.product_uom_id.name}"
            values.append(
                {
                    "model": ORDER,
                    "id": order.id,
                    "name": order.name,
                    "partner": f"{order.product_id.display_name} · {qty}",
                    "origin": order.origin or "",
                    "state": state,
                    "state_name": state_name,
                    "date": format_datetime(
                        self.env, order.date_start, dt_format="short"
                    )
                    if order.date_start
                    else "",
                    "lines": len(order.move_raw_ids),
                    "started": order.state in ("progress", "to_close"),
                    "user": order.user_id.name or "",
                    "type": order.picking_type_id.name,
                }
            )
        return values

    @api.model
    def transfers(self, type_id, offset=0):
        picking_type = self.env["stock.picking.type"].browse(type_id)
        if picking_type.code != "mrp_operation":
            return super().transfers(type_id, offset)
        self._check_user()
        self._check_maker()
        orders = self.env[ORDER].search(self._waiting_orders(type_id))
        found = orders.sorted(lambda order: self._order_state(order)[0] != "assigned")
        return {
            "total": len(found),
            "transfers": self._order_values(found[offset : offset + PAGE]),
        }

    @api.model
    def _check_maker(self):
        if not self._may_make():
            raise AccessError(_("This is for users of Manufacturing."))

    # -- a new order ---------------------------------------------------------------------------

    @api.model
    def product_to_make(self, codes, type_id=False):
        """The product a code is of, when it can be made: what the screen asks how many of."""
        self._check_user()
        self._check_maker()
        codes = [code for code in codes if isinstance(code, str) and code][:10]
        product = self._find_products(codes, self.env.company)[:1]
        if not product:
            return {"refused": "unknown", "message": _("Unknown barcode: %s", codes[0])}
        picking_type = self.env["stock.picking.type"].browse(type_id or [])
        if not self._bom_of(product, picking_type):
            return {
                "refused": "bom",
                "message": _("%s has no bill of materials.", product.display_name),
            }
        return self._to_make(product)

    @api.model
    def _to_make(self, product):
        return {
            "id": product.id,
            "name": product.display_name,
            "unit": product.uom_id.name,
        }

    @api.model
    def _where_to_make(self, product):
        """The operation types that have a bill of materials for it: with several the user says which."""
        types = self.env["stock.picking.type"].search(
            [("code", "=", "mrp_operation"), ("company_id", "=", self.env.company.id)]
        )
        return types.filtered(lambda one: self._bom_of(product, one))

    @api.model
    def _bom_of(self, product, picking_type):
        return self.env["mrp.bom"]._bom_find(
            product,
            picking_type=picking_type,
            company_id=self.env.company.id,
            bom_type="normal",
        )[product]

    @api.model
    def new_order(self, product_id, qty, type_id=False):
        """An order for a product, confirmed and reserved, ready to scan."""
        self._check_user()
        self._check_maker()
        try:
            product = self._readable("product.product", product_id)
            qty = product.uom_id.round(self._quantity(qty))
            if not product or product.uom_id.compare(qty, 0) <= 0:
                raise Refused("zero", _("Enter how many to make."))
            picking_type = self._readable("stock.picking.type", type_id)
            if not picking_type:
                picking_type = self._where_to_make(product)
            if len(picking_type) > 1 or picking_type.code not in (
                False,
                "mrp_operation",
            ):
                raise Refused(
                    "type", _("Choose where to make %s.", product.display_name)
                )
            bom = self._bom_of(product, picking_type)
            if not bom:
                raise Refused(
                    "bom", _("%s has no bill of materials.", product.display_name)
                )
            vals = {
                "product_id": product.id,
                "product_qty": qty,
                "product_uom_id": product.uom_id.id,
                "bom_id": bom.id,
            }
            if picking_type:
                vals["picking_type_id"] = picking_type.id
            with self.env.cr.savepoint():
                order = self.env[ORDER].create(vals)
                order.action_confirm()
                order.action_assign()
        except Refused as refused:
            return {"refused": refused.code, "message": refused.message}
        except (UserError, ValidationError) as error:
            return {"refused": "error", "message": str(error)}
        return {"model": ORDER, "id": order.id}

    # -- what is this code ---------------------------------------------------------------------

    @api.model
    def _scan_document(self, codes):
        if self._may_make():
            order = self.env[ORDER].search([("name", "in", codes)], limit=1)
            if order:
                return {"kind": "document", "model": ORDER, "id": order.id}
        return super()._scan_document(codes)

    @api.model
    def _scan_origin(self, codes):
        found = super()._scan_origin(codes)
        orders = self._may_make() and self.env[ORDER].search(
            [("origin", "in", codes), ("state", "in", WAITING)], limit=PAGE
        )
        if not orders:
            return found
        if not found and len(orders) == 1:
            return {"kind": "document", "model": ORDER, "id": orders.id}
        transfers = (found or {}).get("transfers") or (
            self._transfer_values(self.env["stock.picking"].browse(found["id"]))
            if found
            else []
        )
        return {
            "kind": "list",
            "name": codes[0],
            "transfers": transfers + self._order_values(orders),
        }

    @api.model
    def _info(self, record, name, stock_domain, waiting_domain, count=False):
        """The orders that wait for it too, and for a product that can be made: a new one."""
        info = super()._info(record, name, stock_domain, waiting_domain, count)
        if not self._may_make():
            return info
        raw = "move_raw_ids.move_line_ids."
        domain = {
            "product.product": Domain("move_raw_ids.product_id", "=", record.id)
            | Domain("product_id", "=", record.id),
            "stock.lot": Domain(raw + "lot_id", "=", record.id)
            | Domain("lot_producing_ids", "=", record.id),
            "stock.package": Domain(raw + "package_id", "=", record.id),
            "stock.location": Domain(raw + "location_id", "child_of", record.id),
        }[record._name]
        orders = self.env[ORDER].search(
            domain & Domain("state", "in", WAITING), limit=PAGE
        )
        info["transfers"] += self._order_values(orders)
        if record._name == "product.product":
            types = self._where_to_make(record)
            info["make"] = [
                {
                    **self._to_make(record),
                    "type": one.id,
                    "where": one.display_name if len(types) > 1 else "",
                }
                for one in types
            ]
        return info

    @api.model
    def _scan_elsewhere(self, codes):
        found = super()._scan_elsewhere(codes)
        others = self.env.user.company_ids - self.env.companies
        if found or not others or not self._may_make():
            return found
        order = (
            self.env[ORDER]
            .sudo()
            .search([("name", "in", codes), ("company_id", "in", others.ids)], limit=1)
        )
        return order and {
            "kind": "company",
            "message": _(
                "This is an order of %s. Switch to that company first.",
                order.company_id.name,
            ),
        }
