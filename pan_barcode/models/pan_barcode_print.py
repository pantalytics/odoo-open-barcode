# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
import binascii
from base64 import b64decode

from odoo import _, api, models
from odoo.addons.web.controllers.utils import clean_action
from odoo.exceptions import UserError

from .pan_barcode import Refused

SIGNATURE = 2_000_000  # letters: a drawing of a finger is a hundredth of it


class PanBarcode(models.AbstractModel):
    """What can be printed of a document, with Odoo's own reports, and the signature on it."""

    _inherit = "pan.barcode"

    # -- printing ------------------------------------------------------------------------------

    @api.model
    def _prints(self, document):
        """{name: label}, only what gives something on paper."""
        pickings, lines = self._pickings(document), self._all_lines(document)
        moves = self._all_moves(document).filtered(lambda move: move.state != "cancel")
        has = self.env.user.has_group
        prints = {}
        if lines:
            prints["operations"] = _("Picking Operations")
        if lines if self._is_done(document) else sum(moves.mapped("product_uom_qty")):
            prints["slip"] = _("Delivery Slip")
        if any(move.quantity or move.product_uom_qty for move in moves):
            prints["products"] = _("Product Labels")
        if lines.lot_id and has("stock.group_production_lot"):
            prints["lots"] = _("Lot/SN Labels")
        if has("stock.group_tracking_lot") and pickings._get_packages_for_print():
            prints["packages"] = _("Package Labels")
        return prints

    @api.model
    def print_choices(self, model, res_id):
        """What the Print menu of a document offers: [{name, label}]."""
        self._check_user()
        document = self._document(model, res_id)
        return [
            {"name": name, "label": label}
            for name, label in self._prints(document).items()
        ]

    @api.model
    def print_choice(self, model, res_id, name):
        """One of them: the action of Odoo that prints it, or asks for the layout first."""
        self._check_user()
        document = self._document(model, res_id)
        if name not in self._prints(document):
            return {"refused": "print", "message": _("There is nothing to print.")}
        return clean_action(self._print(document, name), self.env)

    @api.model
    def _print(self, document, name):
        pickings = self._pickings(document)
        if name == "products":
            action = pickings.action_open_label_layout()
            moves = self._all_moves(document).filtered(
                lambda move: move.state != "cancel"
            )
            action["context"]["default_move_ids"] = moves.ids
            action["context"]["default_product_ids"] = moves.product_id.ids
            return action
        if name == "lots":
            choice = self.env["picking.label.type"].create(
                {"picking_ids": pickings.ids, "label_type": "lots"}
            )
            action = choice.process()
            lines = self._all_lines(document).filtered("lot_id")
            action["context"]["default_move_line_ids"] = lines.ids
            return action
        report = {
            "operations": "stock.action_report_picking",
            "slip": "stock.action_report_delivery",
            "packages": "stock.action_report_picking_packages",
        }[name]
        return self.env.ref(report).report_action(pickings, config=False)

    @api.model
    def print_label(self, model, res_id):
        """The label of one lot or package, from the first screen."""
        self._check_user()
        report = {
            "stock.lot": "stock.action_report_lot_label",
            "stock.package": "stock.action_report_package_barcode_small",
        }.get(model)
        if not report:
            raise UserError(_("This cannot be opened in the Barcode app."))
        try:
            record = self._readable(model, res_id)
        except Refused as refused:
            return {"refused": refused.code, "message": refused.message}
        if not record:
            return {"refused": "print", "message": _("There is nothing to print.")}
        return self.env.ref(report).report_action(record, config=False)

    # -- signature -----------------------------------------------------------------------------

    @api.model
    def _may_sign(self, document):
        """As the Sign button of Odoo: a delivery that has no signature, with its setting on."""
        return (
            document._name == "stock.picking"
            and document.state != "cancel"
            and document.picking_type_id.code == "outgoing"
            and not document.is_signed
            and self.env.user.has_group("stock.group_stock_sign_delivery")
        )

    @api.model
    def sign(self, model, res_id, image):
        """The signature of who receives it, a PNG in base64. Odoo puts the signed slip in the
        chatter. One that is there is never replaced."""
        self._check_user()
        try:
            document = self._document(model, res_id, lock=True)
        except Refused as refused:
            return {"refused": refused.code, "message": refused.message}
        if not self._may_sign(document):
            return {
                "refused": "sign",
                "message": _("%s cannot be signed.", document.display_name),
            }
        if not self._is_picture(image):
            return {"refused": "sign", "message": _("This is not a signature.")}
        document.signature = image
        return {"done": True}

    @api.model
    def _is_picture(self, image):
        if not isinstance(image, str) or len(image) > SIGNATURE:
            return False
        try:
            return b64decode(image, validate=True).startswith(b"\x89PNG\r\n")
        except (binascii.Error, ValueError):
            return False

    @api.model
    def _payload(self, document, products=None):
        payload = super()._payload(document, products)
        payload["document"]["sign"] = self._may_sign(document)
        return payload
