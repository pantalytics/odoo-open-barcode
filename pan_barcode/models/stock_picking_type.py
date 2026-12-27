# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import fields, models

SCAN = [("optional", "Optional"), ("required", "Required")]
ASK = [("ask", "Ask"), ("refuse", "Refuse")]


class StockPickingType(models.Model):
    _inherit = "stock.picking.type"

    pan_barcode_source = fields.Selection(
        SCAN,
        "Scan Source Location",
        default="optional",
        required=True,
        help="Required: a product only counts after its location was scanned.",
    )
    pan_barcode_product = fields.Selection(
        SCAN,
        "Scan Product",
        default="optional",
        required=True,
        help="Required: a product cannot be chosen from a list or typed.",
    )
    pan_barcode_tracking = fields.Selection(
        SCAN,
        "Scan Lot/Serial Number",
        default="optional",
        required=True,
        help="Required: a lot or serial number cannot be chosen from a list or typed.",
    )
    pan_barcode_destination = fields.Selection(
        SCAN,
        "Scan Destination Location",
        default="optional",
        required=True,
        help="Required: validating waits until every product was put on a scanned location.",
    )
    pan_barcode_pack = fields.Selection(
        SCAN,
        "Put in Pack",
        default="optional",
        required=True,
        help="Required: validating waits until every product is in a package.",
    )
    pan_barcode_extra = fields.Selection(
        ASK, "Products Not on the Transfer", default="ask", required=True
    )
    pan_barcode_over = fields.Selection(
        ASK, "More than Asked", default="ask", required=True
    )
    pan_barcode_lot = fields.Selection(
        ASK, "Other Lot than Reserved", default="ask", required=True
    )
    pan_barcode_typing = fields.Boolean(
        "Type Quantities", default=True, help="Untick to count by scanning only."
    )
    pan_barcode_all = fields.Boolean(
        "Validate Without Scanning",
        default=True,
        help="With nothing scanned, take all quantities as asked, after a question.",
    )

    pan_barcode_hide_lots = fields.Boolean(
        "Hide Reserved Lots",
        help="Do not show which lot or serial number was reserved.",
    )

    def _pan_barcode_settings(self):
        """What the screen has to know of an operation type."""
        self.ensure_one()
        settings = {
            name.removeprefix("pan_barcode_"): self[name]
            for name in (
                "pan_barcode_source",
                "pan_barcode_product",
                "pan_barcode_tracking",
                "pan_barcode_destination",
                "pan_barcode_pack",
                "pan_barcode_extra",
                "pan_barcode_over",
                "pan_barcode_lot",
                "pan_barcode_typing",
                "pan_barcode_all",
                "pan_barcode_hide_lots",
            )
        }
        return {
            **settings,
            "id": self.id,
            "name": self.name,
            "code": self.code,
            "create_lots": self.use_create_lots,
            "existing_lots": self.use_existing_lots,
        }
