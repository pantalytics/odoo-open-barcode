# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
import logging

from psycopg2 import OperationalError

from odoo import _, api, models
from odoo.exceptions import AccessError, UserError, ValidationError
from odoo.tools import float_compare

from .pan_barcode import Refused

_logger = logging.getLogger(__name__)


class PanBarcode(models.AbstractModel):
    """Taking scans in. What was scanned is a move line with `picked`, what still has to be is one
    without: Odoo's own way, so a transfer that is half done here can be finished in Inventory."""

    _inherit = "pan.barcode"

    @api.model
    def save(self, model, res_id, scans, sig=None, user_id=None):
        """Take scans in order. Each has a number (`uid`) and is taken once, also when it is sent
        again. One that is refused changes nothing and does not stop the next. `user_id` is who
        made them: they are not booked in the name of whoever logged in after."""
        self._check_user()
        if user_id and user_id != self.env.uid:
            raise AccessError(
                _("Somebody else is logged in now. Log in again to send these scans.")
            )
        try:
            document, gone = self._document(model, res_id, lock=True), None
        except Refused as refused:
            document, gone = None, refused
        same = document and self._signature(document) == sig
        results, products = [], self.env["product.product"]
        for scan in scans[:200]:
            result, touched = self._take(document, gone, model, res_id, scan)
            results.append(result)
            products |= touched
        if gone:
            return {"results": results, "refused": gone.code, "message": gone.message}
        return {
            "results": results,
            "part": self._payload(document, products if same else None),
        }

    @api.model
    def _take(self, document, gone, model, res_id, scan):
        """One scan: what is told about it, and the products it touched. The answer says what was
        booked (`booked`), and which earlier scans are somewhere else now (`moved`)."""
        nothing = self.env["product.product"]
        # Not `uid`: Odoo's `_` takes a variable of that name for the user.
        number = str(scan.get("uid") or "")[:64]
        if not number:
            raise UserError(_("A scan without a number."))
        taken = self.env["pan.barcode.scan"]._take(number, model, res_id, scan)
        if not taken:
            earlier = self.env["pan.barcode.scan"]._earlier(number)
            result = earlier.result or {"ok": True}
            # Nobody heard that it was refused: the screen still shows it.
            unheard = document and not result["ok"]
            products = self._named_products(document, scan) if unheard else nothing
            return {**result, "uid": number, "again": True}, products
        products = nothing
        try:
            with self.env.cr.savepoint():
                if gone:
                    raise gone
                self._check_hand(document, scan)
                products, booked, moved = self._apply(document, scan)
            taken.booked = booked
            result = {"ok": True, "booked": booked, "moved": moved}
        except Refused as refused:
            result = {"ok": False, "code": refused.code, "message": refused.message}
        except (UserError, ValidationError, AccessError) as error:
            result = {"ok": False, "code": "error", "message": str(error)}
        except OperationalError:
            # Somebody else was busy with the same lines: Odoo runs the whole call again.
            raise
        except Exception:
            _logger.exception("Barcode: scan %s on %s,%s failed", number, model, res_id)
            result = {
                "ok": False,
                "code": "error",
                "message": _("Something went wrong with this scan. It was not booked."),
            }
        taken.result = result
        if not result["ok"] and document:
            products = self._named_products(document, scan)
        return {**result, "uid": number}, products

    @api.model
    def _named_products(self, document, scan):
        """What the screen showed as scanned and has to show as before: the scan was refused."""
        ids = [scan.get("product"), *(scan.get("products") or [])]
        ids += [part.get("product") for part in self._many(scan)]
        for earlier in self._scans(document, scan):
            ids += [piece["product"] for piece in earlier.booked or []]
        products = (
            self.env["product.product"]
            .browse({product for product in ids if type(product) is int})
            .exists()
        )
        return products._filtered_access("read")

    @api.model
    def _scans(self, document, scan):
        """The earlier scans this one is about: `of`, their numbers."""
        uids = scan.get("of") or []
        return self.env["pan.barcode.scan"]._own(document, uids[:5000])

    @api.model
    def _apply(self, document, scan):
        """One scan. Returns the products it touched, the pieces it booked, and by number the pieces
        of earlier scans that it moved."""
        if not self._is_open(document):
            raise Refused(
                "closed",
                _(
                    "%s is already done or cancelled. This was not booked.",
                    document.display_name,
                ),
            )
        kind = scan.get("kind")
        if kind == "many":
            return self._take_many(document, scan)
        if document._name == "stock.location":
            return self._apply_count(document, kind, scan)
        if kind == "add":
            # Only the box that was planned: another one is scanned (`pack`).
            scan = {**scan, "result": scan.get("box")}
            piece, booked = self._add(document, scan)
            return piece["product_id"], booked, {}
        if kind == "set":
            return self._set(document, scan)
        if kind == "take":
            return self._take_package(document, scan)
        if kind == "place":
            return self._place(document, scan)
        if kind == "pack":
            return self._pack(document, scan)
        if kind == "undo":
            return self._undo(document, scan)
        raise UserError(_("Unknown scan."))

    # -- what was scanned ----------------------------------------------------------------------

    @api.model
    def _piece(self, document, scan):
        """The records behind a scan, checked: they come from a device."""
        product = self._readable("product.product", scan.get("product"))
        if not product or product.type != "consu":
            raise Refused("unknown", _("This product cannot be moved."))
        picking_type = self._picking_type(document)
        source, destination = self._ends(document, product)
        location = self._readable("stock.location", scan.get("location")) or source
        picking = self._readable("stock.picking", scan.get("picking"))
        starts = self._starts(document, product, picking)
        if not self._within(location, source) and location not in starts:
            raise Refused(
                "location",
                _(
                    "%(location)s is not in %(parent)s.",
                    location=location.display_name,
                    parent=source.display_name,
                ),
            )
        dest = self._readable("stock.location", scan.get("dest")) or destination
        self._check_destination(dest, destination)
        lot, lot_name = self._lot(document, product, scan, picking_type)
        if picking and picking not in self._pickings(document):
            raise Refused("gone", _("This transfer is not on the document."))
        if document._name == "stock.picking":
            picking = document
        return {
            "product_id": product,
            "lot_id": lot,
            "lot_name": lot_name,
            "package_id": self._readable("stock.package", scan.get("package")),
            "owner_id": self._readable("res.partner", scan.get("owner")),
            "location_id": starts[:1]
            if location not in starts and starts
            else location,
            "product_uom_id": self._uom(product, scan.get("uom")),
            "result_package_id": self._readable("stock.package", scan.get("result")),
            "location_dest_id": dest,
            "picking": picking,
            "expiry": scan.get("expiry"),
            "placed": bool(scan.get("placed")),
            "box": self._readable("stock.package", scan.get("box")),
        }

    @api.model
    def _starts(self, document, product, picking):
        """Goods that do not come from stock start where Odoo says on the move, not where the
        transfer does: a subcontractor's come from the subcontracting location."""
        source = self._source(document)
        in_stock = source.usage in ("internal", "transit", "view")
        if in_stock or not self._pickings(document):
            return self.env["stock.location"]
        return self._moves(
            document, {"product_id": product, "picking": picking}
        ).location_id

    @api.model
    def _check_destination(self, dest, parent):
        if not self._within(dest, parent) or (dest.usage == "view" and dest != parent):
            raise Refused(
                "location",
                _(
                    "%(location)s is not in %(parent)s.",
                    location=dest.display_name,
                    parent=parent.display_name,
                ),
            )

    @api.model
    def _lot(self, document, product, scan, picking_type):
        """The lot, or the name of one that Odoo makes at validation."""
        none = self.env["stock.lot"]
        lot, name = (
            self._readable("stock.lot", scan.get("lot")),
            (scan.get("lot_name") or "").strip(),
        )
        if not self._tracked(product, picking_type):
            return none, False
        if lot and lot.product_id != product:
            raise Refused(
                "lot",
                _(
                    "%(lot)s is not a lot of %(product)s.",
                    lot=lot.name,
                    product=product.display_name,
                ),
            )
        if lot or not name:
            return lot, False
        company = document.company_id or self.env.company
        lot = self._find_lots([name], company).filtered(
            lambda found: found.product_id == product
        )[:1]
        if lot:
            return lot, False
        if not self._creates_lots(document, product):
            raise Refused(
                "lot",
                _(
                    "%(lot)s is not a lot of %(product)s.",
                    lot=name,
                    product=product.display_name,
                ),
            )
        if known := self._no_lots([name]):
            raise Refused("lot", known[name])
        return none, name

    @api.model
    def _creates_lots(self, document, product):
        picking_type = self._picking_type(document)
        return not picking_type or picking_type.use_create_lots

    @api.model
    def _other_codes(self):
        """{(model, field): what is told when its code is scanned for a new lot}"""
        return {
            ("product.product", "barcode"): _(
                "%s is the barcode of a product, not a lot number."
            ),
            ("product.uom", "barcode"): _(
                "%s is the barcode of a product, not a lot number."
            ),
            ("stock.location", "barcode"): _(
                "%s is the barcode of a location, not a lot number."
            ),
            ("stock.picking.type", "barcode"): _(
                "%s is the barcode of an operation type, not a lot number."
            ),
            ("stock.package", "name"): _("%s is a package, not a lot number."),
            ("stock.picking", "name"): _("%s is a transfer, not a lot number."),
        }

    @api.model
    def _no_lots(self, names):
        """Codes of something else, also of another company: not the number of a new lot. Somebody
        scanned a shelf or a transfer while the screen waited for a lot. {code: what is told}"""
        known = {}
        for (model, field), message in self._other_codes().items():
            found = self.env[model].sudo().search_fetch([(field, "in", names)], [field])
            for name in found.mapped(field):
                known.setdefault(name, message % name)
        return known

    # -- adding --------------------------------------------------------------------------------

    @api.model
    def _add(self, document, scan):
        piece, qty = self._piece(document, scan), self._quantity(scan.get("qty"))
        product = piece["product_id"]
        base = self._to_base(piece["product_uom_id"], qty, product)
        if product.uom_id.compare(base, 0) <= 0:
            raise Refused("zero", _("A quantity of 0 was not booked."))
        self._check_box(document, piece)
        self._check_here(document, product, piece["location_id"], scan.get("here"))
        self._check_serial(document, piece, base)
        self._check_asked(document, piece, base, scan.get("yes") or [])
        return piece, self._divide(document, piece, qty, base)

    @api.model
    def _to_base(self, uom, qty, product):
        return uom._compute_quantity(qty, product.uom_id, rounding_method="HALF-UP")

    @api.model
    def _set(self, document, scan):
        """A typed quantity, in the unit of the product, for the pieces of one place, lot, package
        and transfer. `base` is what the screen showed: when somebody else changed it meanwhile,
        that is told and not overwritten. From now on they are all of this scan."""
        if not self._picking_type(document).pan_barcode_typing:
            raise Refused(
                "typing", _("Quantities cannot be typed on this operation type.")
            )
        scan = {**scan, "uom": False, **self._package_of(document, scan)}
        piece, qty = self._piece(document, scan), self._quantity(scan.get("qty"))
        product = piece["product_id"]
        if qty < 0:
            raise Refused("zero", _("A quantity cannot be negative."))
        now = sum(self._matching(document, piece).mapped("quantity_product_uom"))
        digits = self.env["decimal.precision"].precision_get("Product Unit")
        if float_compare(
            now, self._quantity(scan.get("base")), precision_digits=digits
        ):
            raise Refused(
                "changed",
                _(
                    "Somebody else changed %(product)s: it is %(now)s now. Your quantity was not booked.",
                    product=product.display_name,
                    now=f"{now:g}",
                ),
            )
        more = product.uom_id.round(qty - now)
        package = piece["package_id"]
        if more and now and package and package == piece["result_package_id"]:
            raise Refused("package", _("%s goes as a whole.", package.name))
        if more > 0:
            # What was counted already had its location.
            here = piece["location_id"].id if now else scan.get("here")
            self._add(document, {**scan, "qty": more, "here": here})
        elif more < 0:
            self._remove(document, piece, product.uom_id, -more)
        booked = [self._values_of(piece, product.uom_id, qty)] if qty else []
        moved = self._follow(document, self._all_but(piece))
        moved.pop(scan.get("uid"), None)
        return product, booked, moved

    @api.model
    def _package_of(self, document, scan):
        """The screen does not know yet which package the server made: it names a scan that is in it
        (`like`)."""
        like = scan.get("like") and self.env["pan.barcode.scan"]._own(
            document, [scan["like"]]
        )
        if not like:
            return {}
        self._check_there(like)
        for values in like.booked or []:
            if values["product"] == scan.get("product") and values["lot_name"] == (
                scan.get("lot_name") or ""
            ):
                return {"result": values["result"], "dest": values["dest"]}
        raise Refused("empty", _("Nothing was scanned to put there."))

    @api.model
    def _all_but(self, piece):
        """What was scanned of a piece before it was typed is of nobody any more."""
        key = self._key(piece)
        return lambda scan, at, values: (
            {"qty": 0} if self._key(self._from_values(values)) == key else None
        )
