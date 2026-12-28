# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import fields, models


class StockLot(models.Model):
    _inherit = "stock.lot"

    pan_barcode_production_id = fields.Many2one(
        "mrp.production",
        "Made by Scanning On",
        copy=False,
        readonly=True,
        index="btree_not_null",
        ondelete="set null",
        help="The manufacturing order where this lot was made in the Barcode app. When the scan is"
        " undone and the lot is used nowhere, it is deleted again.",
    )
