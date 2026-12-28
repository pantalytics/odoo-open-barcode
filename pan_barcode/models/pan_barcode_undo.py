# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import _, api, models

from .pan_barcode import Refused


class PanBarcode(models.AbstractModel):
    """Taking a scan back: what that scan booked, wherever it is on the document now. A scan that
    was refused booked nothing, so taking it back takes nothing, also not a colleague's."""

    _inherit = "pan.barcode"

    @api.model
    def _undo(self, document, scan):
        products, moved = self.env["product.product"], {}
        scans = self._scans(document, scan)
        if not scans or len(scans) < len(set(scan["of"])):
            raise Refused(
                "gone", _("Nothing to undo. Change the quantity on the line.")
            )
        self._check_there(scans)
        for earlier in scans:
            for values in earlier.booked or []:
                piece = self._from_values(values)
                self._remove(document, piece, piece["product_uom_id"], values["qty"])
                products |= piece["product_id"]
            if earlier.booked and (earlier.values or {}).get("kind") == "take":
                self._whole_again(document, earlier.booked)
            earlier.booked = []
            moved[earlier.uid] = []
        return products, [], moved

    @api.model
    def _remove(self, document, piece, uom, qty):
        """What is taken off waits again where it was taken, as far as it was asked. Not with Odoo's
        Check Availability: that puts it on a line that is picked."""
        portions, missing = self._portions(document, piece, uom, qty)
        if missing:
            raise Refused(
                "changed",
                _(
                    "There is less of %s on the line than you take off.",
                    piece["product_id"].display_name,
                ),
            )
        for line, part in portions:
            move, unit = line.move_id, line.product_uom_id
            back = {
                name: line[name]
                for name in ("lot_id", "package_id", "owner_id", "location_id")
            }
            if piece.get("box"):
                # It waits for the box that was planned, also when it went in another one.
                back["result_package_id"] = piece["box"]
            dest = (
                move.location_dest_id
                if line.pan_barcode_placed
                else line.location_dest_id
            )
            if unit.compare(line.quantity, part) <= 0:
                line.unlink()
            else:
                line.quantity -= part
            self._wait_again(
                move, back, dest, self._to_base(unit, part, move.product_id)
            )

    @api.model
    def _whole_again(self, document, booked):
        """A package that waits complete again, waits as a package, as Odoo reserved it."""
        packages = self.env["stock.package"].browse(
            {values["package"] for values in booked}
        )
        lines = self._open_moves(document).move_line_ids
        for package in packages:
            own = lines.filtered(lambda line: line.package_id == package)

            def content(records, field):
                total = {}
                for record in records:
                    key = (record.product_id, record.lot_id, record.owner_id)
                    total[key] = total.get(key, 0) + record[field]
                return total

            if (
                own
                and len(own.picking_id) == 1
                and not any(own.mapped("picked"))
                and content(own, "quantity_product_uom")
                == content(package.quant_ids, "quantity")
            ):
                own.write({"result_package_id": package.id, "is_entire_pack": True})
        lines.filtered(
            lambda line: line.package_id in packages and not line.picked
        ).result_package_id._apply_package_dest_for_entire_packs()

    @api.model
    def _wait_again(self, move, back, dest, base):
        product = move.product_id
        base = min(
            base,
            move.product_qty - sum(move.move_line_ids.mapped("quantity_product_uom")),
        )
        if product.uom_id.compare(base, 0) <= 0:
            return
        if move._should_bypass_reservation():
            back["lot_id"] = self.env["stock.lot"]
        waiting = move.move_line_ids.filtered(
            lambda line: (
                not line.picked
                and all(line[name] == value for name, value in back.items())
            )
        )[:1]
        if waiting:
            self._count_in(waiting, product.uom_id, waiting.quantity_product_uom + base)
            return
        self.env["stock.move.line"].create(
            {
                **{name: value.id for name, value in back.items()},
                "product_id": product.id,
                "product_uom_id": product.uom_id.id,
                "quantity": base,
                "picked": False,
                "location_dest_id": dest.id,
                "move_id": move.id,
                "picking_id": move.picking_id.id,
            }
        )
