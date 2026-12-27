# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
import re

from odoo import _, api, fields, models
from odoo.tools import format_date, format_datetime, html2plaintext

MARKS = re.compile(r"</?(?:b|strong|i|em)\b[^>]*>")  # these come out as *stars*


class PanBarcode(models.AbstractModel):
    """What there is to read: instructions, the date and the properties of a lot. And who does it."""

    _inherit = "pan.barcode"

    # -- instructions --------------------------------------------------------------------------

    @api.model
    def _payload(self, document, products=None):
        payload = super()._payload(document, products)
        notes = [self._note(picking) for picking in self._pickings(document)]
        payload["document"]["notes"] = [note for note in notes if note["text"]]
        return payload

    @api.model
    def _note(self, picking):
        """The reference of the vendor and the note of a transfer."""
        order = "purchase_id" in picking._fields and picking.purchase_id
        reference = order.partner_ref if order and order.has_access("read") else ""
        note = html2plaintext(MARKS.sub("", picking.note or "")).strip()
        return {
            "id": picking.id,
            "name": picking.name,
            "text": "\n".join(filter(None, [reference, note])),
        }

    @api.model
    def _move_values(self, move):
        return {**super()._move_values(move), "text": self._instruction(move)}

    @api.model
    def _instruction(self, move):
        """The description for this operation, as far as it says more than the product."""
        text = (move.description_picking or "").strip()
        product = move.product_id.with_context(lang=move._get_lang())
        for name in (product.display_name, product.name):
            if name and text.startswith(name):
                return text.removeprefix(name).strip()
        return text

    # -- lots ----------------------------------------------------------------------------------

    @api.model
    def _expires(self, record):
        """The date of a lot, or of the line of a new one, when `product_expiry` is installed."""
        if "expiration_date" not in record._fields or not record.expiration_date:
            return {}
        if not record.product_id.use_expiration_date:
            return {}
        return {
            "expires": format_date(
                self.env,
                fields.Datetime.context_timestamp(record, record.expiration_date),
            ),
            "expired": record.expiration_date <= fields.Datetime.now(),
        }

    @api.model
    def _line_values(self, line):
        values = super()._line_values(line)
        return values if line.lot_id else {**values, **self._expires(line)}

    @api.model
    def _records(self, document, lots=None, **kinds):
        records = super()._records(document, lots=lots, **kinds)
        for values, lot in zip(records["lots"], lots or [], strict=True):
            values.update(self._expires(lot))
        return records

    @api.model
    def _info(self, record, name, stock_domain, waiting_domain, count=False):
        info = super()._info(record, name, stock_domain, waiting_domain, count)
        if record._name == "stock.package":
            info["label"] = record.id
        if record._name == "stock.lot":
            lots = self._find_lots([record.name], self.env.company)
            info["lots"] = [self._lot_values(lot) for lot in lots]
        return info

    @api.model
    def _lot_values(self, lot):
        shown = [
            {"label": one.get("string") or "", "text": self._property_text(one)}
            for one in lot.read(["lot_properties"])[0]["lot_properties"]
            if one["type"] != "separator"
        ]
        return {
            "id": lot.id,
            "name": lot.name,
            "product": lot.product_id.display_name,
            **self._expires(lot),
            "properties": shown,
            "edit": bool(shown) and lot.has_access("write"),
        }

    @api.model
    def _property_text(self, one):
        """The value of a property as somebody reads it."""
        value, kind = one.get("value"), one["type"]
        if kind == "boolean":
            return _("Yes") if value else _("No")
        if value in (None, False, "", []):
            return ""
        if kind == "selection":
            return dict(one.get("selection") or []).get(value, "")
        if kind == "tags":
            return ", ".join(tag[1] for tag in one.get("tags") or [] if tag[0] in value)
        if kind == "many2one":
            return value[1] or ""
        if kind == "many2many":
            return ", ".join(name or "" for _id, name in value)
        if kind == "date":
            return format_date(self.env, value)
        if kind == "datetime":
            return format_datetime(self.env, value, dt_format="short")
        if kind == "html":
            return html2plaintext(value)
        return f"{value:.12g}" if isinstance(value, float) else str(value)

    # -- who does it ---------------------------------------------------------------------------

    @api.model
    def _responsible(self, document):
        """The record that says who does it, when nobody does: only that of a transfer."""
        own = document._name == "stock.picking" and not document.user_id
        return document if own else self.env[document._name]

    @api.model
    def _apply(self, document, scan):
        """The first who scans is the responsible. Opening is only looking."""
        was_open = self._is_open(document)
        result = super()._apply(document, scan)
        if was_open and (record := self._responsible(document)):
            record.user_id = self.env.user
        return result
