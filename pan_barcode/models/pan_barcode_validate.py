# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import _, api, models
from odoo.addons.web.controllers.utils import clean_action
from odoo.exceptions import UserError, ValidationError

from .pan_barcode import Refused


class Ask(Exception):
    """A question before anything is booked."""

    def __init__(self, question, **data):
        super().__init__(question)
        self.data = {"ask": question, **data}


class PanBarcode(models.AbstractModel):
    """Validate, cancel, return and print: Odoo's own buttons."""

    _inherit = "pan.barcode"

    @api.model
    def validate(self, model, res_id, answers=None):
        """Validate as Odoo does. `answers`: what the user said to an earlier question here, `all`
        (nothing scanned, take everything as asked) and `backorder` (True or False), with the
        `sig` that came with the question. Once it is done, asking again says so and books nothing."""
        self._check_user()
        try:
            document = self._document(model, res_id, lock=True)
            if not self._is_open(document):
                return {"done": self._is_done(document), "closed": True}
            answers = self._answers(document, answers)
            with self.env.cr.savepoint():
                action = self._validate(document, answers)
        except Refused as refused:
            return {"refused": refused.code, "message": refused.message, **refused.data}
        except Ask as ask:
            return {**ask.data, "sig": self._signature(document)}
        except (UserError, ValidationError) as error:
            return {"refused": "error", "message": str(error)}
        done = self._is_done(document)
        return {
            "done": done,
            # As behind a button of a form: a screen of another app comes without its views.
            "action": isinstance(action, dict) and clean_action(action, self.env),
            "next": self._next(document) if done else [],
        }

    @api.model
    def _answers(self, document, answers):
        """An answer is for what the question showed. When somebody changed the document since, it
        is asked again: "Set to 0" is not for goods that came in while the question was open."""
        answers = answers or {}
        sig = answers.get("sig")
        return {} if sig and sig != self._signature(document) else answers

    @api.model
    def _is_done(self, document):
        return any(part.state == "done" for part in self._parts(document))

    @api.model
    def _next(self, document):
        """What waits behind this one: the backorder, the next step of the route."""
        pickings = self._pickings(document)
        following = pickings.backorder_ids | pickings._get_next_transfers()
        return self._transfer_values(
            following.filtered(lambda picking: picking.state not in ("done", "cancel"))
        )

    @api.model
    def _validate(self, document, answers):
        picking_type = self._picking_type(document)
        lines = self._open_moves(document).move_line_ids
        picked = lines.filtered(lambda line: line.picked and line.quantity)
        if not picked:
            if not picking_type.pan_barcode_all or not lines.filtered("quantity"):
                raise Refused("nothing", _("Nothing was scanned."))
            if not answers.get("all"):
                raise Ask(
                    "all",
                    products=len(lines.product_id),
                    qty=sum(lines.mapped("quantity_product_uom")),
                )
            picked = lines
        self._check_complete(document, picked, picking_type, answers)
        self._check_serials(document, picked)
        result = self._press_validate(document)
        if (
            isinstance(result, dict)
            and result.get("res_model") == "stock.backorder.confirmation"
        ):
            if answers.get("backorder") is None:
                raise Ask("backorder", missing=self._missing(document))
            result = self._answer_backorder(result, answers["backorder"])
        return result

    @api.model
    def _press_validate(self, document):
        return document.button_validate()

    @api.model
    def _check_complete(self, document, picked, picking_type, answers):
        """What this operation type wants scanned before validating."""
        picked = self._to_put(document, picked)
        unpacked = picked.filtered(lambda line: not line.result_package_id)
        if picking_type.pan_barcode_pack == "required" and unpacked:
            raise Refused(
                "unpacked",
                _(
                    "Not in a package yet: %s",
                    ", ".join(unpacked.product_id.mapped("display_name")[:5]),
                ),
            )
        loose = picked.filtered(lambda line: not line.pan_barcode_placed)
        if (
            picking_type.pan_barcode_destination == "required"
            and self._destination(document).usage in ("internal", "transit")
            and loose
        ):
            raise Refused(
                "unplaced",
                _(
                    "Scan where these go first: %s",
                    ", ".join(loose.product_id.mapped("display_name")[:5]),
                ),
            )

    @api.model
    def _check_serials(self, document, picked):
        """A serial number comes in once, also when it was scanned on two receipts at a time."""
        coming = picked.filtered(
            lambda line: (
                line.product_id.tracking == "serial"
                and line.location_id.usage not in ("internal", "transit")
                and line.location_dest_id.usage in ("internal", "transit")
            )
        )
        lots = coming.lot_id
        for line in coming - coming.filtered("lot_id"):
            if line.lot_name:
                company = document.company_id or self.env.company
                lots |= self._find_lots([line.lot_name], company).filtered(
                    lambda lot, line=line: lot.product_id == line.product_id
                )
        # A receipt that is validated at the same moment waits here, and then sees this one.
        for lot in lots.sorted("id"):
            self._lock(lot)
        if known := self._serials(lots, document):
            raise Refused("serial", "\n".join(known.values()))

    @api.model
    def _missing(self, document):
        """Products of which less was scanned than asked."""
        moves, missing = self._open_moves(document), []
        for product in moves.product_id:
            own = moves.filtered(lambda move: move.product_id == product)
            left = sum(own.mapped("product_qty")) - self._picked(own)
            if product.uom_id.compare(left, 0) > 0:
                missing.append(
                    {
                        "id": product.id,
                        "name": product.display_name,
                        "qty": product.uom_id.round(left),
                        "uom": product.uom_id.name,
                    }
                )
        return missing

    @api.model
    def _answer_backorder(self, action, backorder):
        """Odoo's own question, answered."""
        pickings = [command[1] for command in action["context"]["default_pick_ids"]]
        wizard = (
            self.env["stock.backorder.confirmation"]
            .with_context(action["context"])
            .create(
                {
                    "pick_ids": [(6, 0, pickings)],
                    "backorder_confirmation_line_ids": [
                        (0, 0, {"to_backorder": True, "picking_id": picking})
                        for picking in pickings
                    ],
                }
            )
        )
        return wizard.process() if backorder else wizard.process_cancel_backorder()

    # -- the other buttons ---------------------------------------------------------------------

    @api.model
    def cancel(self, model, res_id):
        self._check_user()
        try:
            document = self._document(model, res_id, lock=True)
            if self._is_open(document):
                document.action_cancel()
        except Refused as refused:
            return {"refused": refused.code, "message": refused.message}
        return {"done": True}

    @api.model
    def print_document(self, model, res_id):
        """The transfer while it is open, the delivery slip after."""
        document = self._document(model, res_id)
        report = (
            "stock.action_report_delivery"
            if self._is_done(document)
            else "stock.action_report_picking"
        )
        return self.env.ref(report).report_action(
            self._pickings(document), config=False
        )

    @api.model
    def make_return(self, res_id):
        """A return of everything in a transfer that is done, ready to scan."""
        picking = self._document("stock.picking", res_id)
        if not picking._can_return():
            return {
                "refused": "open",
                "message": _(
                    "%s is not done yet, so there is nothing to return.", picking.name
                ),
            }
        wizard = self.env["stock.return.picking"].create({"picking_id": picking.id})
        try:
            action = wizard.action_create_returns_all()
        except UserError as error:
            return {"refused": "error", "message": str(error)}
        return {"model": "stock.picking", "id": action["res_id"]}
