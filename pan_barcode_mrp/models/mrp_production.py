# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import api, models


class MrpProduction(models.Model):
    _inherit = "mrp.production"

    @api.depends("move_finished_ids.state", "move_finished_ids.picked")
    def _get_produced_qty(self):
        """What is produced is what is done. Odoo also counts a line that is only picked, and a scan
        picks it: the order would be produced before it is, and Odoo takes that off what is booked."""
        res = super()._get_produced_qty()
        for production in self:
            done = production.move_finished_ids.filtered(
                lambda move, own=production: (
                    move.state == "done" and move.product_id == own.product_id
                )
            )
            production.qty_produced = sum(done.mapped("quantity"))
        return res

    def _pan_barcode_is_scanned(self):
        """Whether finished pieces were scanned: what is made is what those lines say."""
        moves = self.move_finished_ids.filtered(
            lambda move: (
                move.state not in ("done", "cancel")
                and move.product_id == self.product_id
            )
        )
        return any(moves.move_line_ids.mapped("picked"))

    def _set_qty_producing(self, pick_manual_consumption_moves=True):
        # Another quantity was asked, not made: see `change.production.qty`.
        if self.id in self.env.context.get("pan_barcode_keep", ()):
            return None
        return super()._set_qty_producing(pick_manual_consumption_moves)

    def _post_inventory(self, cancel_backorder=False):
        """Closed from the form or a tablet, with something scanned: what still waits is not made.
        Odoo writes the quantity on the move and takes the difference off its last lines, which can
        be the scanned ones."""
        moves = self.move_finished_ids.filtered(
            lambda move: move.state not in ("done", "cancel") and move.picked
        )
        for move in moves:
            waiting = move.move_line_ids.filtered(lambda line: not line.picked)
            if waiting != move.move_line_ids:
                waiting.unlink()
        return super()._post_inventory(cancel_backorder=cancel_backorder)

    def _are_finished_serials_already_produced(self, lots, excluded_sml=None):
        """The scanned line of this very order has the serial number already: that is not a second one."""
        own = self.move_finished_ids.filtered(
            lambda move: move.state != "done" and move.product_id == self.product_id
        ).move_line_ids
        excluded = own | (excluded_sml or own.browse())
        return super()._are_finished_serials_already_produced(
            lots, excluded_sml=excluded
        )

    def action_pan_barcode(self):
        self.ensure_one()
        action = self.env["ir.actions.actions"]._for_xml_id(
            "pan_barcode.action_pan_barcode"
        )
        return {**action, "params": {"screen": f"{self._name}-{self.id}"}}
