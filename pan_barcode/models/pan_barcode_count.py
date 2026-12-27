# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import _, api, models
from odoo.exceptions import UserError, ValidationError
from odoo.tools import float_compare

from .pan_barcode import Refused
from .pan_barcode_validate import Ask


class PanBarcode(models.AbstractModel):
    """Counting a location: Odoo's own inventory adjustment. A count is kept on the quant and
    changes the stock when it is applied."""

    _inherit = "pan.barcode"

    @api.model
    def _apply_count(self, location, kind, scan):
        if kind == "undo":
            return self._undo_count(location, scan)
        if kind not in ("add", "set"):
            raise UserError(_("Unknown scan."))
        piece = self._counted_piece(location, scan)
        product, lot, uom = (
            piece["product_id"],
            piece["lot_id"],
            piece["product_uom_id"],
        )
        base = self._to_base(uom, self._quantity(scan.get("qty")), product)
        quant = self._quant(location, piece)
        self._check_counted(piece, location, base, scan)
        now = quant.inventory_quantity if quant.inventory_quantity_set else 0
        expected = self._count_seen(quant, scan)
        if kind == "set":
            self._check_before(product, now, scan)
            total = base
        else:
            total = now + base
            if quant.inventory_quantity_set and product.uom_id.compare(
                quant.inventory_quantity - quant.inventory_diff_quantity, expected
            ):
                raise Refused(
                    "outdated",
                    _(
                        "Somebody moved %s after you counted it. Count it again.",
                        product.display_name,
                    ),
                )
        if product.tracking == "serial" and product.uom_id.compare(total, 1) > 0:
            raise Refused("serial", _("%s was already scanned.", lot.name))
        self._write_count(quant, location, piece, total, expected)
        if kind == "set":
            # A typed total has every scan before it in it.
            quant = quant or self._quant(location, piece)
            return product, [], self._forget(location, quant)
        booked = {
            "product": product.id,
            "lot_name": lot.name or "",
            "package": piece["package_id"].id,
            "owner": piece["owner_id"].id,
            "qty": base,
        }
        return product, [booked], {}

    @api.model
    def _forget(self, location, quants):
        """These counts are typed over, applied or cleared: no scan can take a piece of them back."""
        names = ("product_id", "package_id", "owner_id")
        gone = {(*(q[name].id for name in names), q.lot_id.name or "") for q in quants}

        def change(_scan, _at, values):
            piece = (values["product"], values["package"], values["owner"])
            return {"qty": 0} if (*piece, values["lot_name"]) in gone else None

        return self._follow(location, change)

    @api.model
    def _counted_piece(self, location, scan):
        product = self._readable("product.product", scan.get("product"))
        if not product.is_storable:
            raise Refused(
                "unknown",
                _(
                    "There is no stock kept of %s.",
                    product.display_name or _("this product"),
                ),
            )
        lot, lot_name = self._lot(location, product, scan, False)
        package = self._readable("stock.package", scan.get("package"))
        if product.tracking != "none" and not lot and not lot_name:
            raise Refused(
                "lot", _("Scan the lot or serial number of %s.", product.display_name)
            )
        if package.location_id and package.location_id != location:
            self._is_elsewhere(package, package.location_id)
        if lot_name:
            company = location.company_id or self.env.company
            lot = self.env["stock.lot"].create(
                {"name": lot_name, "product_id": product.id, "company_id": company.id}
            )
        return {
            "product_id": product,
            "lot_id": lot,
            "package_id": package,
            "owner_id": self._readable("res.partner", scan.get("owner")),
            "product_uom_id": self._uom(product, scan.get("uom")),
        }

    @api.model
    def _check_counted(self, piece, location, base, scan):
        product, lot = piece["product_id"], piece["lot_id"]
        if product.uom_id.compare(base, 0) < 0:
            raise Refused("zero", _("A quantity cannot be negative."))
        if product.uom_id.is_zero(base) and scan.get("kind") == "add":
            raise Refused("zero", _("A quantity of 0 was not booked."))
        place = base and self._beside(piece, location)
        if base and not place and "serial" not in (scan.get("yes") or []):
            place = self._elsewhere(lot, location).get(lot.id)
        if place:
            raise Refused(
                "serial",
                _("%(serial)s is in %(location)s.", serial=lot.name, location=place),
            )

    @api.model
    def _beside(self, piece, location):
        """Where on this location Odoo has this serial number, when that is not in this package or
        of this owner. Odoo does not take it twice on one location: no yes helps."""
        lot = piece["lot_id"]
        if lot.product_id.tracking != "serial":
            return False
        quants = self.env["stock.quant"].search(
            [("lot_id", "=", lot.id), ("location_id", "=", location.id)]
        )
        for quant in quants:
            there = (
                quant.inventory_quantity
                if quant.inventory_quantity_set
                else quant.quantity
            )
            is_it = all(
                quant[name] == piece[name] for name in ("package_id", "owner_id")
            )
            if there > 0 and not is_it:
                return (quant.package_id or location).display_name
        return False

    @api.model
    def _elsewhere(self, lots, location):
        """Serial numbers that Odoo has in another place than this one: {lot: place}."""
        serials = lots.filtered(lambda lot: lot.product_id.tracking == "serial")
        quants = self.env["stock.quant"].search(
            [
                ("lot_id", "in", serials.ids),
                ("quantity", ">", 0),
                ("location_id", "!=", location.id),
                ("location_id.usage", "in", ("internal", "transit")),
            ]
        )
        return {quant.lot_id.id: quant.location_id.display_name for quant in quants}

    @api.model
    def _check_before(self, product, now, scan):
        digits = self.env["decimal.precision"].precision_get("Product Unit")
        if float_compare(
            now, self._quantity(scan.get("base")), precision_digits=digits
        ):
            raise Refused(
                "changed",
                _(
                    "Somebody else counted %(product)s: %(now)s. Your quantity was not saved.",
                    product=product.display_name,
                    now=f"{now:g}",
                ),
            )

    @api.model
    def _undo_count(self, location, scan):
        """Take back what these scans counted. Nothing left is not a count of 0."""
        products, moved = self.env["product.product"], {}
        scans = self._scans(location, scan)
        if not scans or len(scans) < len(set(scan["of"])):
            raise Refused(
                "gone", _("Nothing to undo. Change the quantity on the line.")
            )
        self._check_there(scans)
        for earlier in scans:
            for values in earlier.booked or []:
                piece = self._counted_piece(location, values)
                product, quant = piece["product_id"], self._quant(location, piece)
                now = quant.inventory_quantity if quant.inventory_quantity_set else 0
                total = product.uom_id.round(now - values["qty"])
                if total < 0:
                    raise Refused(
                        "changed",
                        _(
                            "There is less of %s on the line than you take off.",
                            product.display_name,
                        ),
                    )
                if total:
                    basis = quant.inventory_quantity - quant.inventory_diff_quantity
                    self._write_count(quant, location, piece, total, basis)
                else:
                    self._uncount(quant)
                products |= product
            earlier.booked = []
            moved[earlier.uid] = []
        return products, [], moved

    @api.model
    def _quant(self, location, piece):
        lot = piece["lot_id"]
        return (
            self.env["stock.quant"]
            ._gather(
                piece["product_id"],
                location,
                lot_id=lot,
                package_id=piece["package_id"],
                owner_id=piece["owner_id"],
                strict=True,
            )
            .filtered(lambda quant: quant.lot_id == lot)[:1]
        )

    @api.model
    def _write_count(self, quant, location, piece, qty, expected):
        """The count, against what was there when it was counted. When that is not what Odoo has now,
        the quant is outdated in Odoo's own terms, and that is asked before anything is applied."""
        if quant:
            quant = quant.with_context(inventory_mode=True)
            # Odoo says who counted where it said who had to: the request has to come back when
            # this count is taken back.
            assigned = (
                quant.pan_barcode_assigned_id
                if quant.inventory_quantity_set
                else quant.user_id
            )
            quant.write({"inventory_quantity": qty, "user_id": self.env.uid})
            quant.pan_barcode_assigned_id = assigned
        else:
            names = ("product_id", "lot_id", "package_id", "owner_id")
            quant = (
                self.env["stock.quant"]
                .with_context(inventory_mode=True)
                .create(
                    {
                        **{name: piece[name].id for name in names},
                        "location_id": location.id,
                        "inventory_quantity": qty,
                    }
                )
            )
            # Odoo dates it today. Nobody requested it.
            quant.inventory_date = location._get_next_inventory_date()
        if piece["product_id"].uom_id.compare(quant.quantity, expected):
            quant.inventory_diff_quantity = qty - expected

    @api.model
    def _uncount(self, quants):
        """Not counted after all: who was asked to count it still is."""
        quants = quants.with_context(inventory_mode=True)
        assigned = [(quant, quant.pan_barcode_assigned_id) for quant in quants]
        quants.action_clear_inventory_quantity()
        for quant, user in assigned:
            if user:
                quant.user_id = user

    # -- applying ------------------------------------------------------------------------------

    @api.model
    def apply_count(self, res_id, answers=None, requested=False):
        """Make the stock what was counted. `answers`: `rest`, "zero" or "keep", for products that
        should be there and were not counted; `moved`, "keep" or "again", for what somebody moved
        after it was counted; `sig` as in `validate`. `requested`: the screen shows only what was
        requested, so only that can be missing."""
        self._check_user()
        # An answer about a few products is not one about the whole location.
        scope = "requested|" if requested else "all|"
        answers = answers or {}
        try:
            location = self._document("stock.location", res_id, lock=True)
            if answers.get("sig") not in (None, scope + self._signature(location)):
                answers = {}
            with self.env.cr.savepoint():
                return self._apply_stock(location, answers, requested)
        except Refused as refused:
            return {"refused": refused.code, "message": refused.message}
        except Ask as ask:
            return {**ask.data, "sig": scope + self._signature(location)}
        except (UserError, ValidationError) as error:
            return {"refused": "error", "message": str(error)}

    @api.model
    def _apply_stock(self, location, answers, requested):
        quants = self._quants(location, None).with_context(inventory_mode=True)
        counted = quants.filtered("inventory_quantity_set")
        if not counted:
            raise Refused("nothing", _("Nothing was counted here."))
        rest = quants - counted
        if requested:
            rest = self._count_only(rest, self._is_requested())
        if rest and answers.get("rest") not in ("zero", "keep"):
            raise Ask("rest", names=self._names(rest))
        if outdated := counted.filtered("is_outdated"):
            if answers.get("moved") == "again":
                self._forget(location, outdated)
                self._uncount(outdated)
                return {"again": outdated.product_id.ids}
            if answers.get("moved") != "keep":
                raise Ask("moved", names=self._names(outdated))
        if rest and answers["rest"] == "zero":
            rest.write({"inventory_quantity": 0, "user_id": self.env.uid})
            counted |= rest
        # Odoo's own Keep Counted Quantity. Its wizard is only for managers, applying is not.
        for quant in outdated:
            quant.inventory_diff_quantity = quant.inventory_quantity - quant.quantity
        counted.invalidate_recordset(["is_outdated"])
        self._forget(location, counted)
        counted.action_apply_inventory()
        return {"done": True, "count": len(counted)}

    @api.model
    def _names(self, quants):
        """Products to ask about. In a blind count the quantity that Odoo expects stays hidden."""
        hidden = self._count_hidden(quants)
        return [
            " ".join(
                filter(
                    None,
                    [
                        quant.product_id.display_name,
                        quant.lot_id.name,
                        ""
                        if quant in hidden
                        else f"({quant.quantity:g} {quant.product_id.uom_id.name})",
                    ],
                )
            )
            for quant in quants[:20]
        ]

    @api.model
    def clear_count(self, res_id, sure=False):
        """Start over: forget what was counted here. What a colleague counted only when that was
        asked (`sure`)."""
        self._check_user()
        try:
            location = self._document("stock.location", res_id, lock=True)
        except Refused as refused:
            return {"refused": refused.code, "message": refused.message}
        quants = (
            self._quants(location, None)
            .filtered("inventory_quantity_set")
            .with_context(inventory_mode=True)
        )
        others = quants.filtered(lambda quant: quant.user_id != self.env.user)
        if others and not sure:
            return {
                "ask": "others",
                "names": [
                    f"{quant.user_id.name or ''}: {quant.product_id.display_name}"
                    for quant in others[:20]
                ],
            }
        self._forget(location, quants)
        self._uncount(quants)
        return self._payload(location)
