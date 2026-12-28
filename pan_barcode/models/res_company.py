# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import fields, models


class ResCompany(models.Model):
    _inherit = "res.company"

    pan_barcode_blind = fields.Boolean(
        "Blind Count",
        help="Do not show the expected quantity while counting in the Barcode app.",
    )

    def _pan_barcode_types(self):
        """The operation types on the sheet: those the app opens, that have a barcode."""
        codes = self.env["pan.barcode"]._type_codes()
        return self.env["stock.picking.type"].search(
            [
                ("company_id", "in", self.ids),
                ("barcode", "!=", False),
                ("code", "in", codes),
            ]
        )


class ResConfigSettings(models.TransientModel):
    _inherit = "res.config.settings"

    pan_barcode_blind = fields.Boolean(
        related="company_id.pan_barcode_blind", readonly=False
    )
