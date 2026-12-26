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

    def _get_lines_not_entire_pack(self):
        # Odoo calls this after a delete, when the lines have lost the group they are read in: on a
        # transfer of 300 lines that was 300 queries for every scan that completes a line.
        return super(StockMoveLine, self.with_prefetch())._get_lines_not_entire_pack()
