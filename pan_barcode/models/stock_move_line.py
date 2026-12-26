# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import fields, models


class StockMoveLine(models.Model):
    _inherit = "stock.move.line"

    pan_barcode_placed = fields.Boolean(
        "Destination Scanned",
        copy=False,
        readonly=True,
        help="The destination location was scanned in the Barcode app.",
    )
