# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import api, models


class PanBarcode(models.AbstractModel):
    """What the screen needs beside the document itself: a document that is opened while scans for
    it still wait on the device, and packages with other products in them."""

    _inherit = "pan.barcode"

    @api.model
    def _products_in(self, packages):
        """{package: products in it}, also those in packages in it. The screen asks for what is in a
        package that has something else in it than the document's own products."""
        found = {}
        if packages:
            groups = self.env["stock.quant"]._read_group(
                [("package_id", "child_of", packages.ids), ("quantity", ">", 0)],
                ["package_id", "product_id"],
            )
            for package, product in groups:
                for outer in (package.parent_path or "").split("/")[:-1]:
                    found.setdefault(int(outer), set()).add(product.id)
        return found

    @api.model
    def _add_waiting(self, document, payload, scans):
        """What these scans name goes along, as far as this user may see it. And which of them were
        taken already (`taken`), when the device never heard: they are in the lines."""
        numbers = [scan.get("uid") for scan in scans if isinstance(scan, dict)][:5000]
        own = self.env["pan.barcode.scan"]._own(document, numbers)
        payload["taken"] = own.mapped("uid")
        pieces = [
            piece
            for scan in scans[:500]
            if isinstance(scan, dict)
            for piece in [scan, *(scan.get("show") or scan.get("scans") or [])]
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
