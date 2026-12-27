# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import api, models
from odoo.fields import Domain

from .pan_barcode_check import STOCK


class PanBarcode(models.AbstractModel):
    """Hide Reserved Lots: who picks reads the number from the shelf, not from the screen. So the
    screen is not told either."""

    _inherit = "pan.barcode"

    @api.model
    def _hides_lots(self, document):
        return bool(self._picking_type(document).pan_barcode_hide_lots)

    @api.model
    def _shown(self, lines):
        """The lines of which the lot may be told: not one that waits and comes from stock."""
        if lines._name != "stock.move.line":
            return lines
        return lines.filtered(
            lambda line: (
                line.picked
                or line.location_id.usage not in STOCK
                or not line.move_id.picking_type_id.pan_barcode_hide_lots
            )
        )

    @api.model
    def _line_values(self, line):
        values = super()._line_values(line)
        return values if self._shown(line) else {**values, "lot": False, "lot_name": ""}

    @api.model
    def _telling(self):
        """Move lines whose lot may be told on the first screen."""
        return Domain("picked", "=", True) | Domain(
            "move_id.picking_type_id.pan_barcode_hide_lots", "=", False
        )
