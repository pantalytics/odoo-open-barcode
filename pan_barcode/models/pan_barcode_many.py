# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import _, api, models
from odoo.exceptions import AccessError, UserError, ValidationError

from .pan_barcode import Refused
from .pan_barcode_payload import CODES


class PanBarcode(models.AbstractModel):
    """One barcode with several in it: a product and its serial numbers. It is one scan, booked with
    everything in it or not at all."""

    _inherit = "pan.barcode"

    @api.model
    def _settings(self, document):
        separator = (
            self.env["ir.config_parameter"].sudo().get_param("stock.barcode_separator")
        )
        return {**super()._settings(document), "separator": separator or ""}

    @api.model
    def _many(self, scan):
        parts = scan.get("scans")
        if scan.get("kind") != "many" or not isinstance(parts, list):
            return []
        return [part for part in parts if isinstance(part, dict)]

    @api.model
    def _take_many(self, document, scan):
        parts = self._many(scan)
        if not 0 < len(parts) <= CODES or len(parts) != len(scan["scans"]):
            raise UserError(_("Unknown scan."))
        products, booked = self.env["product.product"], []
        try:
            for part in parts:
                self._check_hand(document, part)
                touched, pieces, _moved = self._apply(document, {**part, "kind": "add"})
                products |= touched
                booked += pieces
        except Refused as refused:
            raise Refused(refused.code, self._none_of(refused.message)) from refused
        except (UserError, ValidationError, AccessError) as error:
            raise Refused("error", self._none_of(str(error))) from error
        return products, booked, {}

    @api.model
    def _none_of(self, message):
        stop = "" if message.endswith((".", "?", "!")) else "."
        return f"{message}{stop} {_('Nothing of this barcode was counted.')}"
