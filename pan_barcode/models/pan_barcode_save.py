# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
import logging

from psycopg2 import OperationalError

from odoo import _, api, models
from odoo.exceptions import AccessError, UserError, ValidationError
from odoo.tools import float_compare, float_is_zero, float_round

from .pan_barcode import Refused

_logger = logging.getLogger(__name__)

# What makes two picked pieces the same line.
SAME = (
    "product_id",
    "lot_id",
    "lot_name",
    "package_id",
    "owner_id",
    "location_id",
    "product_uom_id",
    "result_package_id",
    "location_dest_id",
)


class PanBarcode(models.AbstractModel):
    """Taking scans in. What was scanned is a move line with `picked`, what still has to be is one
    without: Odoo's own way, so a transfer that is half done here can be finished in Inventory."""

    _inherit = "pan.barcode"

    @api.model
    def save(self, model, res_id, scans, sig=None):
        """Take scans in order. Each has a number (`uid`) and is taken once, also when it is sent
        again. One that is refused changes nothing and does not stop the next."""
        self._check_user()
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
        nothing = self.env["product.product"]
        uid = str(scan.get("uid") or "")[:64]
        if not uid:
            raise UserError(_("A scan without a number."))
        taken = self.env["pan.barcode.scan"]._take(uid, model, res_id, scan)
        if not taken:
            earlier = self.env["pan.barcode.scan"]._earlier(uid)
            return {
                **(earlier.result or {"ok": True}),
                "uid": uid,
                "again": True,
            }, nothing
        products = nothing
        try:
            with self.env.cr.savepoint():
                if gone:
                    raise gone
                products = self._apply(document, scan) or nothing
            result = {"ok": True}
        except Refused as refused:
            result = {"ok": False, "code": refused.code, "message": refused.message}
        except (UserError, ValidationError, AccessError) as error:
            result = {"ok": False, "code": "error", "message": str(error)}
        except OperationalError:
            # Somebody else was busy with the same lines: Odoo runs the whole call again.
            raise
        except Exception:
            _logger.exception("Barcode: scan %s on %s,%s failed", uid, model, res_id)
            result = {
                "ok": False,
                "code": "error",
                "message": _("Something went wrong with this scan. It was not booked."),
            }
        taken.result = result
        if not result["ok"] and document:
            products = self._named_products(scan)
        return {**result, "uid": uid}, products

    @api.model
    def _named_products(self, scan):
        """What the screen showed as scanned and has to show as before: the scan was refused."""
        ids = [
            scan.get("product"),
            *(scan.get("products") or []),
            *(item.get("product") for item in scan.get("items") or []),
        ]
        products = (
            self.env["product.product"]
            .browse([int(product) for product in ids if product])
            .exists()
        )
        return products._filtered_access("read")

    @api.model
    def _apply(self, document, scan):
        """One scan. Returns the products it touched."""
        if not self._is_open(document):
            raise Refused(
                "closed",
                _(
                    "%s is already done or cancelled. This was not booked.",
                    document.display_name,
                ),
            )
        kind = scan.get("kind")
        if document._name == "stock.location":
            return self._apply_count(document, kind, scan)
        if kind == "add":
            return self._add(document, scan)
        if kind == "set":
            return self._set(document, scan)
        if kind == "take":
            return self._take_package(document, scan)
        if kind == "place":
            return self._place(document, scan)
        if kind == "pack":
            return self._pack(document, scan)
        raise UserError(_("Unknown scan."))

    # -- what was scanned ----------------------------------------------------------------------

    @api.model
    def _piece(self, document, scan):
        """The records behind a scan, checked: they come from a device."""
        product = self._readable("product.product", scan.get("product"))
        if not product or product.type != "consu":
            raise Refused("unknown", _("This product cannot be moved."))
        picking_type = self._picking_type(document)
        location = self._readable(
            "stock.location", scan.get("location")
        ) or self._source(document)
        if not self._within(location, self._source(document)):
            raise Refused(
                "location",
                _(
                    "%(location)s is not in %(parent)s.",
                    location=location.display_name,
                    parent=self._source(document).display_name,
                ),
            )
        dest = self._readable("stock.location", scan.get("dest")) or self._destination(
            document
        )
        self._check_destination(document, dest)
        lot, lot_name = self._lot(document, product, scan, picking_type)
        picking = self._readable("stock.picking", scan.get("picking"))
        if picking and picking not in self._pickings(document):
            raise Refused("gone", _("This transfer is not on the document."))
        return {
            "product_id": product,
            "lot_id": lot,
            "lot_name": lot_name,
            "package_id": self._readable("stock.package", scan.get("package")),
            "owner_id": self._readable("res.partner", scan.get("owner")),
            "location_id": location,
            "product_uom_id": self._uom(product, scan.get("uom")),
            "result_package_id": self._readable("stock.package", scan.get("result")),
            "location_dest_id": dest,
            "picking": picking,
            "expiry": scan.get("expiry"),
            "placed": bool(scan.get("placed")),
        }

    @api.model
    def _check_destination(self, document, dest):
        if not self._within(dest, self._destination(document)) or (
            dest.usage == "view" and dest != self._destination(document)
        ):
            raise Refused(
                "location",
                _(
                    "%(location)s is not in %(parent)s.",
                    location=dest.display_name,
                    parent=self._destination(document).display_name,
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
        if picking_type and not picking_type.use_create_lots:
            raise Refused(
                "lot",
                _(
                    "%(lot)s is not a lot of %(product)s.",
                    lot=name,
                    product=product.display_name,
                ),
            )
        if self._find_products([name], company):
            raise Refused(
                "lot", _("%s is the barcode of a product, not a lot number.", name)
            )
        return none, name

    @api.model
    def _same(self, line, piece):
        return all((line[name] or False) == (piece[name] or False) for name in SAME)

    @api.model
    def _picked(self, moves):
        """What was scanned of these moves, in the unit of the product."""
        return sum(
            moves.move_line_ids.filtered("picked").mapped("quantity_product_uom")
        )

    # -- adding --------------------------------------------------------------------------------

    @api.model
    def _add(self, document, scan):
        piece, qty = self._piece(document, scan), float(scan.get("qty") or 0)
        product, uom = piece["product_id"], piece["product_uom_id"]
        base = self._to_base(uom, qty, product)
        if product.uom_id.is_zero(base):
            raise Refused("zero", _("A quantity of 0 was not booked."))
        if base < 0:
            self._remove(document, piece, qty)
            return product
        self._check_serial(document, piece, base)
        self._check_asked(document, piece, base, scan)
        self._divide(document, piece, qty, base)
        return product

    @api.model
    def _to_base(self, uom, qty, product):
        return uom._compute_quantity(qty, product.uom_id, rounding_method="HALF-UP")

    @api.model
    def _set(self, document, scan):
        """A typed quantity. `base` is what the screen showed: when somebody else changed the line
        meanwhile, that is told and not overwritten."""
        piece, qty = self._piece(document, scan), float(scan.get("qty") or 0)
        if not self._picking_type(document).pan_barcode_typing:
            raise Refused(
                "typing", _("Quantities cannot be typed on this operation type.")
            )
        if qty < 0:
            raise Refused("zero", _("A quantity cannot be negative."))
        product = piece["product_id"]
        lines = self._matching(document, piece)
        now, digits = (
            sum(lines.mapped("quantity")),
            self.env["decimal.precision"].precision_get("Product Unit"),
        )
        if float_compare(now, float(scan.get("base") or 0), precision_digits=digits):
            raise Refused(
                "changed",
                _(
                    "Somebody else changed %(product)s: it is %(now)s now. Your quantity was not booked.",
                    product=product.display_name,
                    now=f"{now:g}",
                ),
            )
        if not float_is_zero(qty - now, precision_digits=digits):
            return self._add(
                document,
                {**scan, "qty": float_round(qty - now, precision_digits=digits)},
            )
        return product

    @api.model
    def _matching(self, document, piece):
        moves = self._moves(document, piece)
        return moves.move_line_ids.filtered(
            lambda line: line.picked and self._same(line, piece)
        )

    @api.model
    def _moves(self, document, piece):
        """The moves of a product, first the one that still needs most of what was reserved."""
        moves = self._open_moves(document).filtered(
            lambda move: move.product_id == piece["product_id"]
        )
        return (
            moves.filtered(lambda move: move.picking_id == piece["picking"])
            if piece["picking"]
            else moves
        )

    @api.model
    def _check_serial(self, document, piece, base):
        product = piece["product_id"]
        if product.tracking != "serial" or not (piece["lot_id"] or piece["lot_name"]):
            return
        name = piece["lot_id"].name or piece["lot_name"]
        if product.uom_id.compare(base, 1):
            raise Refused("serial", _("%s is a serial number: it is one piece.", name))
        lines = self._open_moves(document).move_line_ids.filtered(
            lambda line: line.picked and line.product_id == product
        )
        if any((line.lot_id.name or line.lot_name) == name for line in lines):
            raise Refused("serial", _("%s was already scanned.", name))
        if (
            piece["location_id"].usage not in ("internal", "transit")
            and piece["lot_id"]
        ):
            if message := self._serials(piece["lot_id"], document).get(
                piece["lot_id"].id
            ):
                raise Refused("serial", message)

    @api.model
    def _check_asked(self, document, piece, base, scan):
        """The screen asks before it takes more than asked or something else. This is for when it
        could not know: somebody else took the last one, or the setting is to refuse."""
        if not self._is_planned(document):
            return
        product, picking_type = piece["product_id"], self._picking_type(document)
        moves = self._moves(document, piece)
        demand = sum(moves.mapped("product_qty"))
        if product.uom_id.is_zero(demand):
            if not scan.get("extra") or picking_type.pan_barcode_extra == "refuse":
                raise Refused(
                    "extra", _("%s is not on this transfer.", product.display_name)
                )
        elif product.uom_id.compare(self._picked(moves) + base, demand) > 0:
            if not scan.get("over") or picking_type.pan_barcode_over == "refuse":
                raise Refused(
                    "over",
                    _(
                        "Not more than %(demand)s %(unit)s of %(product)s were asked.",
                        demand=f"{demand:g}",
                        unit=product.uom_id.name,
                        product=product.display_name,
                    ),
                )
        lot = piece["lot_id"]
        if (
            lot
            and picking_type.pan_barcode_lot == "refuse"
            and self._source(document).usage in ("internal", "transit")
        ):
            reserved = moves.move_line_ids.lot_id
            if reserved and lot not in reserved:
                raise Refused(
                    "lot", _("%s is not the lot that was reserved.", lot.name)
                )

    @api.model
    def _divide(self, document, piece, qty, base):
        """Over the moves of the product, each up to what it needs; the rest goes to the last."""
        product, moves = piece["product_id"], self._moves(document, piece)
        uom, left = piece["product_uom_id"], base
        for move in moves:
            room = move.product_qty - self._picked(move)
            part = left if move == moves[-1:] else min(left, max(room, 0))
            if product.uom_id.compare(part, 0) <= 0:
                continue
            whole = not product.uom_id.compare(part, base)
            # A box of 6 over two moves of 3 is counted in pieces.
            self._book(
                move.picking_id,
                move,
                {**piece, "product_uom_id": uom if whole else product.uom_id},
                qty if whole else part,
                part,
            )
            left -= part
            if product.uom_id.compare(left, 0) <= 0:
                break
        if not moves:
            picking = piece["picking"] or self._pickings(document)[:1]
            self._book(picking, moves, piece, qty, base)

    @api.model
    def _book(self, picking, move, piece, qty, base):
        free = self._free(move, piece, base) if move else self.env["stock.move.line"]
        line = (move or picking).move_line_ids.filtered(
            lambda line: line.picked and self._same(line, piece)
        )[:1]
        if line:
            free.unlink()
            line.quantity += qty
            self._set_expiry(line, piece)
            return
        vals = {
            name: value.id if isinstance(value, models.BaseModel) else value
            for name, value in piece.items()
            if name in SAME
        }
        vals |= {"quantity": qty, "picked": True, "pan_barcode_placed": piece["placed"]}
        if len(free) == 1:
            free.write(
                {name: value for name, value in vals.items() if name != "product_id"}
            )
            self._set_expiry(free, piece)
            return
        free.unlink()
        self._set_expiry(
            self.env["stock.move.line"].create(
                {**vals, "picking_id": picking.id, "move_id": move.id}
            ),
            piece,
        )

    @api.model
    def _set_expiry(self, line, piece):
        """The date of a new lot, when `product_expiry` is installed: Odoo puts it on the lot."""
        if (
            piece.get("expiry")
            and not line.lot_id
            and "expiration_date" in line._fields
            and line.product_id.use_expiration_date
        ):
            line.expiration_date = piece["expiry"]

    @api.model
    def _free(self, move, piece, base):
        """Take what is scanned off the lines that wait: first the ones of the same location, lot
        and package, then what was never reserved, then the others. Returns the lines that are used up."""
        product = move.product_id
        waiting = move.move_line_ids.filtered(lambda line: not line.picked)

        def fits(line):
            return (
                line.location_id == piece["location_id"]
                and (not line.lot_id or line.lot_id == piece["lot_id"])
                and line.package_id == piece["package_id"]
                and line.owner_id == piece["owner_id"]
            )

        first = waiting.filtered(fits)
        here = (waiting - first).filtered(
            lambda line: line.location_id == piece["location_id"]
        )
        missing = max(
            move.product_qty
            - self._picked(move)
            - sum(waiting.mapped("quantity_product_uom")),
            0,
        )
        used = self.env["stock.move.line"]
        for lines, skip in (
            (first, 0),
            (self.env["stock.move.line"], missing),
            (here, 0),
            (waiting - first - here, 0),
        ):
            base -= skip
            for line in lines:
                if product.uom_id.compare(base, 0) <= 0:
                    return used
                part = min(base, line.quantity_product_uom)
                base -= part
                rest = line.quantity_product_uom - part
                if product.uom_id.compare(rest, 0) <= 0:
                    used |= line
                else:
                    line.quantity = product.uom_id._compute_quantity(
                        rest, line.product_uom_id, rounding_method="HALF-UP"
                    )
        return used
