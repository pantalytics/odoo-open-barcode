# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
import base64

from markupsafe import Markup

from odoo import api, models

from ..services import barcode as codes
from ..services import barcodelookup, openfoodfacts
from ..services.web import ServiceError, get_image

SERVICES = {"barcodelookup": barcodelookup, "openfoodfacts": openfoodfacts}


class PanProductLookup(models.AbstractModel):
    """Looks a barcode up at the services that are set, when a user asks. Books and creates nothing."""

    _name = "pan.product.lookup"
    _description = "Product Lookup"

    @api.model
    def _find(self, barcode, product=None):
        """The answer about one barcode. `state`:
        found: `source`, `values` (see _values) and `barcode`, the way it was scanned
        exists: `product`, that has it already. Nothing was sent
        none: nobody knows it, or no service is set. error: a service did not answer
        internal: a number of a shop or company itself. invalid: not a barcode. Nothing was sent
        `message` says it to the user; with `found`, what else there is to say."""
        self.env["product.template"].check_access("create")
        _ = self.env._
        code, typed = codes.number(barcode), codes.typed(barcode)
        if not code:
            return {
                "state": "invalid",
                "message": _("This is not a valid EAN, UPC or ISBN barcode."),
            }
        exists, elsewhere = self._existing(barcode, product)
        if exists:
            return exists
        if codes.is_internal(code):
            message = _("This barcode is for internal use, no service knows it.")
            return {"state": "internal", "barcode": typed, "message": message}
        sources = self._sources()
        if not sources:
            message = _("Set a source in Settings, under Integrations.")
            return {"state": "none", "barcode": typed, "message": message}
        problems = [elsewhere] if elsewhere else []
        failed = False
        for source in sources:
            try:
                found = self._ask(source, code)
            except ServiceError as error:
                failed = True
                problems.append(self._problem(source, error))
                continue
            if found:
                return {
                    "state": "found",
                    "barcode": typed,
                    "message": "\n".join(problems),
                    "source": self._credit(source, code),
                    "values": self._values(source, found),
                }
        problems.insert(0, _("Nothing found for %s.", typed))
        if failed and len(sources) == 1:
            problems.pop(0)
        return {
            "state": "error" if failed else "none",
            "barcode": typed,
            "message": "\n".join(problems),
        }

    @api.model
    def _create_values(self, found):
        """What a new product gets when nobody chooses field by field: no price and no weight without
        packing, those need a look. For create() on product.template or product.product."""
        values = found["values"]
        vals = {
            "name": values["name"],
            "barcode": found["barcode"],
            "pan_lookup_source": found["source"]["id"],
        }
        for field in ("description", "image_1920", "volume"):
            if values[field]:
                vals[field] = values[field]
        if values["weight"] and not values["net"]:
            vals["weight"] = values["weight"]
        if values["category"]:
            vals["categ_id"] = values["category"]["id"]
        return vals

    @api.model
    def _existing(self, barcode, product=None):
        """(answer, warning): who has this barcode in this company; or that another company has it."""
        _ = self.env._
        written = list(codes.same(barcode))
        own = product.ids if product else []
        products = (
            self.env["product.product"]
            .sudo()
            .with_context(active_test=False, skip_preprocess_gs1=True)
            .search([("barcode", "in", written), ("product_tmpl_id", "not in", own)])
        )
        boxes = self.env["product.uom"].sudo().search([("barcode", "in", written)])
        # The companies Odoo looks in for a double barcode.
        here = [False, self.env.company.id]
        for record in [*products, *boxes]:
            if record.company_id.id not in here:
                continue
            is_box = record._name == "product.uom"
            variant = record.product_id if is_box else record
            seen = variant.sudo(False)._filtered_access("read")
            name = seen.display_name if seen else _("a product you cannot see")
            if is_box:
                box = record.uom_id.name
                message = _(
                    "Already the packaging %(box)s of %(name)s.", box=box, name=name
                )
            elif not record.active:
                message = _("Already the barcode of %s, which is archived.", name)
            else:
                message = _("Already the barcode of %s.", name)
            return {
                "state": "exists",
                "message": message,
                "product": seen
                and {"id": seen.id, "product_tmpl_id": seen.product_tmpl_id.id},
            }, None
        if products or boxes:
            return None, _("A product of another company has this barcode.")
        return None, None

    @api.model
    def _setting(self, name):
        return (
            self.env["ir.config_parameter"]
            .sudo()
            .get_param(f"pan_product_lookup.{name}")
        )

    @api.model
    def _sources(self):
        """The one the customer pays for goes first."""
        sources = ["barcodelookup"] if self._setting("barcodelookup_key") else []
        return sources + (["openfoodfacts"] if self._setting("open_food_facts") else [])

    @api.model
    def _ask(self, source, code):
        if source == "barcodelookup":
            return barcodelookup.find(code, self._setting("barcodelookup_key").strip())
        wait = self.env["pan.product.lookup.call"]._seconds_to_wait(
            source, openfoodfacts.A_MINUTE
        )
        if wait:
            raise ServiceError("wait", wait)
        lang = (self.env.lang or "en")[:2]
        return openfoodfacts.find(code, lang if lang.isalpha() else "en")

    @api.model
    def _problem(self, source, error):
        _ = self.env._
        name = SERVICES[source].NAME
        if error.reason == "wait":
            return _(
                "%(name)s allows %(count)s products a minute. Try again in %(seconds)s seconds.",
                name=name,
                count=openfoodfacts.A_MINUTE,
                seconds=error.seconds,
            )
        if error.reason == "key":
            return _("%s refuses the API key. Check it in Settings.", name)
        if error.reason == "busy" and source == "barcodelookup":
            return _("The limit of your plan at %s is reached.", name)
        if error.reason == "busy":
            return _("%s is busy. Try again in a minute.", name)
        return _("%s does not answer. Try again later.", name)

    @api.model
    def _credit(self, source, code):
        """Who the data is from. Open Food Facts asks for its name, a link and the licences."""
        credit = {
            "id": source,
            "name": SERVICES[source].NAME,
            "url": False,
            "licences": [],
        }
        if source == "openfoodfacts":
            credit["url"] = f"{openfoodfacts.API}/product/{code}"
            credit["licences"] = [
                {
                    "name": "ODbL",
                    "url": "https://opendatacommons.org/licenses/odbl/1-0/",
                },
                {
                    "name": "CC BY-SA",
                    "url": "https://creativecommons.org/licenses/by-sa/3.0/",
                },
            ]
        return credit

    @api.model
    def _values(self, source, found):
        """What was found, as Odoo's fields: False when there is nothing for it."""
        _ = self.env._
        labels = {
            "brand": _("Brand"),
            "manufacturer": _("Manufacturer"),
            "mpn": _("Manufacturer Part Number"),
            "size": _("Size"),
            "color": _("Color"),
            "material": _("Material"),
            "ingredients": _("Ingredients"),
        }
        lines = [
            f"{labels[what]}: {text}" if what in labels else text
            for what, text in found["notes"]
            if text
        ]
        lines += [text for text in found["features"] if text]
        Template, host = self.env["product.template"], SERVICES[source].IMAGES
        image = next(
            (image for url in found["images"] if (image := get_image(url, host))), None
        )
        return {
            "name": found["name"],
            "description": Markup("").join(Markup("<p>%s</p>") % line for line in lines)
            or False,
            "image_1920": base64.b64encode(image).decode() if image else False,
            "category": self._category(found["categories"]),
            "weight": self._weight(found["kilos"]),
            "weight_unit": Template._get_weight_uom_name_from_ir_config_parameter(),
            "net": found["net"],
            "volume": self._volume(found["cubic_metres"]),
            "volume_unit": Template._get_volume_uom_name_from_ir_config_parameter(),
            "prices": self._prices(found["prices"]),
        }

    @api.model
    def _category(self, names):
        """The narrowest category that is in Odoo already by that name. None is made."""
        for name in reversed([name for name in names if name]):
            exact = name.replace("\\", r"\\").replace("%", r"\%").replace("_", r"\_")
            category = self.env["product.category"].search(
                [("name", "=ilike", exact)], limit=2
            )
            # Two with that name: not for us to choose.
            if len(category) == 1:
                return {"id": category.id, "display_name": category.display_name}
        return False

    @api.model
    def _weight(self, kilos):
        """In the unit Odoo has products weighed in."""
        uom = self.env["product.template"]._get_weight_uom_id_from_ir_config_parameter()
        return self._measure(kilos, "uom.product_uom_kgm", uom, "Stock Weight")

    @api.model
    def _volume(self, cubic_metres):
        uom = self.env["product.template"]._get_volume_uom_id_from_ir_config_parameter()
        return self._measure(cubic_metres, "uom.product_uom_cubic_meter", uom, "Volume")

    @api.model
    def _measure(self, value, unit, uom, precision):
        """False when nothing is left of it in Odoo's decimals."""
        if not value:
            return False
        value = self.env.ref(unit)._compute_quantity(value, uom, round=False)
        return (
            round(value, self.env["decimal.precision"].precision_get(precision))
            or False
        )

    @api.model
    def _prices(self, prices):
        """The first price of a store in each currency, for one piece. The product says which one is
        its own: without a company that is not the currency of the user's company."""
        first = {}
        for price in prices:
            first.setdefault(price["currency"], price)
        currencies = self.env["res.currency"].search([("name", "in", list(first))])
        ids = {currency.name: currency.id for currency in currencies}
        unit = self.env.ref("uom.product_uom_unit").id
        return [
            {**price, "currency_id": ids.get(name, False), "uom_id": unit}
            for name, price in first.items()
        ]
