# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from . import models


def uninstall_hook(env):
    """A scanned finished line is picked while its order is open. Without this app Odoo takes that for
    produced already: it refuses a serial number, or takes components off once more. The quantity and
    the lots are on the order, and Odoo makes the lines of them when it is done."""
    orders = env["mrp.production"].search([("state", "not in", ("done", "cancel"))])
    for order in orders.filtered(lambda order: order._pan_barcode_is_scanned()):
        moves = order.move_finished_ids.filtered(
            lambda move, own=order: move.product_id == own.product_id
        )
        moves.move_line_ids.filtered("picked").unlink()
        moves.picked = False
