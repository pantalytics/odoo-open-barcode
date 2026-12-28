# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import _, api, models

from .pan_barcode import Refused
from .pan_barcode_book import SAME


class PanBarcode(models.AbstractModel):
    """Where scanned pieces go: a location, a package. And whole packages in one scan."""

    _inherit = "pan.barcode"

    @api.model
    def _chosen(self, document, scans, skip=lambda values: False):
        """The lines that are exactly what these scans booked, split off when a line has more,
        because the rest can be a colleague's. By scan and place in its `booked`: the lines."""
        self._check_there(scans)
        groups, chosen = {}, self.env["stock.move.line"]
        for scan in scans:
            for at, values in enumerate(scan.booked or []):
                if skip(values):
                    continue
                piece = self._from_values(values)
                group = groups.setdefault(
                    (self._key(piece), values["uom"]), [piece, 0, []]
                )
                group[1] += values["qty"]
                group[2].append((scan, at))
        found = {}
        for piece, qty, refs in groups.values():
            uom = piece["product_uom_id"]
            portions, missing = self._portions(document, piece, uom, qty, chosen)
            if missing:
                raise Refused(
                    "changed",
                    _(
                        "Somebody else changed %s. Scan it again.",
                        piece["product_id"].display_name,
                    ),
                )
            lines = self.env["stock.move.line"]
            for line, part in portions:
                lines |= self._split(line, part)
            chosen |= lines
            found |= dict.fromkeys(refs, lines)
        if not chosen:
            raise Refused("empty", _("Nothing was scanned to put there."))
        if used := chosen - self._to_put(document, chosen):
            raise Refused(
                "location",
                _(
                    "%(product)s goes to %(location)s.",
                    product=used[:1].product_id.display_name,
                    location=used[:1].location_dest_id.display_name,
                ),
            )
        return chosen, found

    @api.model
    def _to_put(self, document, lines):
        """The lines that can get another location or a package."""
        return lines

    @api.model
    def _split(self, line, qty):
        if line.product_uom_id.compare(qty, line.quantity) >= 0:
            return line
        vals = {name: line[name].id for name in (*SAME, "product_id", "product_uom_id")}
        line.quantity -= qty
        return self.env["stock.move.line"].create(
            {
                **vals,
                "lot_id": line.lot_id.id,
                "lot_name": line.lot_name,
                "quantity": qty,
                "picked": True,
                "pan_barcode_placed": line.pan_barcode_placed,
                "move_id": line.move_id.id,
                "picking_id": line.picking_id.id,
            }
        )

    @api.model
    def _join(self, lines):
        """Two lines that became the same are one again."""
        for line in lines:
            piece = {
                name: line[name] for name in (*SAME, "product_id", "lot_id", "lot_name")
            }
            twin = (line.move_id.move_line_ids - line).filtered(
                lambda other: (
                    other.picked
                    and other.product_uom_id == line.product_uom_id
                    and other.pan_barcode_placed == line.pan_barcode_placed
                    and self._same(other, piece)
                )
            )[:1]
            if twin:
                qty = line.quantity
                line.unlink()
                twin.quantity += qty

    @api.model
    def _follow(self, document, change):
        """Keep with every scan on the document, of anybody, where its pieces are now. `change`
        gives the new values of a piece, or nothing; without a quantity it is not of that scan any
        more. Returns the new pieces of this user's scans, by number."""
        scans = (
            self.env["pan.barcode.scan"]
            .sudo()
            .search([("res_model", "=", document._name), ("res_id", "=", document.id)])
        )
        moved = {}
        for scan in scans:
            booked = [
                {**values, **(change(scan, at, values) or {})}
                for at, values in enumerate(scan.booked or [])
            ]
            booked = [values for values in booked if values["qty"]]
            if booked != (scan.booked or []):
                scan.booked = booked
                if scan.user_id == self.env.user:
                    moved[scan.uid] = booked
        return moved

    @api.model
    def _check_there(self, scans):
        """Somebody typed another quantity over what these scans booked: they are nobody's now."""
        if any(not scan.booked for scan in scans if (scan.result or {}).get("ok")):
            raise Refused(
                "changed", _("Somebody else changed this. Look again before you go on.")
            )

    @api.model
    def _place(self, document, scan):
        dest = self._readable("stock.location", scan.get("dest"))
        self._check_destination(dest, self._destination(document))
        lines, found = self._chosen(document, self._scans(document, scan))
        # A package goes to one place, with everything in it.
        packages = lines.result_package_id.outermost_package_id
        taken = self._open_moves(document).move_line_ids.filtered("picked")
        inside = self.env["stock.package"]
        if packages:
            for package in packages - taken.package_id.outermost_package_id:
                self._check_place(package, dest)
            whole = taken.filtered(
                lambda line: line.result_package_id.outermost_package_id in packages
            )
            inside = whole.result_package_id
            lines |= whole
        products = lines.product_id
        lines.write({"location_dest_id": dest.id, "pan_barcode_placed": True})
        moved = self._follow(
            document,
            lambda scan, at, values: (
                {"dest": dest.id, "placed": True}
                if (scan, at) in found or values["result"] in inside.ids
                else None
            ),
        )
        self._join(lines)
        return products, [], moved

    @api.model
    def _check_place(self, package, dest):
        """A package that stands somewhere stays there: nothing of it goes to another place."""
        place = package.location_id
        if place.usage in ("internal", "transit") and place != dest:
            self._is_elsewhere(package, place)

    @api.model
    def _pack(self, document, scan):
        """Put scanned pieces in a package, with Odoo's own Put in Pack: one package per transfer."""
        lines, found = self._to_pack(document, scan)
        lines.filtered("result_package_id").result_package_id = False
        if len(lines.location_dest_id) > 1:
            raise Refused(
                "location",
                _(
                    "These go to different locations. Put them in packages per location."
                ),
            )
        products, name = lines.product_id, (scan.get("name") or "").strip()
        package = self._package(document, scan, name)
        if (package or name) and len(lines.picking_id) > 1:
            raise Refused(
                "package",
                _(
                    "These are for different transfers. Put each in a package of its own."
                ),
            )
        # A box that was taken off its pallet is not on it again when more is put in it.
        taken = package and self._open_moves(document).move_line_ids.filtered(
            lambda line: line.picked and line.result_package_id == package
        )
        package_type = self._readable("stock.package.type", scan.get("type"))
        if not (package or package_type or name) and (
            self._picking_type(document).set_package_type
        ):
            raise Refused("package_type", _("Choose a package type."))
        home, settled = self._home_of(document, package)
        if home and home != lines.location_dest_id:
            if any(lines.mapped("pan_barcode_placed")):
                self._is_elsewhere(package, home)
            lines.location_dest_id = home
        if settled:
            lines.pan_barcode_placed = True
        places = {}
        for picking, own in lines.grouped("picking_id").items():
            place = own[:1].location_dest_id
            own.action_put_in_pack(
                package_id=package.id,
                package_type_id=package_type.id,
                package_name=name if not package else False,
            )
            # Odoo's put away may choose another place than the one that was scanned.
            if not home and not any(own.mapped("pan_barcode_placed")):
                place = own[:1].location_dest_id
            own.location_dest_id = place
            places[picking.id] = {
                "result": own.result_package_id.id,
                "dest": place.id,
                **({"placed": True} if settled else {}),
            }
        if package and not taken:
            self._keep_containers(package)
        moved = self._follow(
            document,
            lambda scan, at, values: (
                places.get(values["picking"])
                if (
                    (scan, at) in found
                    if found
                    else not values["result"] and values["product"] in products.ids
                )
                else None
            ),
        )
        self._join(lines)
        return products, [], moved

    @api.model
    def _to_pack(self, document, scan):
        """The pieces of the scans it names. Or everything that is loose (`loose`: per product what
        the screen showed), when nothing new was scanned."""
        if scan.get("loose") is None:
            return self._chosen(
                document,
                self._scans(document, scan),
                # In the box that was planned: another one can still be scanned.
                skip=lambda values: (
                    values["result"] and values["result"] != values.get("box")
                ),
            )
        lines = self._to_put(
            document,
            self._open_moves(document).move_line_ids.filtered(
                lambda line: (
                    line.picked and line.quantity and not line.result_package_id
                )
            ),
        )
        seen = {int(product): qty for product, qty in scan["loose"].items()}
        for product in lines.product_id | self.env["product.product"].browse(seen):
            now = sum(
                lines.filtered(lambda line: line.product_id == product).mapped(
                    "quantity_product_uom"
                )
            )
            if product.uom_id.compare(now, seen.get(product.id, 0)):
                raise Refused(
                    "changed",
                    _(
                        "Somebody else changed %s. Look again before you pack.",
                        product.display_name,
                    ),
                )
        if not lines:
            raise Refused("empty", _("Nothing was scanned to put there."))
        return lines, {}

    @api.model
    def _home_of(self, document, package):
        """Where a package goes or is already: what is added goes there too. And whether that was
        said, or still has to be scanned."""
        outer = package.outermost_package_id
        inside = self._open_moves(document).move_line_ids.filtered(
            lambda line: (
                line.picked
                and package
                and line.result_package_id.outermost_package_id == outer
            )
        )
        if inside:
            return inside[:1].location_dest_id, any(inside.mapped("pan_barcode_placed"))
        place = package.location_id
        stands = place.usage in ("internal", "transit")
        return place if stands else place.browse(), stands

    @api.model
    def _is_elsewhere(self, package, place):
        raise Refused(
            "package",
            _(
                "%(package)s is in %(location)s.",
                package=package.name,
                location=place.display_name,
            ),
        )

    @api.model
    def _keep_containers(self, package):
        """A package in another one stays in it: Odoo takes it out when it is on a transfer."""
        while package.parent_package_id and not package.package_dest_id:
            package.package_dest_id = package.parent_package_id
            package = package.parent_package_id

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
            self._is_elsewhere(package, place)
        return package

    # -- whole packages ------------------------------------------------------------------------

    @api.model
    def _take_package(self, document, scan):
        """A whole package: everything in it, packages in it included, and it stays whole."""
        package = self._readable("stock.package", scan.get("package"))
        source = self._source(document)
        quants = self.env["stock.quant"].search(
            [("package_id", "child_of", package.ids), ("quantity", ">", 0)]
        )
        if not quants:
            raise Refused("package", _("%s is empty.", package.name))
        for quant in quants:
            if not self._within(quant.location_id, source):
                self._is_elsewhere(package, quant.location_id)
        picked = self._open_moves(document).move_line_ids.filtered("picked")
        if picked.package_id & quants.package_id:
            raise Refused("package", _("%s was already scanned.", package.name))
        # What was put in it stays where it stands: it cannot go along any more.
        inside = self.env["stock.package"].search([("id", "child_of", package.ids)])
        if self._stays_whole(document) and picked.result_package_id & inside:
            raise Refused(
                "package",
                _("Products were put in %s. Undo that to move it.", package.name),
            )
        self._check_contents(document, package, quants, scan)
        whole = self._stays_whole(document)
        booked = []
        for quant in quants:
            booked += self._add(
                document,
                {
                    "product": quant.product_id.id,
                    "qty": quant.quantity,
                    "lot": quant.lot_id.id,
                    "package": quant.package_id.id,
                    "result": whole and quant.package_id.id,
                    "location": quant.location_id.id,
                    "dest": scan.get("dest"),
                    "placed": scan.get("placed"),
                    "owner": quant.owner_id.id,
                    "picking": scan.get("picking"),
                    "yes": scan.get("yes"),
                    "here": scan.get("here"),
                },
            )[1]
        if not whole:
            return quants.product_id, booked, {}
        # What is on a pallet stays on it. A box that is taken off a pallet goes without it, also when
        # Odoo reserved the pallet as a whole.
        package.package_dest_id = False
        for inner in (
            self.env["stock.package"].search([("id", "child_of", package.ids)])
            - package
        ):
            inner.package_dest_id = inner.parent_package_id
        return quants.product_id, booked, {}

    @api.model
    def _stays_whole(self, document):
        """Whether a package that is taken goes along as a package."""
        return True

    @api.model
    def _check_contents(self, document, package, quants, scan):
        """The device says how much it saw in it (`seen`, per product)."""
        seen = scan.get("seen")
        if seen is None:
            return
        known = self.env["product.product"].browse(int(product) for product in seen)
        for product in quants.product_id | known.exists():
            there = sum(
                quants.filtered(lambda quant: quant.product_id == product).mapped(
                    "quantity"
                )
            )
            if product.uom_id.compare(there, seen.get(str(product.id)) or 0):
                raise Refused(
                    "changed",
                    _(
                        "%(package)s has %(there)s %(unit)s of %(product)s now. Scan it again.",
                        package=package.name,
                        there=f"{there:g}",
                        unit=product.uom_id.name,
                        product=product.display_name,
                    ),
                )
