# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import api, models


class PanBarcode(models.AbstractModel):
    """A document that is opened while scans for it still wait on the device: they can be of
    products, packages and places that the document itself does not know yet."""

    _inherit = "pan.barcode"

    @api.model
    def _add_waiting(self, document, payload, scans):
        """What these scans name goes along, as far as this user may see it."""
        pieces = [
            piece
            for scan in scans[:500]
            if isinstance(scan, dict)
            for piece in [scan, *(scan.get("show") or [])]
        ]

        def named(model, *keys):
            ids = set()
            for piece in pieces:
                for key in keys:
                    value = piece.get(key)
                    values = value if isinstance(value, list) else [value]
                    # A new package is True or its name, not a number.
                    ids |= {one for one in values if type(one) is int and one > 0}
            records = self.env[model].browse(sorted(ids)).exists()
            return records._filtered_access("read")

        products = named("product.product", "product", "products")
        known = {record["id"] for record in payload["records"]["products"]}
        products = products.filtered(lambda product: product.id not in known)
        stock = self.env["stock.quant"]
        if "stock" in payload:
            stock = self._stock(document, products) if products else stock
            payload["stock"] += [self._stock_values(quant) for quant in stock]
        more = self._records(
            document,
            products=products,
            lots=stock.lot_id,
            packages=named("stock.package", "package", "result") | stock.package_id,
            locations=named("stock.location", "location", "dest", "home")
            | stock.location_id,
            owners=named("res.partner", "owner") | stock.owner_id,
        )
        for kind, values in more.items():
            payload["records"][kind] += values
