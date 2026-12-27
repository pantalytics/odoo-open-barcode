# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import api, fields, models
from odoo.tools.sql import column_exists, create_column


class StockQuant(models.Model):
    _inherit = "stock.quant"

    pan_barcode_requested = fields.Boolean(
        "Count Requested",
        compute="_compute_pan_barcode_requested",
        store=True,
        readonly=False,
        help="Set by Request a Count, for its date. Another date, as applying gives, ends it.",
    )
    pan_barcode_assigned_id = fields.Many2one(
        "res.users",
        "Count Was Assigned To",
        compute="_compute_pan_barcode_assigned_id",
        store=True,
        readonly=False,
        help="Who had to count this, while Assigned To is who counted it.",
    )

    def _auto_init(self):
        # Empty for the quants that are there: nothing to compute for a million of them.
        for name, kind in (
            ("pan_barcode_requested", "bool"),
            ("pan_barcode_assigned_id", "int4"),
        ):
            if not column_exists(self.env.cr, self._table, name):
                create_column(self.env.cr, self._table, name, kind)
        return super()._auto_init()

    @api.depends("inventory_date")
    def _compute_pan_barcode_requested(self):
        self.pan_barcode_requested = False

    @api.depends("inventory_quantity_set")
    def _compute_pan_barcode_assigned_id(self):
        self.pan_barcode_assigned_id = False


class StockRequestCount(models.TransientModel):
    _inherit = "stock.request.count"

    def _get_values_to_write(self):
        return {**super()._get_values_to_write(), "pan_barcode_requested": True}
