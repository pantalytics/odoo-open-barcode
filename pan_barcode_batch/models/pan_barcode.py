# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import _, api, models
from odoo.addons.pan_barcode.models.pan_barcode import Refused
from odoo.addons.pan_barcode.models.pan_barcode_validate import Ask
from odoo.fields import Domain

BATCH = "stock.picking.batch"


class PanBarcode(models.AbstractModel):
    """A batch or a wave is one document: the lines of all its transfers together."""

    _inherit = "pan.barcode"

    @api.model
    def _document_models(self):
        return [*super()._document_models(), BATCH]

    @api.model
    def _lock(self, document):
        super()._lock(document)
        if document._name == BATCH:
            # Somebody can have one of its transfers open by itself.
            for picking in document.picking_ids.sorted("id"):
                super()._lock(picking)

    @api.model
    def _pickings(self, document):
        if document._name != BATCH:
            return super()._pickings(document)
        return document.picking_ids.filtered(
            lambda picking: picking.state != "cancel"
        ).sorted("id")

    @api.model
    def _source(self, document):
        places = self._pickings(document).location_id
        if document._name != BATCH or len(places) == 1:
            return super()._source(document)
        return document.picking_type_id.default_location_src_id

    @api.model
    def _destination(self, document):
        places = self._pickings(document).location_dest_id
        if document._name != BATCH or len(places) == 1:
            return super()._destination(document)
        return document.picking_type_id.default_location_dest_id

    @api.model
    def _is_done(self, document):
        return (
            document.state == "done"
            if document._name == BATCH
            else super()._is_done(document)
        )

    @api.model
    def _is_open(self, document):
        if document._name == BATCH and document.state in ("done", "cancel"):
            return False
        return super()._is_open(document)

    @api.model
    def _header(self, document):
        if document._name != BATCH:
            return super()._header(document)
        states = dict(document._fields["state"]._description_selection(self.env))
        return {
            "model": BATCH,
            "id": document.id,
            "name": document.name,
            # Ready, as far as the screen is concerned: a transfer in it can still wait.
            "state": "assigned" if self._is_open(document) else document.state,
            "state_name": states[document.state],
            "open": self._is_open(document),
            "planned": True,
            "code": document.picking_type_id.code,
            "partner": document.description or "",
            "origin": "",
            "location": self._source(document).id,
            "dest": self._destination(document).id,
            "company": document.company_id.id,
            "pickings": [
                {"id": picking.id, "name": picking.name}
                for picking in self._pickings(document)
            ],
        }

    # -- scans ---------------------------------------------------------------------------------

    @api.model
    def _check_asked(self, document, piece, base, yes):
        if document._name == BATCH and not self._moves(document, piece):
            # For which of the transfers would it be?
            raise Refused(
                "extra", _("%s is not on this batch.", piece["product_id"].display_name)
            )
        return super()._check_asked(document, piece, base, yes)

    @api.model
    def _takes_extra(self, document):
        return document._name != BATCH and super()._takes_extra(document)

    @api.model
    def _check_contents(self, document, package, quants, scan):
        """A package is for one transfer, so everything in it has to be asked there."""
        super()._check_contents(document, package, quants, scan)
        if document._name != BATCH:
            return
        picking = self._readable("stock.picking", scan.get("picking"))
        for product in quants.product_id:
            moves = self._open_moves(document).filtered(
                lambda move: move.picking_id == picking and move.product_id == product
            )
            room = sum(moves.mapped("product_qty")) - self._picked(moves)
            inside = sum(
                quants.filtered(lambda quant: quant.product_id == product).mapped(
                    "quantity"
                )
            )
            if product.uom_id.compare(inside, room) > 0:
                raise Refused(
                    "package",
                    _(
                        "%s does not fit one transfer. Scan what is in it.",
                        package.name,
                    ),
                )

    # -- buttons -------------------------------------------------------------------------------

    @api.model
    def _validate(self, document, answers):
        if document._name == BATCH:
            if document.state == "draft":
                document.action_confirm()
            # Odoo asks nothing about a transfer of which nothing was scanned: it leaves the batch.
            lines = self._open_moves(document).move_line_ids
            missing = self._missing(document)
            if (
                any(line.picked for line in lines)
                and missing
                and answers.get("backorder") is None
            ):
                raise Ask("backorder", missing=missing)
        return super()._validate(document, answers)

    @api.model
    def _press_validate(self, document):
        return (
            document.action_done()
            if document._name == BATCH
            else super()._press_validate(document)
        )

    @api.model
    def print_document(self, model, res_id):
        if model == BATCH:
            return self._document(model, res_id).action_print()
        return super().print_document(model, res_id)

    @api.model
    def _prints(self, document):
        prints = super()._prints(document)
        return (
            {"batch": _("Batch"), **prints}
            if document._name == BATCH and prints
            else prints
        )

    @api.model
    def _print(self, document, name):
        if name == "batch":
            return document.action_print()
        return super()._print(document, name)

    @api.model
    def _responsible(self, document):
        """That of the batch, which Odoo puts on its transfers: none of them can have another."""
        if document._name != BATCH:
            return super()._responsible(document)
        others = document.user_id | document.picking_ids.user_id
        return document if others <= self.env.user else document.browse()

    # -- the first screen ----------------------------------------------------------------------

    @api.model
    def _batch_values(self, batches):
        return [
            {
                "model": BATCH,
                "id": batch.id,
                "name": batch.name,
                "partner": batch.description or "",
                "origin": ", ".join(batch.picking_ids[:5].mapped("name")),
                "state": "assigned",
                "state_name": _("Wave") if batch.is_wave else _("Batch"),
                "date": "",
                "lines": len(self._all_moves(batch)),
                "started": any(self._all_lines(batch).mapped("picked")),
                "user": batch.user_id.name or "",
                "type": batch.picking_type_id.name,
            }
            for batch in batches
        ]

    @api.model
    def transfers(self, type_id, offset=0):
        result = super().transfers(type_id, offset)
        if not offset:
            batches = self.env[BATCH].search(
                Domain("picking_type_id", "=", type_id)
                & Domain("state", "=", "in_progress")
            )
            result["batches"] = self._batch_values(batches)
        return result

    @api.model
    def _waiting_with(self, codes, type_id):
        """The batches first, as on the list: by their own name, or that of a transfer in them, or by
        what is in a transfer."""
        cards = super()._waiting_with(codes, type_id)
        open_ones = Domain("picking_type_id", "=", type_id) & Domain(
            "state", "=", "in_progress"
        )
        batches = self.env[BATCH].search(open_ones & Domain("name", "in", codes))
        if not batches:
            pickings = self._waiting_pickings(codes, type_id)
            batches = self.env[BATCH].search(
                open_ones & Domain("picking_ids", "in", pickings.ids)
            )
        return self._batch_values(batches) + cards

    @api.model
    def _scan_document(self, codes):
        batch = self.env[BATCH].search([("name", "in", codes)], limit=1)
        return (
            {"kind": "document", "model": BATCH, "id": batch.id}
            if batch
            else super()._scan_document(codes)
        )
