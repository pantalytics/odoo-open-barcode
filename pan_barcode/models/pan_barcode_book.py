# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import api, models
from odoo.tools import float_round

# What makes two scanned pieces the same, besides the product, the lot and the unit.
SAME = (
    "package_id",
    "owner_id",
    "location_id",
    "result_package_id",
    "location_dest_id",
)
# The names the screen has for them.
NAMES = {
    "product_id": "product",
    "package_id": "package",
    "owner_id": "owner",
    "location_id": "location",
    "product_uom_id": "uom",
    "result_package_id": "result",
    "location_dest_id": "dest",
}


class PanBarcode(models.AbstractModel):
    """Scanned pieces and the move lines they are on."""

    _inherit = "pan.barcode"

    # -- pieces --------------------------------------------------------------------------------

    @api.model
    def _lot_name(self, piece):
        """A new lot has only a name until Odoo makes it: by its name it is the same one."""
        return piece["lot_id"].name or piece["lot_name"] or ""

    @api.model
    def _key(self, piece):
        """The same for pieces that are the same but for their unit."""
        return (
            piece["product_id"].id,
            self._lot_name(piece),
            piece["picking"].id,
            *(piece[name].id for name in SAME),
        )

    @api.model
    def _same(self, line, piece):
        return (
            line.product_id == piece["product_id"]
            and self._lot_name(line) == self._lot_name(piece)
            and all(line[name] == piece[name] for name in SAME)
        )

    @api.model
    def _values_of(self, piece, uom, qty):
        """A piece as it is kept with its scan and sent to the screen."""
        return {
            **{short: piece[name].id for name, short in NAMES.items()},
            "uom": uom.id,
            "lot_name": self._lot_name(piece),
            "picking": piece["picking"].id,
            "qty": qty,
            "placed": piece["placed"],
            **({"box": piece["box"].id} if piece.get("box") else {}),
        }

    @api.model
    def _from_values(self, values):
        """Back to records. A lot is looked up by its name: Odoo can have made it meanwhile."""
        lines = self.env["stock.move.line"]
        piece = {
            name: self.env[lines._fields[name].comodel_name].browse(values[short] or [])
            for name, short in NAMES.items()
        }
        return {
            **piece,
            "lot_id": self.env["stock.lot"],
            "lot_name": values["lot_name"],
            "placed": values["placed"],
            "picking": self.env["stock.picking"].browse(values["picking"] or []),
            "box": self.env["stock.package"].browse(values.get("box") or []),
        }

    @api.model
    def _matching(self, document, piece):
        """The scanned lines of a piece, those in its own unit first."""
        lines = self._moves(document, piece).move_line_ids.filtered(
            lambda line: line.picked and self._same(line, piece)
        )
        return lines.sorted(lambda line: line.product_uom_id != piece["product_uom_id"])

    @api.model
    def _portions(self, document, piece, uom, qty, without=None):
        """Which part of which lines are `qty` of these pieces: [(line, qty in its unit)], and what
        is not there any more, in the unit of the product. A line in another unit that has more is
        counted in the unit of the product from now on."""
        product, portions = piece["product_id"], []
        base = self._to_base(uom, qty, product)
        lines = self._matching(document, piece)
        for line in lines - without if without else lines:
            if product.uom_id.compare(base, 0) <= 0:
                break
            if product.uom_id.compare(line.quantity_product_uom, base) <= 0:
                portions.append((line, line.quantity))
                base -= line.quantity_product_uom
                continue
            if line.product_uom_id != uom:
                self._count_in(line, product.uom_id, line.quantity_product_uom)
                portions.append((line, base))
            else:
                part = qty if base == self._to_base(uom, qty, product) else None
                if part is None:
                    part = product.uom_id._compute_quantity(
                        base, uom, rounding_method="HALF-UP"
                    )
                portions.append((line, min(part, line.quantity)))
            base = 0
        return portions, max(product.uom_id.round(base), 0)

    @api.model
    def _count_in(self, line, uom, qty):
        """Odoo keeps two decimals: 5 of a dozen are not 5 any more in dozens."""
        line.write({"product_uom_id": uom.id, "quantity": qty})

    # -- moves ---------------------------------------------------------------------------------

    @api.model
    def _moves(self, document, piece):
        """The moves of a product, for one transfer when the scan names it."""
        moves = self._open_moves(document).filtered(
            lambda move: move.product_id == piece["product_id"]
        )
        return (
            moves.filtered(lambda move: move.picking_id == piece["picking"])
            if piece["picking"]
            else moves
        )

    @api.model
    def _picked(self, moves):
        """What was scanned of these moves, in the unit of the product."""
        return sum(
            moves.move_line_ids.filtered("picked").mapped("quantity_product_uom")
        )

    @api.model
    def _divide(self, document, piece, qty, base):
        """Over the moves of the product, each up to what it needs; the rest goes to the last.
        Returns what was booked."""
        product, moves = piece["product_id"], self._moves(document, piece)
        uom, left, booked = piece["product_uom_id"], base, []
        outside = self._starts(document, product, piece["picking"])
        for move in moves:
            room = move.product_qty - self._picked(move)
            part = left if move == moves[-1:] else min(left, max(room, 0))
            if product.uom_id.compare(part, 0) <= 0:
                continue
            whole = not product.uom_id.compare(part, base)
            # A box of 6 over two moves of 3 is counted in pieces.
            own = {
                **piece,
                "product_uom_id": uom if whole else product.uom_id,
                "picking": move.picking_id,
            }
            if outside:
                own["location_id"] = move.location_id
            self._book(move.picking_id, move, own, qty if whole else part, part)
            booked.append(
                self._values_of(own, own["product_uom_id"], qty if whole else part)
            )
            left -= part
            if product.uom_id.compare(left, 0) <= 0:
                break
        if not moves:
            picking = piece["picking"] or self._pickings(document)[:1]
            own = {**piece, "picking": picking}
            self._book(picking, self._new_move(document, own), own, qty, base)
            booked.append(self._values_of(own, uom, qty))
        return booked

    @api.model
    def _new_move(self, document, piece):
        """For a product that is not on the document yet. On a transfer Odoo makes it with the line."""
        return self.env["stock.move"]

    @api.model
    def _book(self, picking, move, piece, qty, base):
        free = self._free(move, piece, base) if move else self.env["stock.move.line"]
        line = (move or picking).move_line_ids.filtered(
            lambda line: (
                line.picked
                and line.product_uom_id == piece["product_uom_id"]
                and self._same(line, piece)
            )
        )[:1]
        if line:
            free.unlink()
            line.quantity = float_round(
                line.quantity + qty,
                precision_digits=self.env["decimal.precision"].precision_get(
                    "Product Unit"
                ),
            )
            self._set_expiry(line, piece)
            return
        vals = {name: piece[name].id for name in (*SAME, "lot_id", "product_uom_id")}
        vals |= {
            "lot_name": piece["lot_name"],
            "quantity": qty,
            "picked": True,
            "pan_barcode_placed": piece["placed"],
        }
        if len(free) == 1:
            free.write(vals)
            self._set_expiry(free, piece)
            return
        free.unlink()
        vals |= {
            "product_id": piece["product_id"].id,
            "picking_id": picking.id,
            "move_id": move.id,
        }
        self._set_expiry(self.env["stock.move.line"].create(vals), piece)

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
        if box := piece.get("box"):
            waiting = waiting.sorted(lambda line: line.result_package_id != box)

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
                elif line.product_uom_id == product.uom_id:
                    line.quantity = rest
                else:
                    self._count_in(line, product.uom_id, rest)
        return used
