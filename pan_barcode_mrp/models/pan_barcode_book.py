# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import Command, _, api, models
from odoo.addons.pan_barcode.models.pan_barcode import Refused
from odoo.addons.pan_barcode.models.pan_barcode_book import SAME
from odoo.exceptions import UserError

from .pan_barcode import ORDER


class PanBarcode(models.AbstractModel):
    """Scans on a manufacturing order. The quantity produced and the lots on the order are what the
    finished lines say, and the lines are what the order says when somebody else changed that."""

    _inherit = "pan.barcode"

    @api.model
    def _apply(self, document, scan):
        if document._name != ORDER:
            return super()._apply(document, scan)
        if document.state == "draft":
            document.action_confirm()
        if scan.get("kind") == "scrap" and self._is_open(document):
            result = self._scrap(document, scan)
        else:
            result = super()._apply(document, scan)
        self._check_worker(document, result[0])
        self._tell_order(document, result[0])
        return result

    # -- the pieces ----------------------------------------------------------------------------

    @api.model
    def _piece(self, document, scan):
        if document._name == ORDER:
            product = self._readable("product.product", scan.get("product"))
            used = document.move_raw_ids.filtered(lambda move: move.state != "cancel")
            if product in used.product_id & self._made(document):
                raise Refused(
                    "both",
                    _(
                        "%s goes in and comes out. Do this one in Manufacturing.",
                        product.display_name,
                    ),
                )
        piece = super()._piece(document, scan)
        if document._name == ORDER:
            self._check_order_lot(document, piece)
        return piece

    @api.model
    def _check_order_lot(self, document, piece):
        """An order makes one lot. A new one is made now and not at the end: a quality check can be
        about it, and the order shows it."""
        product = piece["product_id"]
        if not self._tracked(product, document.picking_type_id):
            return
        name = self._lot_name(piece)
        made = product in self._made(document)
        if made and not name:
            raise Refused(
                "lot",
                _("Scan the lot or serial number of %s.", product.display_name),
            )
        own = document.lot_producing_ids
        if (
            product == document.product_id
            and product.tracking == "lot"
            and own
            and name not in own.mapped("name")
        ):
            raise Refused(
                "lot",
                _(
                    "%(order)s makes lot %(lot)s.",
                    order=document.name,
                    lot=own[:1].name,
                ),
            )
        if not name or piece["lot_id"]:
            return
        lot = self.env["stock.lot"].create(
            {
                "name": name,
                "product_id": product.id,
                "pan_barcode_production_id": document.id,
            }
        )
        if (
            piece["expiry"]
            and "expiration_date" in lot._fields
            and (product.use_expiration_date)
        ):
            lot.expiration_date = piece["expiry"]
        piece.update(lot_id=lot, lot_name=False)

    @api.model
    def _new_move(self, document, piece):
        if document._name != ORDER:
            return super()._new_move(document, piece)
        product = piece["product_id"]
        move = self.env["stock.move"].create(
            document._get_move_raw_values(product, 0, product.uom_id)
        )
        move._action_confirm(merge=False)
        if not move.exists():
            # Odoo puts the parts of a kit on the order instead of the kit.
            raise Refused(
                "extra", _("%s is a kit. Scan its parts.", product.display_name)
            )
        return move

    @api.model
    def _check_contents(self, document, package, quants, scan):
        super()._check_contents(document, package, quants, scan)
        if document._name == ORDER and quants.product_id & self._made(document):
            raise Refused("package", _("%s is not a component.", package.name))

    # -- the order and its lines ---------------------------------------------------------------

    @api.model
    def _main_moves(self, document):
        return self._open_moves(document).filtered(
            lambda move: move.production_id and move.product_id == document.product_id
        )

    @api.model
    def _in_order(self, document, base):
        """A quantity of the finished product, in the unit of the order."""
        return document.product_id.uom_id._compute_quantity(
            base, document.product_uom_id, rounding_method="HALF-UP"
        )

    @api.model
    def _tell_order(self, document, products):
        """After a scan: what the order says is made, and that these components are by hand."""
        lines = self._main_moves(document).move_line_ids.filtered("picked")
        qty = self._in_order(document, sum(lines.mapped("quantity_product_uom")))
        vals = {}
        if document.product_uom_id.compare(qty, document.qty_producing):
            vals["qty_producing"] = qty
        if document.product_tracking != "none":
            gone = document.lot_producing_ids - lines.lot_id
            if document.product_tracking == "lot" and not lines:
                # The office gave the order its lot: that stays, also with nothing scanned.
                gone = gone.filtered(
                    lambda lot: lot.pan_barcode_production_id == document
                )
            added = lines.lot_id - document.lot_producing_ids
            if gone or added:
                vals["lot_producing_ids"] = [
                    *(Command.unlink(lot.id) for lot in gone),
                    *(Command.link(lot.id) for lot in added),
                ]
        if vals:
            document.write(vals)
        moves = self._open_moves(document).filtered(
            lambda move: move.raw_material_production_id and move.product_id in products
        )
        for move in moves:
            if any(move.move_line_ids.mapped("picked")):
                move.manual_consumption = True
            elif not move.product_uom_qty and not move.move_line_ids:
                # Only there for a scan that was undone.
                move._action_cancel()
                move.unlink()
            else:
                move.manual_consumption = bool(move._is_manual_consumption())
        self._drop_lots(document)

    @api.model
    def _drop_lots(self, document):
        """A lot that was made for a scan and is used nowhere: the scan was undone."""
        lots = self.env["stock.lot"].search(
            [("pan_barcode_production_id", "=", document.id)]
        )
        if lots:
            used = (
                self.env["stock.move.line"].search([("lot_id", "in", lots.ids)]).lot_id
            )
            quants = self.env["stock.quant"].search([("lot_id", "in", lots.ids)])
            # Taking it where Odoo had none of it left a line of 0.
            zero = quants.filtered(
                lambda quant: (
                    not (
                        quant.quantity
                        or quant.reserved_quantity
                        or quant.inventory_quantity_set
                    )
                )
            )
            unused = lots - used - (quants - zero).lot_id - document.lot_producing_ids
            zero.filtered(lambda quant: quant.lot_id in unused).sudo().unlink()
            unused.unlink()

    @api.model
    def _registered(self, document):
        """What a tablet or the form says is made, {lot: quantity}, when the lines say something
        else. A quantity without the lot it needs is not made yet, for Odoo either."""
        if not self._is_open(document) or document.state == "draft":
            return None
        lines = self._main_moves(document).move_line_ids.filtered("picked")
        lots, qty = document.lot_producing_ids, document.qty_producing
        zero = document.product_uom_id.is_zero(qty)
        if document.product_tracking == "serial":
            if lots == lines.lot_id or (not lots and not zero):
                return None
            return dict.fromkeys(lots, 1)
        total = self._in_order(document, sum(lines.mapped("quantity_product_uom")))
        same = not document.product_uom_id.compare(total, qty)
        if document.product_tracking == "lot":
            if not zero and not lots:
                return None
            same = same and (zero or lines.lot_id == lots)
        if same:
            return None
        base = document.product_uom_id._compute_quantity(
            qty, document.product_id.uom_id, rounding_method="HALF-UP"
        )
        return {} if zero else {lots[:1]: base}

    @api.model
    def _adopt(self, document):
        """Make the lines say what the order says. What was scanned stays as far as it fits."""
        registered = self._registered(document)
        if registered is None:
            return
        product = document.product_id
        lines = self._main_moves(document).move_line_ids.filtered("picked")
        lot = document.lot_producing_ids[:1]
        if product.tracking == "lot" and lot and lines.lot_id - lot:
            # Another number for the same pieces: they stay where they were put.
            lines.lot_id = lot
            self._follow(
                document,
                lambda scan, at, values: (
                    {"lot_name": lot.name} if values["product"] == product.id else None
                ),
            )
            self._join(lines)
            lines = lines.exists()
        by_lot, changed = dict(lines.grouped("lot_id")), set()
        for lot in {**by_lot, **registered}:
            own = by_lot.get(lot, lines.browse())
            more = registered.get(lot, 0) - sum(own.mapped("quantity_product_uom"))
            if product.uom_id.is_zero(more):
                continue
            changed.add(lot.name or "")
            if more > 0:
                piece = self._from_order(document, lot)
                self._divide(document, piece, more, more)
                continue
            for line in own.sorted("id", reverse=True):
                part = min(-more, line.quantity_product_uom)
                if product.uom_id.compare(part, 0) <= 0:
                    break
                more += part
                piece = {name: line[name] for name in (*SAME, "lot_id", "lot_name")} | {
                    "product_id": product,
                    "product_uom_id": product.uom_id,
                    "picking": self.env["stock.picking"],
                }
                self._remove(document, piece, product.uom_id, part)
        self._follow(
            document,
            lambda scan, at, values: (
                {"qty": 0}
                if values["product"] == product.id and values["lot_name"] in changed
                else None
            ),
        )
        self._drop_lots(document)

    @api.model
    def _from_order(self, document, lot, product=None):
        """A finished piece that nobody scanned, where Odoo planned it."""
        product = product or document.product_id
        waiting = self._open_moves(document).move_line_ids.filtered(
            lambda line: (
                line.move_id.production_id
                and line.product_id == product
                and not line.picked
            )
        )
        scan = {"product": product.id, "lot": lot.id}
        return {
            **super()._piece(document, scan),
            "location_dest_id": waiting[:1].location_dest_id
            or self._destination(document),
        }

    # -- numbers and scrap ---------------------------------------------------------------------

    @api.model
    def next_lot(self, model, res_id, product_id):
        """The next number for a product that is made. It is only a number until it is booked."""
        self._check_user()
        try:
            document = self._document(model, res_id)
            product = self._readable("product.product", product_id)
            if document._name != ORDER or product not in self._made(document):
                raise Refused("extra", _("%s is not made here.", product.display_name))
            if (
                product == document.product_id
                and product.tracking == "lot"
                and document.lot_producing_ids
            ):
                return {"name": document.lot_producing_ids[:1].name}
            order = self.env[ORDER].new(
                {"product_id": product.id, "company_id": document.company_id.id}
            )
            return {"name": order._prepare_stock_lot_values()["name"]}
        except Refused as refused:
            return {"refused": refused.code, "message": refused.message}
        except UserError as error:
            return {"refused": "lot", "message": str(error)}

    @api.model
    def _scrap(self, document, scan):
        """A component that is broken: off the stock now, and on the order as scrap. Not what was
        scanned for the order: that is in the product."""
        product = self._readable("product.product", scan.get("product"))
        if product in self._made(document):
            raise Refused(
                "scrap",
                _("Validate first. Then scrap %s in Inventory.", product.display_name),
            )
        used = self._open_moves(document).product_id
        if product not in used:
            raise Refused("extra", self._extra_text(document, product))
        piece = self._piece(document, {**scan, "uom": False})
        qty = product.uom_id.round(self._quantity(scan.get("qty")))
        if product.uom_id.compare(qty, 0) <= 0:
            raise Refused("zero", _("A quantity of 0 was not booked."))
        if self._tracked(product, document.picking_type_id):
            if not piece["lot_id"]:
                raise Refused(
                    "lot",
                    _("Scan the lot or serial number of %s.", product.display_name),
                )
            if product.tracking == "serial" and product.uom_id.compare(qty, 1):
                raise Refused(
                    "serial",
                    _(
                        "%s is a serial number: it is one piece.",
                        piece["lot_id"].name,
                    ),
                )
        self._check_here(document, product, piece["location_id"], scan.get("here"))
        self._check_stock(document, piece, qty, [])
        moves = document.move_raw_ids.filtered(lambda move: move.product_id == product)
        picked = moves.move_line_ids.filtered("picked")
        self.env["stock.scrap"].create(
            {
                "product_id": product.id,
                "product_uom_id": product.uom_id.id,
                "scrap_qty": qty,
                "lot_id": piece["lot_id"].id,
                "package_id": piece["package_id"].id,
                "owner_id": piece["owner_id"].id,
                "location_id": piece["location_id"].id,
                "production_id": document.id,
                "company_id": document.company_id.id,
            }
        ).do_scrap()
        # Odoo takes a lot that is scrapped for not used: what was scanned of it still is.
        picked.exists().picked = True
        for move in self._open_moves(document) & moves:
            if not any(move.move_line_ids.mapped("picked")):
                move._action_assign()
        return product, [], {}
