# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import models


class StockPickingType(models.Model):
    _inherit = "stock.picking.type"

    def _pan_barcode_settings(self):
        return {
            **super()._pan_barcode_settings(),
            "create_component_lots": self.use_create_components_lots,
        }
