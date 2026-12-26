# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import _, api, models
from odoo.addons.pan_barcode.models.pan_barcode import Refused
from odoo.addons.pan_barcode.models.pan_barcode_validate import Ask

from .pan_barcode import ORDER


class PanBarcode(models.AbstractModel):
    """Closing an order: what was not scanned is asked, then Odoo's own Produce All does it."""

    _inherit = "pan.barcode"

    @api.model
    def _validate(self, document, answers):
        if document._name != ORDER:
            return super()._validate(document, answers)
        if document.state == "draft":
            document.action_confirm()
        self._check_floor(document)
        everything = self._make_product(document, answers)
        self._tell_order(document, document.product_id)
        self._use_components(document, answers, everything)
        self._check_used(document, answers)
        backorder = self._wants_backorder(document, answers)
        lines = self._open_moves(document).move_line_ids
        picked = lines.filtered(lambda line: line.picked and line.quantity)
        self._check_complete(document, picked, document.picking_type_id, answers)
        self._check_serials(document, picked)
        return self._produce(document, backorder)

    @api.model
    def _check_floor(self, document):
        """Work orders are done on the tablet: Odoo would finish them here, without their steps."""
        floor = self._floor()
        if floor is None:
            return
        active = document.workorder_ids.filtered(lambda order: order.state != "cancel")
        todo = active.filtered(
            lambda order: order.state != "done" or floor._steps_todo(order)
        )
        if todo:
            raise Refused(
                "steps",
                _("Work orders to do: %s", ", ".join(todo.mapped("display_name"))),
            )
        # Closing is work of the last one there, as on the tablet.
        self._check_allowed(active[-1:].workcenter_id)

    @api.model
    def _counted(self, document):
        """Whether a tablet said what was used for exactly this quantity: that is not asked again."""
        active = document.workorder_ids.filtered(lambda order: order.state != "cancel")
        last = active[-1:]
        return (
            self._floor() is not None
            and last.state == "done"
            and self._consumption(document) != "strict"
            and not document.product_uom_id.compare(
                last.qty_produced, document.qty_producing
            )
        )

    # -- what was not scanned ------------------------------------------------------------------

    @api.model
    def _make_product(self, document, answers):
        """No finished product scanned: all of it, or not yet. Returns whether nothing at all was
        scanned: then the yes is for the components too."""
        moves = self._main_moves(document)
        if self._picked(moves):
            return False
        lines = self._open_moves(document).move_line_ids
        nothing = not any(line.picked and line.quantity for line in lines)
        product = document.product_id
        if not document.picking_type_id.pan_barcode_all:
            raise Refused(
                "nothing",
                _("Nothing was scanned.")
                if nothing
                else _("Scan %s first.", product.display_name),
            )
        lot = document.lot_producing_ids
        if self._tracked(product, document.picking_type_id) and not (
            product.tracking == "lot" and lot
        ):
            raise Refused(
                "lot",
                _("Scan the lot or serial number of %s.", product.display_name),
            )
        qty = sum(moves.mapped("product_qty"))
        if not answers.get("all"):
            raise Ask(
                "make",
                nothing=nothing,
                missing=[self._item(product, qty)],
            )
        piece = self._from_order(document, lot[:1])
        self._divide(document, piece, qty, qty)
        return nothing

    @api.model
    def _item(self, product, qty, **more):
        return {
            "id": product.id,
            "name": product.display_name,
            "qty": product.uom_id.round(qty),
            "uom": product.uom_id.name,
            **more,
        }

    @api.model
    def _expected(self, moves):
        """What goes with the pieces that were made, in the unit of the product. Not by the quantity on the
        order: 7 pieces of an order in dozens are 0.58 there."""
        total = 0
        for move in moves:
            order = move.raw_material_production_id or move.production_id
            made = order.product_id.uom_id._compute_quantity(
                self._picked(self._main_moves(order)), order.product_uom_id, round=False
            )
            qty = move.product_uom.round(made * move.unit_factor)
            total += move.product_uom._compute_quantity(
                qty, move.product_id.uom_id, rounding_method="HALF-UP"
            )
        return total

    @api.model
    def _use_components(self, document, answers, everything):
        """Components and by-products of which less was scanned than goes with what was made."""
        others = self._open_moves(document) - self._main_moves(document)
        if self._counted(document):
            others -= document.move_raw_ids
        short = {}
        for product, moves in others.grouped("product_id").items():
            left = self._expected(moves) - self._picked(moves)
            if product.uom_id.compare(left, 0) > 0:
                short[product] = product.uom_id.round(left)
        if not short:
            return
        strict = self._consumption(document) == "strict"
        made = self._made(document)
        planned = True if everything else answers.get("components")
        if planned is None:
            raise Ask(
                "components",
                strict=strict and any(product not in made for product in short),
                missing=[
                    self._item(product, qty, made=product in made)
                    for product, qty in short.items()
                ],
            )
        if not planned:
            if used := [product for product in short if product not in made]:
                self._refuse_strict(document, used[0])
            return
        for product, qty in short.items():
            self._fill(document, product, qty)

    @api.model
    def _refuse_strict(self, document, product):
        if self._consumption(document) == "strict":
            raise Refused(
                "strict",
                _(
                    "%s: the bill of materials does not allow another quantity.",
                    product.display_name,
                ),
            )

    @api.model
    def _fill(self, document, product, qty):
        """As planned: what Odoo reserved. A lot that was not reserved nobody can guess."""
        made = product in self._made(document)
        waiting = self._open_moves(document).move_line_ids.filtered(
            lambda line: line.product_id == product and not line.picked
        )
        tracked = self._tracked(product, document.picking_type_id)
        parts = []
        for line in waiting:
            part = min(qty, line.quantity_product_uom)
            if product.uom_id.compare(part, 0) <= 0 or (tracked and not line.lot_id):
                continue
            parts.append((line, part))
            qty = product.uom_id.round(qty - part)
        rest = product.uom_id.compare(qty, 0) > 0
        if rest and tracked:
            raise Refused(
                "lot",
                _("Scan the lot or serial number of %s.", product.display_name),
            )
        pieces = [
            (
                {
                    "product_id": product,
                    "product_uom_id": product.uom_id,
                    "lot_id": line.lot_id,
                    "lot_name": False,
                    "package_id": line.package_id,
                    "owner_id": line.owner_id,
                    "location_id": line.location_id,
                    "location_dest_id": line.location_dest_id,
                    "result_package_id": self.env["stock.package"],
                    "picking": self.env["stock.picking"],
                    "placed": False,
                },
                part,
            )
            for line, part in parts
        ]
        if rest and made:
            pieces.append(
                (self._from_order(document, self.env["stock.lot"], product), qty)
            )
        elif rest:
            pieces.append((self._piece(document, {"product": product.id}), qty))
        for piece, part in pieces:
            self._divide(document, piece, part, part)

    @api.model
    def _check_used(self, document, answers):
        """More used than the bill of materials says, for what was made."""
        rule, more = self._consumption(document), []
        if rule == "flexible":
            return
        moves = self._open_moves(document).filtered("raw_material_production_id")
        for product, own in moves.grouped("product_id").items():
            picked, expected = self._picked(own), self._expected(own)
            if product.uom_id.compare(picked, expected) > 0:
                self._refuse_strict(document, product)
                more.append(
                    self._item(product, picked, expected=product.uom_id.round(expected))
                )
        if more and not answers.get("more"):
            raise Ask("more", missing=more)

    @api.model
    def _wants_backorder(self, document, answers):
        left = document.product_qty - document.qty_producing
        if document.product_uom_id.compare(left, 0) <= 0:
            return False
        rule = document.picking_type_id.create_backorder
        if rule != "ask":
            return rule == "always"
        if answers.get("backorder") is None:
            raise Ask("backorder", missing=self._left(document))
        return answers["backorder"]

    @api.model
    def _left(self, document):
        product, moves = document.product_id, self._main_moves(document)
        left = sum(moves.mapped("product_qty")) - self._picked(moves)
        return [self._item(product, left)]

    # -- done ----------------------------------------------------------------------------------

    @api.model
    def _produce(self, document, backorder):
        """Odoo's own button, with its questions answered. What it would fill in by itself is said
        first: of a component that was not scanned nothing was used."""
        moves = self._open_moves(document)
        others = moves - self._main_moves(document)
        waiting = [
            (
                line.move_id,
                {
                    name: line[name]
                    for name in ("lot_id", "package_id", "owner_id", "location_id")
                },
                line.location_dest_id,
                line.quantity_product_uom,
            )
            for line in moves.move_line_ids
            if not line.picked
        ]
        by_hand = {move: move.manual_consumption for move in others}
        moves.move_line_ids.filtered(lambda line: not line.picked).unlink()
        others.write({"manual_consumption": True, "picked": True})
        action = document.with_context(
            skip_consumption=True,
            skip_backorder=True,
            mo_ids_to_backorder=document.ids if backorder else [],
            skip_redirection=True,
        ).button_mark_done()
        if document.state != "done":
            # Another app has a question first, such as a quality check: the order goes on waiting.
            for move, manual in by_hand.items():
                move.manual_consumption = manual
                if not move.move_line_ids:
                    move.picked = False
            for move, back, dest, base in waiting:
                self._wait_again(move, back, dest, base)
            if not isinstance(action, dict):
                raise Refused("error", _("%s is not done.", document.name))
        return action

    @api.model
    def _next(self, document):
        if document._name != ORDER:
            return super()._next(document)
        orders = document.production_group_id.production_ids - document
        return self._order_values(
            orders.filtered(lambda order: order.state not in ("done", "cancel"))
        )
