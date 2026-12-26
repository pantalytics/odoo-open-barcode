# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import _, api, models
from odoo.tools import float_compare

from .pan_barcode import Refused
from .pan_barcode_save import SAME


class PanBarcode(models.AbstractModel):
    """Where scanned pieces go: a location, a package. And whole packages in one scan."""

    _inherit = "pan.barcode"

    @api.model
    def _chosen(self, document, scan):
        """The scanned pieces a location or package is for: exactly those the device names, split
        off when a line has more, because the rest can be a colleague's."""
        chosen = self.env["stock.move.line"]
        digits = self.env["decimal.precision"].precision_get("Product Unit")
        for item in scan.get("items") or []:
            piece, left = self._piece(document, item), float(item.get("qty") or 0)
            for line in self._matching(document, piece) - chosen:
                if float_compare(left, 0, precision_digits=digits) <= 0:
                    break
                part = min(left, line.quantity)
                chosen |= self._split(line, part, digits)
                left -= part
            if float_compare(left, 0, precision_digits=digits) > 0:
                raise Refused(
                    "changed",
                    _(
                        "Somebody else changed %s. Scan it again.",
                        piece["product_id"].display_name,
                    ),
                )
        if not chosen:
            raise Refused("empty", _("Nothing was scanned to put there."))
        return chosen

    @api.model
    def _split(self, line, qty, digits):
        if float_compare(qty, line.quantity, precision_digits=digits) >= 0:
            return line
        vals = {
            name: line[name].id
            if isinstance(line[name], models.BaseModel)
            else line[name]
            for name in SAME
        }
        line.quantity -= qty
        return self.env["stock.move.line"].create(
            {
                **vals,
                "quantity": qty,
                "picked": True,
                "move_id": line.move_id.id,
                "picking_id": line.picking_id.id,
            }
        )

    @api.model
    def _join(self, lines):
        """Two lines that became the same are one again."""
        for line in lines:
            piece = {name: line[name] for name in SAME}
            twin = (line.move_id.move_line_ids - line).filtered(
                lambda other: other.picked and self._same(other, piece)
            )[:1]
            if twin and twin.exists():
                qty = line.quantity
                line.unlink()
                twin.quantity += qty

    @api.model
    def _place(self, document, scan):
        dest = self._readable("stock.location", scan.get("dest"))
        self._check_destination(document, dest)
        lines = self._chosen(document, scan)
        # A package goes to one place, with everything in it.
        if packages := lines.result_package_id:
            lines |= self._open_moves(document).move_line_ids.filtered(
                lambda line: line.picked and line.result_package_id in packages
            )
        products = lines.product_id
        lines.write({"location_dest_id": dest.id, "pan_barcode_placed": True})
        self._join(lines)
        return products

    @api.model
    def _pack(self, document, scan):
        """Put scanned pieces in a package, with Odoo's own Put in Pack: one package per transfer."""
        lines = self._chosen(document, scan)
        if len(lines.location_dest_id) > 1:
            raise Refused(
                "location",
                _(
                    "These go to different locations. Put them in packages per location."
                ),
            )
        products, name = lines.product_id, (scan.get("name") or "").strip()
        package = self._package(document, scan, name)
        package_type = self._readable("stock.package.type", scan.get("type"))
        picking_type = self._picking_type(document)
        if (
            not package
            and not package_type
            and not name
            and picking_type.set_package_type
        ):
            raise Refused("package_type", _("Choose a package type."))
        for picking in lines.picking_id:
            own = lines.filtered(lambda line: line.picking_id == picking)
            places = {
                line.id: line.location_dest_id
                for line in own
                if line.pan_barcode_placed
            }
            own.action_put_in_pack(
                package_id=package.id,
                package_type_id=package_type.id,
                package_name=name if not package else False,
            )
            # Odoo's put away may choose another place for the package than the one that was scanned.
            for line in own:
                if line.id in places and line.location_dest_id != places[line.id]:
                    line.location_dest_id = places[line.id]
        self._join(lines)
        return products

    @api.model
    def _package(self, document, scan, name):
        """The package to put things in: one that is empty, on this document, or already there."""
        package = self._readable("stock.package", scan.get("package"))
        if not package and name:
            company = document.company_id or self.env.company
            package = self.env["stock.package"].search(
                [("name", "=", name), ("company_id", "in", (False, company.id))],
                limit=1,
            )
        place = package.location_id
        if place and not (
            place.usage in ("internal", "transit")
            and self._within(place, self._destination(document))
        ):
            raise Refused(
                "package",
                _(
                    "%(package)s is in %(location)s.",
                    package=package.name,
                    location=package.location_id.display_name,
                ),
            )
        return package

    @api.model
    def _take_package(self, document, scan):
        """A whole package: everything in it, and it stays whole."""
        package = self._readable("stock.package", scan.get("package"))
        source = self._source(document)
        quants = self.env["stock.quant"].search(
            [("package_id", "child_of", package.ids), ("quantity", ">", 0)]
        )
        if not quants:
            raise Refused("package", _("%s is empty.", package.name))
        if any(not self._within(quant.location_id, source) for quant in quants):
            raise Refused(
                "package",
                _(
                    "%(package)s is in %(location)s.",
                    package=package.name,
                    location=quants[:1].location_id.display_name,
                ),
            )
        if self._open_moves(document).move_line_ids.filtered(
            lambda line: line.picked and line.package_id in quants.package_id
        ):
            raise Refused("package", _("%s was already scanned.", package.name))
        for quant in quants:
            self._add(
                document,
                {
                    "product": quant.product_id.id,
                    "qty": quant.quantity,
                    "lot": quant.lot_id.id,
                    "package": quant.package_id.id,
                    "result": quant.package_id.id,
                    "location": quant.location_id.id,
                    "dest": scan.get("dest"),
                    "owner": quant.owner_id.id,
                    "picking": scan.get("picking"),
                    "extra": scan.get("extra"),
                    "over": scan.get("over"),
                },
            )
        return quants.product_id
