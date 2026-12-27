# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import _, api, models
from odoo.addons.pan_barcode.models.pan_barcode import Refused

ORDER = "mrp.production"


class PanBarcode(models.AbstractModel):
    """A manufacturing order is one document with two sides: components go from stock to production,
    the finished product and by-products from production to stock. The product says which."""

    _inherit = "pan.barcode"

    @api.model
    def _document_models(self):
        return [*super()._document_models(), ORDER]

    @api.model
    def _lock(self, document):
        super()._lock(document)
        if document._name == ORDER:
            self._adopt(document)

    @api.model
    def _parts(self, document):
        return document if document._name == ORDER else super()._parts(document)

    @api.model
    def _all_moves(self, document):
        if document._name != ORDER:
            return super()._all_moves(document)
        moves = document.move_raw_ids | document.move_finished_ids
        # What was scrapped is on the order too: it was not asked, and it is done.
        return moves.filtered(
            lambda move: move.location_dest_id.usage != "inventory"
        ).sorted("id")

    @api.model
    def _all_lines(self, document):
        if document._name != ORDER:
            return super()._all_lines(document)
        return self._all_moves(document).move_line_ids

    @api.model
    def _picking_type(self, document):
        return (
            document.picking_type_id
            if document._name == ORDER
            else super()._picking_type(document)
        )

    @api.model
    def _source(self, document):
        return (
            document.location_src_id
            if document._name == ORDER
            else super()._source(document)
        )

    @api.model
    def _destination(self, document):
        return (
            document.location_dest_id
            if document._name == ORDER
            else super()._destination(document)
        )

    # -- the two sides -------------------------------------------------------------------------

    @api.model
    def _made(self, document):
        """The products that come out of an order."""
        return document.move_finished_ids.filtered(
            lambda move: move.state != "cancel"
        ).product_id

    @api.model
    def _ends(self, document, product):
        if document._name != ORDER:
            return super()._ends(document, product)
        production = document.production_location_id
        if product in self._made(document):
            return production, document.location_dest_id
        return document.location_src_id, production

    @api.model
    def _consumption(self, document):
        """What Odoo says about other components than those of the bill of materials: flexible,
        warning or strict. Without a bill of materials there is nothing to differ from."""
        return document.consumption if document.bom_id.bom_line_ids else "flexible"

    @api.model
    def _rule(self, document, name, product):
        if (
            document._name == ORDER
            and name in ("extra", "over")
            and product not in self._made(document)
            and self._consumption(document) == "strict"
        ):
            return "refuse"
        return super()._rule(document, name, product)

    @api.model
    def _creates_lots(self, document, product):
        if document._name == ORDER and product not in self._made(document):
            return document.picking_type_id.use_create_components_lots
        return super()._creates_lots(document, product)

    @api.model
    def _extra_text(self, document, product):
        if document._name != ORDER:
            return super()._extra_text(document, product)
        return _(
            "%(product)s is not on %(order)s.",
            product=product.display_name,
            order=document.name,
        )

    @api.model
    def _to_put(self, document, lines):
        if document._name != ORDER:
            return super()._to_put(document, lines)
        return lines.filtered("move_id.production_id")

    @api.model
    def _stays_whole(self, document):
        return document._name != ORDER and super()._stays_whole(document)

    @api.model
    def _whole_again(self, document, booked):
        if document._name != ORDER:
            super()._whole_again(document, booked)

    @api.model
    def _other_codes(self):
        return {
            **super()._other_codes(),
            (ORDER, "name"): _("%s is a manufacturing order, not a lot number."),
        }

    # -- what goes to the screen ---------------------------------------------------------------

    @api.model
    def _signature(self, document):
        signature = super()._signature(document)
        if document._name != ORDER:
            return signature
        lots = ",".join(str(lot) for lot in sorted(document.lot_producing_ids.ids))
        return f"{signature}|{document.qty_producing}|{lots}"

    @api.model
    def _payload(self, document, products=None):
        if document._name == ORDER and self._registered(document) is not None:
            # A tablet or the form registered something since: one number everywhere.
            self._lock(document)
            products = None
        payload = super()._payload(document, products)
        if document._name == ORDER:
            made = self._made(document).filtered(
                lambda product: product.tracking == "serial"
            )
            made = made if products is None else made & products
            stock = self._stock(document, made) if made else self.env["stock.quant"]
            # The screen knows these lots already, and does not ask.
            payload["serials"] = self._serials(stock.lot_id, document)
        return payload

    @api.model
    def _places(self, document, products):
        places = super()._places(document, products)
        return (
            places | document.production_location_id
            if document._name == ORDER
            else places
        )

    @api.model
    def _order_state(self, order):
        """Ready, or what an order still waits for."""
        fields = self.env[ORDER]._fields
        waits = order.state != "draft" and order.reservation_state in (
            "confirmed",
            "waiting",
        )
        planned = self._is_open(order) and order.state != "draft"
        name = "reservation_state" if planned and order.reservation_state else "state"
        names = dict(fields[name]._description_selection(self.env))
        ready = planned and not waits
        return "assigned" if ready else order[name], names[order[name]]

    @api.model
    def _header(self, document):
        if document._name != ORDER:
            return super()._header(document)
        state, state_name = self._order_state(document)
        qty = f"{document.product_qty:g} {document.product_uom_id.name}"
        return {
            "model": ORDER,
            "id": document.id,
            "name": document.name,
            "state": state,
            "state_name": state_name,
            "open": self._is_open(document),
            "planned": True,
            "code": "mrp_operation",
            "partner": f"{document.product_id.display_name} · {qty}",
            "origin": document.origin or "",
            "location": document.location_src_id.id,
            "dest": document.location_dest_id.id,
            "company": document.company_id.id,
            "production": document.production_location_id.id,
            "product": document.product_id.id,
            "made": self._made(document).ids,
            "used": document.move_raw_ids.filtered(
                lambda move: move.state != "cancel"
            ).product_id.ids,
            # The lot of somebody else; that of a scan is on its line.
            "lots": document.lot_producing_ids.filtered(
                lambda lot: lot.pan_barcode_production_id != document
            ).mapped("name"),
            "consumption": self._consumption(document),
        }

    @api.model
    def print_document(self, model, res_id):
        if model != ORDER:
            return super().print_document(model, res_id)
        order = self._document(model, res_id)
        return self.env.ref("mrp.action_report_production_order").report_action(
            order, config=False
        )

    @api.model
    def _prints(self, document):
        if document._name != ORDER:
            return super()._prints(document)
        return {"order": _("Production Order")}

    @api.model
    def _print(self, document, name):
        if document._name != ORDER:
            return super()._print(document, name)
        return self.print_document(document._name, document.id)

    # -- next to a shop floor ------------------------------------------------------------------

    @api.model
    def _floor(self):
        """The shop floor of Open Manufacturing, when it is installed. Work orders are done there."""
        return self.env["pan.shop.floor"] if "pan.shop.floor" in self.env else None

    @api.model
    def _check_worker(self, document, products):
        """A work center can have allowed operators. A scan is no way around that."""
        if self._floor() is None:
            return
        active = document.workorder_ids.filtered(lambda order: order.state != "cancel")
        last = active[-1:]
        moves = self._all_moves(document).filtered(
            lambda move: move.product_id in products
        )
        centers = self.env["mrp.workcenter"]
        for move in moves:
            if move.raw_material_production_id:
                own = move.workorder_id if move.workorder_id in active else last
                centers |= own.workcenter_id
            elif last.state != "done":
                centers |= last.workcenter_id
        self._check_allowed(centers)

    @api.model
    def _check_allowed(self, centers):
        floor, employee = self._floor(), self.env.user.employee_id
        for center in centers:
            if not floor._is_allowed(center, employee):
                raise Refused("worker", floor._not_allowed_text(center, employee))
