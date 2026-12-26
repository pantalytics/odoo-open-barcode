# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import models


class StockPickingBatch(models.Model):
    _inherit = "stock.picking.batch"

    def action_pan_barcode(self):
        self.ensure_one()
        action = self.env["ir.actions.actions"]._for_xml_id(
            "pan_barcode.action_pan_barcode"
        )
        return {**action, "params": {"screen": f"{self._name}-{self.id}"}}
