# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import _, api, models

from .pan_barcode import Refused
from .pan_barcode_check import STOCK


class PanBarcode(models.AbstractModel):
    """Goods that are broken: Odoo's own scrap, linked to the document. A scan with a number, so it
    is booked once. It cannot be undone, and it is never more than there is."""

    _inherit = "pan.barcode"

    @api.model
    def _apply(self, document, scan):
        if scan.get("kind") == "scrap" and self._scraps_now(document):
            return self._scrap(document, scan)
        return super()._apply(document, scan)

    @api.model
    def _scraps_now(self, document):
        """A transfer that is done can have broken goods too, and a cancelled one cannot."""
        return document._name != "stock.location" and (
            self._is_open(document) or self._is_done(document)
        )

    @api.model
    def _stock_place(self, document):
        """Where the goods of a document are: where they come from, and after that where they went."""
        if self._is_open(document) or not self._is_done(document):
            return self._source(document)
        return self._destination(document)

    @api.model
    def _check_scrap(self, document, product):
        moves = self._all_moves(document).filtered(lambda move: move.state != "cancel")
        if not product or product not in moves.product_id:
            raise Refused("extra", self._extra_text(document, product))
        if self._stock_place(document).usage in STOCK:
            return
        if self._is_open(document):
            raise Refused(
                "scrap", _("Validate first. Then scrap %s.", product.display_name)
            )
        raise Refused("scrap", _("%s is not in stock any more.", product.display_name))

    @api.model
    def _scrap_piece(self, document, product, scan):
        """The records behind it, checked as those of a scan. Not `_piece`: that is about where goods
        come from on an open document, and can make a lot."""
        inside = self._stock_place(document)
        location = self._readable("stock.location", scan.get("location")) or inside
        if not self._within(location, inside):
            raise Refused(
                "location",
                _(
                    "%(location)s is not in %(parent)s.",
                    location=location.display_name,
                    parent=inside.display_name,
                ),
            )
        lot, _name = self._lot(document, product, scan, self._picking_type(document))
        return {
            "product_id": product,
            "lot_id": lot,
            "lot_name": False,
            "package_id": self._readable("stock.package", scan.get("package")),
            "owner_id": self._readable("res.partner", scan.get("owner")),
            "location_id": location,
        }

    @api.model
    def _scrap_for(self, document, product, scan):
        """What the scrap is linked to: the transfer, in a batch the one that has the product."""
        picking = self._readable("stock.picking", scan.get("picking"))
        pickings = self._pickings(document)
        if picking and picking not in pickings:
            raise Refused("gone", _("This transfer is not on the document."))
        having = pickings.filtered(
            lambda one: product in self._all_moves(one).product_id
        )
        return {"picking_id": (picking or having[:1]).id}

    @api.model
    def _scrap(self, document, scan):
        product = self._readable("product.product", scan.get("product"))
        self._check_scrap(document, product)
        piece = self._scrap_piece(document, product, scan)
        if self._is_open(document):
            self._check_here(document, product, piece["location_id"], scan.get("here"))
        qty = product.uom_id.round(self._quantity(scan.get("qty")))
        if product.uom_id.compare(qty, 0) <= 0:
            raise Refused("zero", _("A quantity of 0 was not booked."))
        if self._tracked(product, self._picking_type(document)) and not piece["lot_id"]:
            raise Refused(
                "lot",
                _("Scan the lot or serial number of %s.", product.display_name),
            )
        if (
            piece["lot_id"]
            and product.tracking == "serial"
            and product.uom_id.compare(qty, 1)
        ):
            raise Refused(
                "serial",
                _("%s is a serial number: it is one piece.", piece["lot_id"].name),
            )
        try:
            self._check_stock(document, piece, qty + self._others(document, piece), [])
        except Refused as refused:
            if refused.code != "stock":
                raise
            # Without the amount: a count can hide it.
            place = piece["package_id"] or piece["location_id"]
            raise Refused(
                "stock",
                _(
                    "%(name)s: not that many to scrap. %(place)s",
                    name=" ".join(
                        filter(None, [product.display_name, piece["lot_id"].name])
                    ),
                    place=place.display_name,
                ),
            ) from None
        moves = self._open_moves(document).filtered(
            lambda move: move.product_id == product
        )
        picked = moves.move_line_ids.filtered("picked")
        containers = self._containers(document)
        lines, boxes = self._planned_boxes(piece)
        self.env["stock.scrap"].create(
            {
                "product_id": product.id,
                "product_uom_id": product.uom_id.id,
                "scrap_qty": qty,
                "lot_id": piece["lot_id"].id,
                "package_id": piece["package_id"].id,
                "owner_id": piece["owner_id"].id,
                "location_id": piece["location_id"].id,
                "company_id": document.company_id.id,
                **self._scrap_for(document, product, scan),
            }
        ).do_scrap()
        # On an order Odoo takes a lot that is scrapped for not used, but it was scanned.
        picked.exists().picked = True
        for move in moves.exists():
            if not any(move.move_line_ids.mapped("picked")):
                move._action_assign()
        for package, container in containers.items():
            if package.package_dest_id != container:
                package.package_dest_id = container
        self._plan_boxes(lines, boxes)
        return product, [], {}

    @api.model
    def _others(self, document, piece):
        """What was scanned of it for other documents: it is still in stock, and not here any more."""
        domain = [
            ("state", "not in", ("done", "cancel")),
            ("picked", "=", True),
            ("id", "not in", self._open_moves(document).move_line_ids.ids),
        ]
        names = ("product_id", "location_id", "package_id", "owner_id", "lot_id")
        domain += [(name, "=", piece[name].id) for name in names]
        lines = self.env["stock.move.line"].search(domain)
        return sum(lines.mapped("quantity_product_uom"))

    @api.model
    def _planned_boxes(self, piece):
        """The lines of what waits here, and {move: {box: quantity}} of them. Odoo can reserve it
        somewhere else after a scrap, on a new line that has no box; also of another transfer."""
        domain = [
            ("state", "not in", ("done", "cancel")),
            ("picked", "=", False),
            ("result_package_id", "!=", False),
        ]
        names = ("product_id", "location_id")
        domain += [(name, "=", piece[name].id) for name in names]
        moves, boxes = self.env["stock.move.line"].search(domain).move_id, {}
        for line in moves.move_line_ids.filtered(self._waits_for_box):
            own = boxes.setdefault(line.move_id, {})
            box = line.result_package_id
            own[box] = own.get(box, 0) + line.quantity_product_uom
        return moves.move_line_ids, boxes

    @api.model
    def _waits_for_box(self, line):
        box = line.result_package_id
        return not line.picked and box and box != line.package_id

    @api.model
    def _plan_boxes(self, before, boxes):
        for move, planned in boxes.items():
            lines = move.exists().move_line_ids.filtered(lambda line: not line.picked)
            left = dict(planned)
            for line in lines.filtered(self._waits_for_box):
                box = line.result_package_id
                left[box] = left.get(box, 0) - line.quantity_product_uom
            for line in (lines - before).filtered(
                lambda line: not line.result_package_id
            ):
                box = max(left, key=left.get)
                if left[box] > 0:
                    line.result_package_id = box
                    left[box] -= line.quantity_product_uom

    @api.model
    def _containers(self, document):
        """What the packages that were scanned go on. Odoo reserves again after a scrap, and then puts
        a box that was taken off its pallet back on it."""
        picked = self._all_lines(document).filtered("picked")
        packages = self.env["stock.package"].search(
            [("id", "parent_of", picked.result_package_id.ids)]
        )
        return {package: package.package_dest_id for package in packages}

    @api.model
    def _new_move(self, document, piece):
        """Odoo puts a line without a move on the first one of the product, and that of what was
        scrapped is done: the goods would leave the stock at once."""
        move, picking = super()._new_move(document, piece), piece["picking"]
        product = piece["product_id"]
        if move or product not in picking.move_ids.scrap_id.product_id:
            return move
        move = self.env["stock.move"].create(
            {
                "product_id": product.id,
                "product_uom": product.uom_id.id,
                "product_uom_qty": 0,
                "picking_id": picking.id,
                "picking_type_id": picking.picking_type_id.id,
                "company_id": picking.company_id.id,
                "location_id": picking.location_id.id,
                "location_dest_id": picking.location_dest_id.id,
            }
        )
        return move._action_confirm(merge=False)
