# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import api, fields, models


class ProductTemplate(models.Model):
    _inherit = "product.template"

    pan_lookup_source = fields.Selection(
        [("barcodelookup", "Barcode Lookup"), ("openfoodfacts", "Open Food Facts")],
        string="Product Data",
        help="Where the data of this product was looked up.",
    )

    @api.model
    def pan_lookup_barcode(self, barcode, product_tmpl_id=False):
        """What the product form shows of a barcode. Writes nothing."""
        self.check_access("create")
        product = self.browse(product_tmpl_id if type(product_tmpl_id) is int else [])
        return self.env["pan.product.lookup"]._find(barcode, product)
