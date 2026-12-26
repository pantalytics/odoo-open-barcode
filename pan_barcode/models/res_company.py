# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import fields, models


class ResCompany(models.Model):
    _inherit = "res.company"

    pan_barcode_blind = fields.Boolean(
        "Blind Count",
        help="Do not show the expected quantity while counting in the Barcode app.",
    )


class ResConfigSettings(models.TransientModel):
    _inherit = "res.config.settings"

    pan_barcode_blind = fields.Boolean(
        related="company_id.pan_barcode_blind", readonly=False
    )
