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
        if kind not in ("add", "set"):
            raise UserError(_("Unknown scan."))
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
        owner = self._readable("res.partner", scan.get("owner"))
        if product.tracking != "none" and not lot and not lot_name:
            raise Refused(
                "lot", _("Scan the lot or serial number of %s.", product.display_name)
            )
        if package.location_id and package.location_id != location:
            raise Refused(
                "package",
                _(
                    "%(package)s is in %(location)s.",
                    package=package.name,
                    location=package.location_id.display_name,
                ),
            )
        if lot_name:
            company = location.company_id or self.env.company
            lot = self.env["stock.lot"].create(
                {"name": lot_name, "product_id": product.id, "company_id": company.id}
            )
        base = self._to_base(
            self._uom(product, scan.get("uom")), float(scan.get("qty") or 0), product
        )
        quant = self._quant(location, product, lot, package, owner)
        now = quant.inventory_quantity if quant.inventory_quantity_set else 0
        if quant.is_outdated and kind == "add" and base > 0:
            raise Refused(
                "outdated",
                _(
                    "Somebody moved %s after you counted it. Count it again.",
                    product.display_name,
                ),
            )
        self._write_count(
            quant,
            location,
            product,
            lot,
            package,
            owner,
            self._counted(product, lot, kind, scan, now, base),
        )
        return product

    @api.model
    def _counted(self, product, lot, kind, scan, now, base):
        """The new count, checked."""
        if kind == "set":
            digits = self.env["decimal.precision"].precision_get("Product Unit")
            if float_compare(
                now, float(scan.get("base") or 0), precision_digits=digits
            ):
                raise Refused(
                    "changed",
                    _(
                        "Somebody else counted %(product)s: %(now)s. Your quantity was not saved.",
                        product=product.display_name,
                        now=f"{now:g}",
                    ),
                )
            total = base
        else:
            total = now + base
        if product.uom_id.compare(total, 0) < 0:
            raise Refused("zero", _("A quantity cannot be negative."))
        if product.tracking == "serial" and product.uom_id.compare(total, 1) > 0:
            raise Refused("serial", _("%s was already scanned.", lot.name))
        return total

    @api.model
    def _quant(self, location, product, lot, package, owner):
        return (
            self.env["stock.quant"]
            ._gather(
                product,
                location,
                lot_id=lot,
                package_id=package,
                owner_id=owner,
                strict=True,
            )
            .filtered(lambda quant: quant.lot_id == lot)[:1]
        )

    @api.model
    def _write_count(self, quant, location, product, lot, package, owner, qty):
        if quant:
            quant.with_context(inventory_mode=True).write(
                {"inventory_quantity": qty, "user_id": self.env.uid}
            )
            return
        self.env["stock.quant"].with_context(inventory_mode=True).create(
            {
                "product_id": product.id,
                "location_id": location.id,
                "lot_id": lot.id,
                "package_id": package.id,
                "owner_id": owner.id,
                "inventory_quantity": qty,
            }
        )

    # -- applying ------------------------------------------------------------------------------

    @api.model
    def apply_count(self, res_id, answers=None):
        """Make the stock what was counted. `answers`: `rest`, "zero" or "keep", for products that
        should be there and were not counted; `moved`, "keep" or "again", for what somebody moved
        after it was counted."""
        answers = answers or {}
        self._check_user()
        try:
            location = self._document("stock.location", res_id, lock=True)
            with self.env.cr.savepoint():
                return self._apply_stock(location, answers)
        except Refused as refused:
            return {"refused": refused.code, "message": refused.message}
        except Ask as ask:
            return ask.data
        except (UserError, ValidationError) as error:
            return {"refused": "error", "message": str(error)}

    @api.model
    def _apply_stock(self, location, answers):
        quants = self._quants(location, None).with_context(inventory_mode=True)
        counted = quants.filtered("inventory_quantity_set")
        if not counted:
            raise Refused("nothing", _("Nothing was counted here."))
        rest = (quants - counted).filtered(lambda quant: quant.quantity)
        if rest and answers.get("rest") not in ("zero", "keep"):
            raise Ask("rest", names=self._names(rest))
        if outdated := counted.filtered("is_outdated"):
            if answers.get("moved") == "again":
                outdated.action_clear_inventory_quantity()
                return {"again": outdated.product_id.ids}
            if answers.get("moved") != "keep":
                raise Ask("moved", names=self._names(outdated))
        if rest and answers["rest"] == "zero":
            rest.write({"inventory_quantity": 0, "user_id": self.env.uid})
            counted |= rest
        if outdated:
            wizard = self.env["stock.inventory.conflict"].create(
                {
                    "quant_ids": [(6, 0, counted.ids)],
                    "quant_to_fix_ids": [(6, 0, outdated.ids)],
                }
            )
            wizard.action_keep_counted_quantity()
        else:
            counted.action_apply_inventory()
        return {"done": True, "count": len(counted)}

    @api.model
    def _names(self, quants):
        return [
            " ".join(
                filter(
                    None,
                    [
                        quant.product_id.display_name,
                        quant.lot_id.name,
                        f"({quant.quantity:g} {quant.product_id.uom_id.name})",
                    ],
                )
            )
            for quant in quants[:20]
        ]

    @api.model
    def clear_count(self, res_id):
        """Start over: forget what was counted here."""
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
        quants.action_clear_inventory_quantity()
        return self._payload(location)
