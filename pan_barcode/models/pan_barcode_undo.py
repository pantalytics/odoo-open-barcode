# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import _, api, models
from odoo.tools import float_compare, float_is_zero

from .pan_barcode import Refused


class PanBarcode(models.AbstractModel):
    """Taking a scan back."""

    _inherit = "pan.barcode"

    @api.model
    def _remove(self, document, piece, qty):
        """Undo: `qty` is negative. What is taken off waits again where it was taken, as far as it was
        asked. Not with Odoo's Check Availability: that puts it on a line that is picked."""
        left = -qty
        lines = self._matching(document, piece)
        digits = self.env["decimal.precision"].precision_get("Product Unit")
        if (
            float_compare(sum(lines.mapped("quantity")), left, precision_digits=digits)
            < 0
        ):
            raise Refused(
                "changed",
                _(
                    "There is less of %s on the line than you take off.",
                    piece["product_id"].display_name,
                ),
            )
        for line in reversed(lines):
            if float_compare(left, 0, precision_digits=digits) <= 0:
                break
            part, move, uom = (
                min(left, line.quantity),
                line.move_id,
                line.product_uom_id,
            )
            back = {
                name: line[name]
                for name in ("lot_id", "package_id", "owner_id", "location_id")
            }
            dest = (
                move.location_dest_id
                if line.pan_barcode_placed
                else line.location_dest_id
            )
            left -= part
            if float_is_zero(line.quantity - part, precision_digits=digits):
                line.unlink()
            else:
                line.quantity -= part
            self._wait_again(
                move, back, dest, self._to_base(uom, part, move.product_id)
            )

    @api.model
    def _wait_again(self, move, back, dest, base):
        product = move.product_id
        base = min(
            base,
            move.product_qty - sum(move.move_line_ids.mapped("quantity_product_uom")),
        )
        if product.uom_id.compare(base, 0) <= 0:
            return
        if move._should_bypass_reservation():
            back["lot_id"] = self.env["stock.lot"]
        waiting = move.move_line_ids.filtered(
            lambda line: (
                not line.picked
                and all(line[name] == value for name, value in back.items())
            )
        )[:1]
        if waiting:
            waiting.quantity += product.uom_id._compute_quantity(
                base, waiting.product_uom_id, rounding_method="HALF-UP"
            )
            return
        self.env["stock.move.line"].create(
            {
                **{name: value.id for name, value in back.items()},
                "product_id": product.id,
                "product_uom_id": product.uom_id.id,
                "quantity": base,
                "picked": False,
                "location_dest_id": dest.id,
                "move_id": move.id,
                "picking_id": move.picking_id.id,
            }
        )
