# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import _, api, models
from odoo.exceptions import UserError
from odoo.tools import float_is_zero


class PanBarcode(models.AbstractModel):
    """Several lots or serial numbers in one code, to print. Community prints the ones in a package."""

    _inherit = "pan.barcode"

    @api.model
    def _lot_codes(self, lots):
        """`lots`: [(product, name, quantity)]. Per product the codes, each with the product in front
        so it can be scanned by itself, and the numbers that have to be scanned apart."""
        get = self.env["ir.config_parameter"].sudo().get_param
        separator = get("stock.barcode_separator")
        if not separator:
            raise UserError(_("Set a Separator in the settings of Inventory first."))
        longest = int(get("stock.agg_barcode_max_length", 400))
        groups = {}
        for product, name, qty in lots:
            names = groups.setdefault(product, {})
            names[name] = names.get(name, 0) + qty
        result = []
        for product, names in groups.items():
            codes, apart = [], []
            for name, qty in names.items():
                part = self._lot_code(product, name, qty, separator)
                if not part:
                    apart.append({"name": name, "qty": qty})
                    continue
                last = codes[-1] if codes else None
                if not last or len(last["code"] + separator + part) > longest:
                    codes.append({"code": product.barcode, "names": []})
                    last = codes[-1]
                last["code"] += separator + part
                last["names"].append(name)
            result.append({"product": product, "codes": codes, "apart": apart})
        return result

    @api.model
    def _lot_code(self, product, name, qty, separator):
        """One number as it is in the code, or nothing when it would be read as something else."""
        if not product.barcode or separator in f"{product.barcode}{name}":
            return ""
        serial = product.tracking == "serial"
        if not self.env.company.sudo().nomenclature_id.is_gs1_nomenclature:
            return name if serial or qty == 1 else ""
        whole = float_is_zero(qty - round(qty), precision_digits=6)
        if len(name) > 20 or not (serial or (whole and 0 < qty < 10**8)):
            return ""
        return f"21{name}" if serial else f"30{round(qty):08d}10{name}"


class StockLot(models.Model):
    _inherit = "stock.lot"

    def _pan_barcode_codes(self):
        """One of each, as when their own labels are scanned."""
        lots = [(lot.product_id, lot.name, 1) for lot in self]
        return self.env["pan.barcode"]._lot_codes(lots)


class StockPicking(models.Model):
    _inherit = "stock.picking"

    def _pan_barcode_codes(self):
        """What is on the transfer, also lots that Odoo makes when it is validated."""
        lots = [
            (line.product_id, name, line.quantity_product_uom)
            for line in self.move_line_ids
            if line.state != "cancel" and line.quantity
            if (name := line.lot_id.name or line.lot_name)
        ]
        return self.env["pan.barcode"]._lot_codes(lots)
