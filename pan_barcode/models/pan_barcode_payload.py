# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import _, api, models
from odoo.fields import Domain

from .pan_barcode import Refused

# More than this is not sent along at the start: the screen asks for it when it is scanned.
LOCATIONS = 3000
STOCK = 5000
# What one barcode can hold: a large QR code has about four thousand characters.
CODES = 1000


class PanBarcode(models.AbstractModel):
    """What goes to the screen: a document with everything needed to know what a scan means."""

    _inherit = "pan.barcode"

    @api.model
    def open_document(self, model, res_id, scans=None):
        """`scans`: what still waits on the device for this document."""
        try:
            document = self._document(model, res_id)
        except Refused as refused:
            return {"refused": refused.code, "message": refused.message}
        payload = self._payload(document)
        if scans:
            self._add_waiting(document, payload, scans)
        return payload

    @api.model
    def check(self, model, res_id, sig):
        """The document again when somebody else changed it, for the screen that is open."""
        try:
            document = self._document(model, res_id)
        except Refused as refused:
            return {"refused": refused.code, "message": refused.message}
        return False if self._signature(document) == sig else self._payload(document)

    @api.model
    def _payload(self, document, products=None):
        """The document. With `products` only the lines and moves of those."""
        counting = document._name == "stock.location"
        lines = (
            self._quants(document, products)
            if counting
            else self._lines(document, products)
        )
        moves = self.env["stock.move"]
        if not counting:
            moves = self._all_moves(document).filtered(
                lambda move: move.state != "cancel"
            )
            if products is not None:
                moves = moves.filtered(lambda move: move.product_id in products)
        found = (
            products if products is not None else lines.product_id | moves.product_id
        )
        payload = {
            "document": self._header(document),
            "sig": self._signature(document),
            "moves": [self._move_values(move) for move in moves],
            "lines": [
                self._quant_values(line) if counting else self._line_values(line)
                for line in lines
            ],
            "only": products.ids if products is not None else False,
        }
        stock = self.env["stock.quant"]
        if not counting and not self._source(document).should_bypass_reservation():
            stock = self._stock(document, found) if found else stock
            payload["stock"] = [self._stock_values(quant) for quant in stock]
        if products is None:
            payload["settings"] = self._settings(document)
            payload["booked"] = {
                scan.uid: scan.booked
                for scan in self.env["pan.barcode.scan"]._own(document)
                if scan.booked
            }
        if counting:
            payload["serials"] = self._serials(lines.lot_id, document)
        payload["records"] = self._records(
            document,
            products=found,
            lots=self._shown(lines).lot_id | stock.lot_id,
            packages=lines.package_id
            | stock.package_id
            | (self.env["stock.package"] if counting else lines.result_package_id),
            locations=lines.location_id
            | stock.location_id
            | (
                document
                if counting
                else lines.location_dest_id | self._places(document, products)
            ),
            owners=lines.owner_id | stock.owner_id,
        )
        return payload

    @api.model
    def _places(self, document, products):
        """The locations of the document, to know them without asking the server."""
        ends = self._source(document) | self._destination(document)
        if products is not None:
            return ends
        inside = self.env["stock.location"].search(
            Domain(
                "id",
                "child_of",
                ends.filtered(lambda end: end.usage in ("internal", "transit")).ids,
            )
            & Domain("barcode", "!=", False)
            & Domain("usage", "in", ("internal", "transit")),
            limit=LOCATIONS,
        )
        return ends | inside

    @api.model
    def _lines(self, document, products):
        lines = self._all_lines(document).filtered(lambda line: line.state != "cancel")
        return (
            lines
            if products is None
            else lines.filtered(lambda line: line.product_id in products)
        )

    @api.model
    def _quants(self, document, products):
        domain = Domain("location_id", "=", document.id) & (
            Domain("quantity", "!=", 0) | Domain("inventory_quantity_set", "=", True)
        )
        if products is not None:
            domain &= Domain("product_id", "in", products.ids)
        return self.env["stock.quant"].search(domain, limit=STOCK)

    @api.model
    def _stock(self, document, products):
        domain = Domain("product_id", "in", products.ids) & Domain(
            "location_id", "child_of", self._source(document).id
        )
        return self.env["stock.quant"].search(
            domain & Domain("quantity", ">", 0), limit=STOCK
        )

    # -- the values of one thing ---------------------------------------------------------------

    @api.model
    def _header(self, document):
        if document._name == "stock.location":
            return {
                "model": document._name,
                "id": document.id,
                "name": document.display_name,
                "state": "count",
                "open": True,
                "planned": False,
                "code": "count",
                "location": document.id,
                "company": document.company_id.id or self.env.company.id,
            }
        picking = document
        states = dict(picking._fields["state"]._description_selection(self.env))
        return {
            "model": picking._name,
            "id": picking.id,
            "name": picking.name,
            "state": picking.state,
            "state_name": states[picking.state],
            "open": self._is_open(picking),
            "planned": self._is_planned(picking),
            "code": picking.picking_type_id.code,
            "partner": picking.partner_id.display_name or "",
            "origin": picking.origin or "",
            "location": picking.location_id.id,
            "dest": picking.location_dest_id.id,
            "company": picking.company_id.id,
        }

    @api.model
    def _settings(self, document):
        groups = {
            "lots": "stock.group_production_lot",
            "packages": "stock.group_tracking_lot",
            "locations": "stock.group_stock_multi_locations",
            "owners": "stock.group_tracking_owner",
        }
        picking_type = self._picking_type(document)
        return {
            **(
                {name: self.env.user.has_group(group) for name, group in groups.items()}
            ),
            "type": picking_type._pan_barcode_settings()
            if picking_type
            else {
                "code": "count",
                "typing": True,
                "create_lots": True,
                "existing_lots": True,
            },
            "blind": self.env.company.pan_barcode_blind,
            "digits": self.env["decimal.precision"].precision_get("Product Unit"),
            "nomenclature": self._nomenclature(),
            "package_types": self.env["stock.package.type"].search_read([], ["name"])
            if picking_type.set_package_type
            else [],
            "uoms": [
                {
                    "id": uom.id,
                    "name": uom.name,
                    "factor": uom.factor,
                    "root": uom.parent_path.split("/")[0],
                }
                for uom in self.env["uom.uom"]
                .with_context(active_test=False)
                .search([])
            ],
        }

    @api.model
    def _nomenclature(self):
        """The rules of the company, for the parser that `barcodes` has in the browser."""
        nomenclature = self.env.company.sudo().nomenclature_id
        rules = nomenclature.rule_ids.read(
            [
                "name",
                "sequence",
                "type",
                "encoding",
                "pattern",
                "alias",
                "gs1_content_type",
                "gs1_decimal_usage",
                "associated_uom_id",
            ],
            load=False,
        )
        return {
            "name": nomenclature.name or "",
            "upc_ean_conv": nomenclature.upc_ean_conv or "always",
            "is_gs1_nomenclature": nomenclature.is_gs1_nomenclature,
            "gs1_separator_fnc1": nomenclature.gs1_separator_fnc1,
            "rules": rules,
        }

    @api.model
    def _move_values(self, move):
        return {
            "id": move.id,
            "picking": move.picking_id.id,
            "product": move.product_id.id,
            "demand": move.product_qty,
            "location": move.location_id.id,
            "state": move.state,
        }

    @api.model
    def _line_values(self, line):
        lot = line.lot_id
        return {
            "id": line.id,
            "picking": line.picking_id.id,
            "move": line.move_id.id,
            "product": line.product_id.id,
            "uom": line.product_uom_id.id,
            "qty": line.quantity,
            "base": line.quantity_product_uom,
            "picked": line.picked,
            "lot": lot.id,
            "lot_name": lot.name or line.lot_name or "",
            "package": line.package_id.id,
            "result": line.result_package_id.id,
            "location": line.location_id.id,
            "dest": line.location_dest_id.id,
            "owner": line.owner_id.id,
            "outer": line.result_package_id.outermost_package_id.id,
            "placed": bool(line.pan_barcode_placed),
        }

    @api.model
    def _quant_values(self, quant):
        return {
            "id": quant.id,
            "product": quant.product_id.id,
            "uom": quant.product_id.uom_id.id,
            "expected": quant.quantity,
            "base": quant.inventory_quantity if quant.inventory_quantity_set else 0,
            "picked": quant.inventory_quantity_set,
            "lot": quant.lot_id.id,
            "lot_name": quant.lot_id.name or "",
            "package": quant.package_id.id,
            "location": quant.location_id.id,
            "owner": quant.owner_id.id,
            "user": quant.user_id.name
            if quant.inventory_quantity_set and quant.user_id != self.env.user
            else "",
        }

    @api.model
    def _stock_values(self, quant):
        return {
            "product": quant.product_id.id,
            "location": quant.location_id.id,
            "lot": quant.lot_id.id,
            "package": quant.package_id.id,
            "owner": quant.owner_id.id,
            "qty": quant.quantity,
        }

    @api.model
    def _records(
        self,
        document,
        products=None,
        lots=None,
        packages=None,
        locations=None,
        owners=None,
    ):
        products = products if products is not None else self.env["product.product"]
        packages = self._with_containers(packages)
        inside = self._products_in(packages)
        with_image = {
            product.id
            for product in products.with_context(bin_size=True)
            if product.image_128
        }
        return {
            "products": [
                {
                    "id": product.id,
                    "name": product.display_name,
                    "code": product.default_code or "",
                    "barcode": product.barcode or "",
                    "uom": product.uom_id.id,
                    "tracking": product.tracking,
                    "storable": product.is_storable,
                    "image": product.id in with_image,
                    "packagings": [
                        {"barcode": packaging.barcode, "uom": packaging.uom_id.id}
                        for packaging in product.product_uom_ids
                    ],
                }
                for product in products.with_context(display_default_code=False)
            ],
            "lots": [
                {"id": lot.id, "name": lot.name, "product": lot.product_id.id}
                for lot in lots or []
            ],
            "packages": [
                {
                    "id": package.id,
                    "name": package.name,
                    "location": package.location_id.id,
                    "path": package.parent_path,
                    "more": sorted(inside.get(package.id, set()) - set(products.ids)),
                }
                for package in packages or []
            ],
            "locations": [
                {
                    "id": location.id,
                    "name": self._location_name(location, document),
                    "barcode": location.barcode or "",
                    "path": location.parent_path,
                    "usage": location.usage,
                }
                for location in locations or []
            ],
            "owners": [
                {"id": owner.id, "name": owner.display_name} for owner in owners or []
            ],
        }

    @api.model
    def _with_containers(self, packages):
        """Also the packages these are in: any label on a pallet can be the one that is scanned."""
        packages = packages if packages is not None else self.env["stock.package"]
        paths = {
            int(package_id)
            for path in packages.mapped("parent_path")
            for package_id in (path or "").split("/")
            if package_id
        }
        return packages | self.env["stock.package"].browse(sorted(paths))

    @api.model
    def _location_name(self, location, document):
        """Short on a phone: the part under the warehouse."""
        name = location.complete_name or location.name
        view = location.warehouse_id.view_location_id
        if view and name.startswith(view.complete_name + "/"):
            return name[len(view.complete_name) + 1 :]
        return name

    # -- something the screen does not know ----------------------------------------------------

    @api.model
    def find(self, model, res_id, codes):
        """Records behind codes that are not on the document. Asked once per code."""
        try:
            document = self._document(model, res_id)
        except Refused as refused:
            return {"refused": refused.code, "message": refused.message}
        codes = [code for code in codes if isinstance(code, str) and code][:CODES]
        company = document.company_id or self.env.company
        products = self._find_products(codes, company)
        lots = self._find_lots(codes, company)
        packages = self.env["stock.package"].search(
            Domain("name", "in", codes)
            & Domain("company_id", "in", (False, company.id)),
            limit=CODES,
        )
        locations = self.env["stock.location"].search(
            Domain("barcode", "in", codes)
            & Domain("company_id", "in", (False, company.id)),
            limit=CODES,
        )
        products |= lots.product_id
        quants = self.env["stock.quant"]
        if packages:
            quants = quants.search(
                Domain("package_id", "child_of", packages.ids)
                & Domain("quantity", ">", 0),
                limit=STOCK,
            )
            products |= quants.product_id
        stock = quants
        if products and document._name != "stock.location":
            stock |= self._stock(document, products)
        known = products[:100]
        records = self._records(
            document,
            products=known,
            lots=lots | stock.lot_id,
            packages=packages | stock.package_id,
            locations=locations | stock.location_id | packages.location_id,
            owners=stock.owner_id,
        )
        for package in records["packages"]:
            package["more"] = []
        return {
            "records": records,
            "stock": [self._stock_values(quant) for quant in stock],
            "serials": self._serials(lots, document),
            "no_lots": self._no_lots(list(set(codes) - set(lots.mapped("name")))),
        }

    @api.model
    def _find_products(self, codes, company):
        """By barcode of the product or of a packaging. Numbers also with other leading zeros: a label
        with 14 digits is the product with 13."""
        wanted = set(codes)
        for code in codes:
            if code.isdigit() and 8 <= len(code) <= 14:
                bare = code.lstrip("0")
                wanted |= {
                    bare.zfill(size) for size in (8, 12, 13, 14) if size >= len(bare)
                }
        domain = Domain("barcode", "in", list(wanted)) & Domain(
            "company_id", "in", (False, company.id)
        )
        Product = self.env["product.product"].with_context(skip_preprocess_gs1=True)
        products = Product.search(domain & Domain("type", "=", "consu"), limit=CODES)
        packagings = self.env["product.uom"].search(domain, limit=CODES)
        return products.with_context(
            skip_preprocess_gs1=False
        ) | packagings.product_id.filtered(lambda product: product.type == "consu")

    @api.model
    def _find_lots(self, codes, company):
        domain = Domain("name", "in", codes) & Domain(
            "company_id", "in", (False, company.id)
        )
        return (
            self.env["stock.lot"]
            .with_context(skip_preprocess_gs1=True)
            .search(domain, limit=50 + len(codes))
        )

    @api.model
    def _serials(self, lots, document):
        """What is known against a serial number: when counting that Odoo has it somewhere else, on a
        transfer that it is in stock, so it cannot come in a second time."""
        if document._name == "stock.location":
            return {
                lot: _(
                    "%(serial)s is in %(location)s.",
                    serial=self.env["stock.lot"].browse(lot).name,
                    location=place,
                )
                for lot, place in self._elsewhere(lots, document).items()
            }
        return {
            lot: _("%s is already in stock.", self.env["stock.lot"].browse(lot).name)
            for lot in self._elsewhere(lots, self.env["stock.location"])
        }
