# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
import base64
import calendar
import struct

from cryptography.fernet import Fernet, InvalidToken

from odoo import _, api, models
from odoo.exceptions import UserError
from odoo.fields import Domain
from odoo.tools import hmac

from .pan_barcode_payload import STOCK


class PanBarcode(models.AbstractModel):
    """Counts that were requested in Physical Inventory, and what a count may tell: the quantity
    that Odoo expects is not for everybody."""

    _inherit = "pan.barcode"

    # -- what was requested --------------------------------------------------------------------

    @api.model
    def _is_due(self):
        """Odoo's own To Count, in its own Physical Inventory."""
        return Domain("inventory_date", "<=", "today") & Domain(
            "location_id.usage", "in", ("internal", "transit")
        )

    @api.model
    def _for_whom(self, operator, value):
        """Who has to count it. Once it is counted, Odoo's own field says who did."""
        counted = Domain("inventory_quantity_set", "=", True)
        return (~counted & Domain("user_id", operator, value)) | (
            counted & Domain("pan_barcode_assigned_id", operator, value)
        )

    @api.model
    def _is_asked(self):
        """Somebody asked for it: with Request a Count, or by assigning it."""
        return Domain("pan_barcode_requested", "=", True) | self._for_whom("!=", False)

    @api.model
    def _is_yearly(self):
        """The date that Odoo gives every quant by itself. 31 December is what it starts with:
        quants keep that when the company chooses another day later."""
        days = Domain("inventory_date.month_number", "=", 12) & Domain(
            "inventory_date.day_of_month", "=", 31
        )
        for company in self.env.companies.filtered("annual_inventory_month"):
            month = int(company.annual_inventory_month)
            wanted = max(company.annual_inventory_day, 1)
            ends = {calendar.monthrange(year, month)[1] for year in (2023, 2024)}
            days |= (
                Domain("company_id", "=", company.id)
                & Domain("inventory_date.month_number", "=", month)
                & Domain(
                    "inventory_date.day_of_month",
                    "in",
                    sorted({min(wanted, end) for end in ends}),
                )
            )
        return Domain("location_id.cyclic_inventory_frequency", "=", 0) & days

    @api.model
    def _is_requested(self):
        """To count now by this user: theirs or of nobody, and due. Due only because the year is
        over is not a request."""
        planned = Domain("quantity", "!=", 0) & ~self._is_yearly()
        return (
            self._is_due()
            & self._for_whom("in", [False, self.env.uid])
            & (self._is_asked() | planned)
        )

    @api.model
    def _count_requests(self):
        """Locations with something that was requested and is not counted: how many products."""
        groups = self.env["stock.quant"]._read_group(
            self._is_requested() & Domain("inventory_quantity_set", "=", False),
            ["location_id"],
            ["product_id:count_distinct"],
        )
        return [
            {"id": location.id, "name": location.complete_name, "count": count}
            for location, count in groups
        ]

    # -- the lines of a count ------------------------------------------------------------------

    @api.model
    def _quants(self, document, products):
        """What is on a location or was counted there, and what was requested and is gone."""
        here = Domain("location_id", "=", document.id)
        if products is not None:
            here &= Domain("product_id", "in", products.ids)
        Quant = self.env["stock.quant"]
        there = Domain("quantity", "!=", 0) | Domain(
            "inventory_quantity_set", "=", True
        )
        return Quant.search(here & self._is_requested()) | Quant.search(
            here & there, limit=STOCK
        )

    @api.model
    def _count_only(self, quants, domain):
        return quants.search(Domain("id", "in", quants.ids) & domain)

    @api.model
    def _quant_values(self, quants):
        """All lines, whatever was requested: the screen shows those of the request. It has to know
        what Odoo expects of the others when they are scanned."""
        requested = self._count_only(quants, self._is_requested())
        hidden = self._count_hidden(quants)
        seal = self._count_sealer().encrypt if hidden else None
        return [
            {
                "id": quant.id,
                "product": quant.product_id.id,
                "uom": quant.product_id.uom_id.id,
                **(
                    {"seen": seal(struct.pack(">d", quant.quantity)).decode()}
                    if quant in hidden
                    else {"expected": quant.quantity}
                ),
                "requested": quant in requested,
                "base": quant.inventory_quantity if quant.inventory_quantity_set else 0,
                "picked": quant.inventory_quantity_set,
                "lot": quant.lot_id.id,
                "lot_name": quant.lot_id.name or "",
                "package": quant.package_id.id,
                "location": quant.location_id.id,
                "owner": quant.owner_id.id,
                "user": quant.user_id.name
                if quant.inventory_quantity_set and quant.user_id != self.env.user
                else "",
            }
            for quant in quants
        ]

    # -- a blind count -------------------------------------------------------------------------

    @api.model
    def _count_hidden(self, quants):
        """Of which the expected quantity is not told: all in a company that counts blind,
        otherwise what somebody asked to count without Show Expected Quantity."""
        if self.env.company.pan_barcode_blind or not quants:
            return quants
        name = "stock.show_expected_quantity_count"
        if self.env["ir.config_parameter"].sudo().get_param(name) == "True":
            return quants.browse()
        return self._count_only(quants, self._is_due() & self._is_asked())

    @api.model
    def _count_sealer(self):
        """The device keeps what Odoo had when somebody counted, also without a network. In a blind
        count it cannot read that."""
        key = hmac(self.env(su=True), "pan_barcode.expected", "")
        return Fernet(base64.urlsafe_b64encode(bytes.fromhex(key)))

    @api.model
    def _count_seen(self, quant, scan):
        """What the worker had on the screen when they counted: goods that came or went since then
        are not in the count."""
        if seen := scan.get("seen"):
            try:
                return struct.unpack(">d", self._count_sealer().decrypt(str(seen)))[0]
            except (InvalidToken, struct.error):
                raise UserError(_("Unknown scan.")) from None
        expected = scan.get("expected")
        return quant.quantity if expected is None else self._quantity(expected)
