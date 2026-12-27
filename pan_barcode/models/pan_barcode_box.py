# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import _, api, models

from .pan_barcode import Refused


class PanBarcode(models.AbstractModel):
    """The box that Odoo has on a line before it is picked: picking for several transfers at once.
    What is scanned goes in it, until another package is scanned."""

    _inherit = "pan.barcode"

    @api.model
    def _check_box(self, document, piece):
        """The screen says which box it chose. It is where the piece goes, and for one transfer."""
        box = piece["box"]
        if not box or piece["result_package_id"] != box:
            return
        outer = box.outermost_package_id
        inside = self._open_moves(document).move_line_ids.filtered(
            lambda line: (
                line.picked and line.result_package_id.outermost_package_id == outer
            )
        )
        picking = piece["picking"]
        if (not picking and len(self._pickings(document)) > 1) or (
            inside.picking_id - picking
        ):
            raise Refused(
                "package",
                _(
                    "These are for different transfers. Put each in a package of its own."
                ),
            )
        dest = piece["location_dest_id"]
        self._check_place(box, dest)
        if inside and inside[:1].location_dest_id != dest:
            self._is_elsewhere(box, inside[:1].location_dest_id)
