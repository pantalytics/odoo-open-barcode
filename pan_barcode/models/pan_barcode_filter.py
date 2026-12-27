# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import api, models
from odoo.fields import Domain

from .pan_barcode_home import PAGE, WAITING


class PanBarcode(models.AbstractModel):
    """The list of an operation type, down to what has a scanned product, package or transfer."""

    _inherit = "pan.barcode"

    @api.model
    def _waiting_pickings(self, codes, type_id):
        """A name or a source document says more than what is in it."""
        waits = Domain("picking_type_id", "=", type_id) & Domain("state", "in", WAITING)
        Picking = self.env["stock.picking"]
        named = Domain("name", "in", codes) | Domain("origin", "in", codes)
        if found := Picking.search(waits & named):
            return found
        packages = self.env["stock.package"].search([("name", "in", codes)])
        if packages:
            # Also of a pallet: what is on it.
            inside = Domain("package_id", "child_of", packages.ids) | Domain(
                "result_package_id", "child_of", packages.ids
            )
            return Picking.search(waits & Domain("move_line_ids", "any", inside))
        products = self._find_products(codes, self.env.company)
        return Picking.search(
            waits
            & Domain(
                "move_ids",
                "any",
                [("product_id", "in", products.ids), ("state", "!=", "cancel")],
            )
        )

    @api.model
    def _waiting_with(self, codes, type_id):
        """The cards of what waits for this type with one of these codes."""
        return self._transfer_values(self._waiting_pickings(codes, type_id)[:PAGE])
