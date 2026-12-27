# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import _, api, models

from .pan_barcode import Refused

STOCK = ("internal", "transit")


class PanBarcode(models.AbstractModel):
    """What the screen asks about before it books. Here for what it could not know: somebody else
    took the last one, or moved the goods. Only a yes that was really given counts (`yes`)."""

    _inherit = "pan.barcode"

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
    def _check_asked(self, document, piece, base, yes):
        if self._is_planned(document):
            self._check_demand(document, piece, base, yes)
            self._check_lot(document, piece, yes)
        self._check_stock(document, piece, base, yes)

    @api.model
    def _check_demand(self, document, piece, base, yes):
        product = piece["product_id"]
        moves = self._moves(document, piece)
        demand = sum(moves.mapped("product_qty"))
        if product.uom_id.is_zero(demand):
            if "extra" not in yes or self._rule(document, "extra", product) == "refuse":
                raise Refused("extra", self._extra_text(document, product))
        elif product.uom_id.compare(self._picked(moves) + base, demand) > 0:
            if "over" not in yes or self._rule(document, "over", product) == "refuse":
                raise Refused(
                    "over",
                    _(
                        "Not more than %(demand)s %(unit)s of %(product)s were asked.",
                        demand=f"{demand:g}",
                        unit=product.uom_id.name,
                        product=product.display_name,
                    ),
                )

    @api.model
    def _extra_text(self, document, product):
        return _("%s is not on this transfer.", product.display_name)

    @api.model
    def _check_lot(self, document, piece, yes):
        """Another lot than the one Odoo reserved."""
        name = self._lot_name(piece)
        if not name or piece["location_id"].usage not in STOCK:
            return
        lines = self._moves(document, piece).move_line_ids
        reserved = {self._lot_name(line) for line in lines} - {""}
        waiting = {self._lot_name(line) for line in lines if not line.picked} - {""}
        refuse = self._rule(document, "lot", piece["product_id"]) == "refuse"
        if refuse and reserved and name not in reserved:
            raise Refused("lot", _("%s is not the lot that was reserved.", name))
        if self._hides_lots(document):
            # Nobody was shown which one, so there is nothing to say yes to.
            return
        if waiting and name not in reserved and "lot" not in yes:
            raise Refused("lot", _("%s is not the lot that was reserved.", name))

    @api.model
    def _check_stock(self, document, piece, base, yes):
        """More than Odoo has of exactly this: the place, the lot, the package, the owner."""
        product = piece["product_id"]
        if not product.is_storable or piece["location_id"].usage not in STOCK:
            return
        by_lot = self._tracked(product, self._picking_type(document))

        def is_it(record, lot_name):
            return (
                all(
                    record[name] == piece[name]
                    for name in ("location_id", "package_id", "owner_id")
                )
                and record.product_id == product
                and (not by_lot or (lot_name or "") == self._lot_name(piece))
            )

        quants = self.env["stock.quant"].search(
            [("product_id", "=", product.id)]
            + [(name, "=", piece[name].id) for name in ("location_id", "package_id")]
        )
        own = quants.filtered(lambda quant: is_it(quant, quant.lot_id.name))
        there = sum(own.mapped("quantity"))
        lines = self._open_moves(document).move_line_ids
        taken = sum(
            line.quantity_product_uom
            for line in lines
            if line.picked and is_it(line, self._lot_name(line))
        )
        if product.uom_id.compare(taken + base, there) <= 0:
            return
        # One piece cannot be here and there: no yes helps.
        if by_lot and product.tracking == "serial" and piece["lot_id"]:
            elsewhere = quants.search(
                [
                    ("lot_id", "=", piece["lot_id"].id),
                    ("quantity", ">", 0),
                    ("location_id.usage", "in", STOCK),
                ],
                limit=1,
            )
            if elsewhere:
                self._is_elsewhere(
                    piece["lot_id"], elsewhere.package_id or elsewhere.location_id
                )
        if "stock" not in yes:
            names = {
                "product": " ".join(
                    filter(None, [product.display_name, self._lot_name(piece)])
                ),
                "place": (piece["package_id"] or piece["location_id"]).display_name,
            }
            if self._count_hidden(own):
                raise Refused(
                    "stock",
                    _("Odoo has less of %(product)s in %(place)s.", **names),
                )
            raise Refused(
                "stock",
                _(
                    "Odoo has %(there)s of %(product)s in %(place)s.",
                    there=f"{there - taken:g}",
                    **names,
                ),
            )
