# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import _, api, models
from odoo.fields import Domain

from .pan_barcode import Refused

STOCK = ("internal", "transit")
PAGE = 40


class PanBarcode(models.AbstractModel):
    """What is chosen or typed instead of scanned. The device says so (`hand`), and it is refused
    where the operation type wants a scan. The lists give what a scan would be accepted for."""

    _inherit = "pan.barcode"

    # -- what has to be scanned ----------------------------------------------------------------

    @api.model
    def _check_hand(self, document, scan):
        """`hand`: what of this scan nobody scanned: product, lot, source, dest, quantity."""
        picking_type, hand = self._picking_type(document), scan.get("hand")
        if not picking_type or not isinstance(hand, list):
            return
        texts = {
            "product": (
                "pan_barcode_product",
                _("Products cannot be entered by hand on this operation type."),
            ),
            "lot": (
                "pan_barcode_tracking",
                _(
                    "Lots and serial numbers cannot be entered by hand on this operation type."
                ),
            ),
            "source": (
                "pan_barcode_source",
                _("Locations cannot be entered by hand on this operation type."),
            ),
            "dest": (
                "pan_barcode_destination",
                _("Locations cannot be entered by hand on this operation type."),
            ),
        }
        for name, (field, text) in texts.items():
            if name in hand and picking_type[field] == "required":
                raise Refused("hand", text)
        if "quantity" in hand and not picking_type.pan_barcode_typing:
            raise Refused(
                "typing", _("Quantities cannot be typed on this operation type.")
            )

    @api.model
    def _check_here(self, document, product, location, here):
        """The location that was scanned (`here`) before a product that comes from stock."""
        if (
            self._picking_type(document).pan_barcode_source == "required"
            and self._ends(document, product)[0].usage in (*STOCK, "view")
            and self.env.user.has_group("stock.group_stock_multi_locations")
            and not self._within(location, self._readable("stock.location", here))
        ):
            raise Refused("source", _("Scan the location first"))

    # -- lists to choose from ------------------------------------------------------------------

    @api.model
    def _words(self, text, *names):
        """Every word in one of these fields."""
        words = text.split()[:10] if isinstance(text, str) else []
        return Domain.AND(
            Domain.OR(Domain(name, "ilike", word) for name in names) for word in words
        )

    @api.model
    def _own_company(self, document):
        company = document.company_id or self.env.company
        return Domain("company_id", "in", (False, company.id))

    @api.model
    def _takes_extra(self, document):
        """Whether a product that nobody asked for can be on this document."""
        nothing = self.env["product.product"]
        return (
            not self._is_planned(document)
            or self._rule(document, "extra", nothing) != "refuse"
        )

    @api.model
    def search_products(self, model, res_id, text=""):
        """Products by name, reference or barcode; an exact reference or barcode first."""
        try:
            document = self._document(model, res_id)
        except Refused as refused:
            return {"refused": refused.code, "message": refused.message}
        domain = self._own_company(document) & Domain("type", "=", "consu")
        if document._name == "stock.location":
            domain &= Domain("is_storable", "=", True)
        if not self._takes_extra(document):
            domain &= Domain("id", "in", self._open_moves(document).product_id.ids)
        names = ("name", "default_code", "barcode", "product_uom_ids.barcode")
        Product = self.env["product.product"].with_context(
            skip_preprocess_gs1=True, display_default_code=False
        )
        exact = Product
        if isinstance(text, str) and text.strip():
            exact = Product.search(
                domain
                & Domain.OR(Domain(name, "=", text.strip()) for name in names[1:]),
                limit=PAGE,
            )
        products = exact | Product.search(
            domain & self._words(text, *names), limit=PAGE
        )
        return {
            "products": [
                {
                    "id": product.id,
                    "name": product.display_name,
                    "code": product.default_code or "",
                    "barcode": product.barcode or "",
                }
                for product in products[:PAGE]
            ]
        }

    @api.model
    def product_records(self, model, res_id, product_id):
        """What a scan of this product needs, for one that was chosen."""
        try:
            document = self._document(model, res_id)
            product = self._readable("product.product", product_id)
            company = document.company_id or self.env.company
            if product.type != "consu" or product.company_id - company:
                raise Refused("unknown", _("This product cannot be moved."))
        except Refused as refused:
            return {"refused": refused.code, "message": refused.message}
        return self._chosen_records(document, product)

    @api.model
    def _chosen_records(self, document, product):
        stock = self.env["stock.quant"]
        if document._name != "stock.location":
            stock = self._stock(document, product)
        return {
            "records": self._records(
                document,
                products=product,
                lots=stock.lot_id,
                packages=stock.package_id,
                locations=stock.location_id,
                owners=stock.owner_id,
            ),
            "stock": self._stock_values(stock),
        }

    @api.model
    def search_locations(self, model, res_id, side, text=""):
        """Locations to take from (`side` source) or to put in (dest)."""
        try:
            document = self._document(model, res_id)
        except Refused as refused:
            return {"refused": refused.code, "message": refused.message}
        ends = {"source": self._source, "dest": self._destination}
        parent = ends[side](document) if side in ends else None
        locations = self.env["stock.location"]
        if parent and parent.usage in (*STOCK, "view"):
            locations = locations.search(
                Domain("id", "child_of", parent.id)
                & Domain("usage", "in", STOCK)
                & self._own_company(document)
                & self._words(text, "complete_name", "barcode"),
                limit=PAGE,
            )
        return {
            "locations": locations.ids,
            "records": self._records(document, locations=locations),
        }

    @api.model
    def search_lots(self, model, res_id, product_id, location_id=False, text=""):
        """Lots of a product: those in stock at a location when it is taken there, with how many,
        else those that can come in. An amount that a count has to hide is hidden here too."""
        try:
            document = self._document(model, res_id)
            product = self._readable("product.product", product_id)
            location = self._readable("stock.location", location_id)
        except Refused as refused:
            return {"refused": refused.code, "message": refused.message}
        Lot = self.env["stock.lot"].with_context(skip_preprocess_gs1=True)
        domain = Domain("product_id", "=", product.id) & self._own_company(document)
        found, serials = {}, {}
        source = self._ends(document, product)[0]
        if source.usage in (*STOCK, "view"):
            place = location if self._within(location, source) else source
            groups = self.env["stock.quant"]._read_group(
                Domain("product_id", "=", product.id)
                & Domain("location_id", "child_of", place.id)
                & Domain("quantity", ">", 0)
                & Domain("lot_id", "any", domain & self._words(text, "name")),
                ["lot_id"],
                ["quantity:sum", "id:recordset"],
                limit=PAGE,
            )
            quants = self.env["stock.quant"].union(*(own for _l, _q, own in groups))
            hidden = self._count_hidden(quants)
            found = {
                lot: False if own & hidden else product.uom_id.round(qty)
                for lot, qty, own in groups
            }
        elif not (kind := self._picking_type(document)) or kind.use_existing_lots:
            lots = Lot.search(domain & self._words(text, "name"), limit=PAGE)
            serials = self._serials(lots, document)
            here = document._name == "stock.location"
            found = {lot: False for lot in lots if here or lot.id not in serials}
        lots = Lot.browse([lot.id for lot in found])
        return {
            "lots": [
                {"id": lot.id, "name": lot.name, "qty": qty}
                for lot, qty in found.items()
            ],
            "records": self._records(document, lots=lots),
            "serials": serials,
        }

    # -- a product that nobody knows -----------------------------------------------------------

    @api.model
    def _creates_products(self, document):
        """On a receipt or internal transfer, by who may create products in Odoo."""
        return (
            document._name == "stock.picking"
            and document.picking_type_id.code in ("incoming", "internal")
            and self._is_open(document)
            and self._takes_extra(document)
            and self.env["product.product"].has_access("create")
            and self.env["product.template"].has_access("create")
        )

    @api.model
    def create_product(self, model, res_id, values):
        """A product with the barcode that was scanned. Asked again, or by somebody else at the same
        moment, it is the one that is there already."""
        try:
            document = self._document(model, res_id)
            if not self._creates_products(document):
                raise Refused("rights", _("Products cannot be created here."))
            name, barcode = (
                " ".join(str(values.get(key) or "").split())
                for key in ("name", "barcode")
            )
            if not name or not barcode or len(name) > 200 or len(barcode) > 100:
                raise Refused("name", _("A product needs a name and a barcode."))
            company = document.company_id or self.env.company
            # One at a time in a company: who waited here starts again and finds the product.
            self._lock(company)
            product = self._find_products([barcode], company)[:1]
            if not product:
                if self._no_lots([barcode]):
                    raise Refused(
                        "barcode", _("%s is the barcode of something else.", barcode)
                    )
                everything = self.with_context(active_test=False)
                if archived := everything._find_products([barcode], company)[:1]:
                    raise Refused(
                        "barcode",
                        _(
                            "Already the barcode of %s, which is archived.",
                            archived.display_name,
                        ),
                    )
                uom = self._readable("uom.uom", values.get("uom"))
                product = self.env["product.product"].create(
                    {
                        "name": name,
                        "barcode": barcode,
                        "type": "consu",
                        "is_storable": bool(values.get("storable")),
                        **({"uom_id": uom.id} if uom else {}),
                    }
                )
        except Refused as refused:
            return {"refused": refused.code, "message": refused.message}
        return self._chosen_records(document, product)

    # -- what the screen has to know -----------------------------------------------------------

    @api.model
    def _settings(self, document):
        creates = False
        if self._creates_products(document):
            Template = self.env["product.template"]
            units = self.env["uom.uom"]
            if self.env.user.has_group("uom.group_uom"):
                units = units.search([])
            creates = {
                "uom": Template.default_get(["uom_id"]).get("uom_id"),
                "units": [{"id": unit.id, "name": unit.name} for unit in units],
            }
        return {**super()._settings(document), "creates": creates}

    @api.model
    def _records(self, document, products=None, **more):
        """With the packagings of a product (`packs`), also those without a barcode."""
        records = super()._records(document, products=products, **more)
        for product, values in zip(products or [], records["products"], strict=True):
            packs = product.uom_ids | product.product_uom_ids.uom_id
            values["packs"] = (packs - product.uom_id).ids
        return records
