# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
import math

from odoo import _, api, models
from odoo.exceptions import AccessError, UserError
from odoo.tools import SQL, hmac


class Refused(Exception):
    """This scan or validation is not done. `code` is for the screen, the text is for people."""

    def __init__(self, code, message, **data):
        super().__init__(message)
        self.code, self.message, self.data = code, message, data


class PanBarcode(models.AbstractModel):
    """What the scanning screen asks of the server. Everything runs as the user: the rights are those
    of Inventory. A document is a transfer, or a location that is counted."""

    _name = "pan.barcode"
    _description = "Barcode"

    # -- rights and documents ------------------------------------------------------------------

    @api.model
    def _check_user(self):
        # Odoo lets every employee write stock.move.line; the app does not.
        if not self.env.user.has_group("stock.group_stock_user"):
            raise AccessError(_("The Barcode app is for users of Inventory."))

    @api.model
    def _document_models(self):
        return ["stock.picking", "stock.location"]

    @api.model
    def _document(self, model, res_id, lock=False):
        """The document, or a refusal when it is gone or not for this user."""
        self._check_user()
        if model not in self._document_models():
            raise UserError(_("This cannot be opened in the Barcode app."))
        if type(res_id) is not int:
            raise UserError(_("This cannot be opened in the Barcode app."))
        document = self.env[model].browse(res_id).exists()
        if not document:
            raise Refused("gone", _("This document does not exist any more."))
        document.check_access("read" if model == "stock.location" else "write")
        if model == "stock.location" and document.usage not in ("internal", "transit"):
            raise UserError(_("%s is not a location to count.", document.display_name))
        if lock:
            self._lock(document)
        return document

    @api.model
    def _lock(self, document):
        """One at a time on a document. Writing the row, and not only locking it, makes the database
        refuse a second request that started from the old lines; Odoo then runs that one again."""
        self.env.cr.execute(
            SQL(
                "UPDATE %s SET write_date = write_date WHERE id = %s",
                SQL.identifier(document._table),
                document.id,
            )
        )

    @api.model
    def _pickings(self, document):
        """The transfers behind a document."""
        return (
            document if document._name == "stock.picking" else self.env["stock.picking"]
        )

    @api.model
    def _parts(self, document):
        """The records whose state is that of the document."""
        return self._pickings(document)

    @api.model
    def _all_moves(self, document):
        """What was scrapped is on the transfer too: it was not asked, and it is done."""
        return self._pickings(document).move_ids.filtered(
            lambda move: not move.scrap_id
        )

    @api.model
    def _all_lines(self, document):
        return self._pickings(document).move_line_ids.filtered(
            lambda line: not line.move_id.scrap_id
        )

    @api.model
    def _picking_type(self, document):
        return self._pickings(document)[:1].picking_type_id

    @api.model
    def _source(self, document):
        return self._pickings(document)[:1].location_id

    @api.model
    def _destination(self, document):
        return self._pickings(document)[:1].location_dest_id

    @api.model
    def _ends(self, document, product):
        """Where a product comes from and where it goes on this document."""
        return self._source(document), self._destination(document)

    @api.model
    def _rule(self, document, name, product):
        """What the operation type says about something that was not planned: "ask" or "refuse"."""
        return self._picking_type(document)[f"pan_barcode_{name}"]

    @api.model
    def _open_moves(self, document):
        return self._all_moves(document).filtered(
            lambda move: move.state not in ("done", "cancel")
        )

    @api.model
    def _is_planned(self, document):
        """Whether somebody asked for something: without that nothing can be too many or extra."""
        return any(
            move.product_uom_qty
            for move in self._all_moves(document)
            if move.state != "cancel"
        )

    @api.model
    def _is_open(self, document):
        if document._name == "stock.location":
            return True
        return any(
            part.state not in ("done", "cancel") for part in self._parts(document)
        )

    @api.model
    def _signature(self, document):
        """Changes when anybody changes something on the document."""
        self.env.flush_all()
        if document._name == "stock.location":
            query = SQL(
                "SELECT count(*), max(write_date), sum(quantity), sum(inventory_quantity) FROM stock_quant WHERE location_id = %s",
                document.id,
            )
            self.env.cr.execute(query)
            # Not the sums themselves: a count can be blind.
            seen = "|".join(str(value) for value in self.env.cr.fetchone())
            return hmac(self.env(su=True), "pan_barcode.sig", seen)
        moves = tuple(self._all_moves(document).ids) or (0,)
        parts = self._parts(document)
        self.env.cr.execute(
            SQL(
                """SELECT (SELECT concat_ws(',', count(*), max(write_date), sum(quantity), count(*) FILTER (WHERE picked))
                             FROM stock_move_line WHERE move_id IN %(moves)s),
                          (SELECT concat_ws(',', count(*), max(write_date), sum(product_uom_qty)) FROM stock_move WHERE id IN %(moves)s),
                          (SELECT string_agg(id || state, ',' ORDER BY id) FROM %(table)s WHERE id IN %(parts)s)""",
                moves=moves,
                table=SQL.identifier(parts._table),
                parts=tuple(parts.ids) or (0,),
            )
        )
        return "|".join(str(value) for value in self.env.cr.fetchone())

    # -- small things the other files share ----------------------------------------------------

    @api.model
    def _within(self, location, parent):
        return bool(location and parent) and location.parent_path.startswith(
            parent.parent_path
        )

    @api.model
    def _tracked(self, product, picking_type):
        """Whether a lot is needed. An operation type can do without them altogether."""
        if (
            picking_type
            and not picking_type.use_create_lots
            and not picking_type.use_existing_lots
        ):
            return False
        return product.tracking != "none"

    @api.model
    def _readable(self, model, res_id):
        """One record the device named, if there is one and the user may see it."""
        if not res_id:
            return self.env[model]
        known = isinstance(res_id, int) and self.env[model].browse(res_id).exists()
        record = known or self.env[model]
        if not record or not record.has_access("read"):
            raise Refused("gone", _("Something of this scan does not exist any more."))
        return record

    @api.model
    def _quantity(self, value):
        """A quantity the device named: a number, and not one that nobody can scan."""
        try:
            number = float(value or 0)
        except (TypeError, ValueError):
            number = math.nan
        if not abs(number) < 1e9:
            raise Refused("quantity", _("%s is not a quantity.", value))
        return number

    @api.model
    def _uom(self, product, uom_id):
        """A unit this product is counted in."""
        uom = self._readable("uom.uom", uom_id) or product.uom_id
        if not uom._has_common_reference(product.uom_id):
            raise Refused(
                "unit",
                _(
                    "%(product)s is not counted in %(unit)s.",
                    product=product.display_name,
                    unit=uom.name,
                ),
            )
        return uom
