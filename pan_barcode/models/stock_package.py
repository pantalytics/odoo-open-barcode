# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import models


class StockPackage(models.Model):
    _inherit = "stock.package"

    def _apply_dest_to_package(self, processed_package_ids=None):
        """Odoo takes a box off its pallet too, but it can check the pallet for the other boxes first:
        then it finds this one, already somewhere else, and refuses the transfer."""
        done = processed_package_ids or ()
        self.filtered(
            lambda package: not package.package_dest_id and package.id not in done
        ).parent_package_id = False
        return super()._apply_dest_to_package(processed_package_ids)
