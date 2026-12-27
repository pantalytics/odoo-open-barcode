# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import models


class ChangeProductionQty(models.TransientModel):
    _inherit = "change.production.qty"

    def change_prod_qty(self):
        """Odoo takes an order that is being made for made as a whole, and writes the new quantity as
        produced, with its components. When pieces were scanned, those are what was made."""
        scanned = {
            order: order.qty_producing
            for order in self.mo_id
            if order._pan_barcode_is_scanned()
        }
        keep = [order.id for order in scanned]
        res = super(
            ChangeProductionQty, self.with_context(pan_barcode_keep=keep)
        ).change_prod_qty()
        for order, qty in scanned.items():
            order.qty_producing = qty
        return res
