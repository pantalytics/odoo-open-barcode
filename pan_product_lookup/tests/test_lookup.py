# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
import base64
import io
import json

from PIL import Image

from odoo.exceptions import ValidationError

from .. import uninstall_hook
from .common import LookupCase
from .fake import BOOK, DRINK, KEY, SHOE, SPREAD


class TestLookup(LookupCase):
    def test_barcode_lookup(self):
        category = self.env["product.category"].create({"name": "Running shoes"})
        before = self.env["product.template"].search_count([])
        answer = self.look_up(SHOE)
        self.assertEqual(
            (answer["state"], answer["barcode"], answer["message"]), ("found", SHOE, "")
        )
        self.assertEqual(answer["source"]["id"], "barcodelookup")
        values = answer["values"]
        self.assertEqual(values["name"], "Red Running Shoes - Size 10")
        self.assertEqual(values["category"]["id"], category.id)
        self.assertEqual(
            (values["weight"], values["net"], values["volume"]), (3.18, False, 0.2)
        )
        self.assertIn(
            "<p>One of a kind &amp; great for running.", values["description"]
        )
        self.assertIn(
            "<p>Manufacturer Part Number: CE-XLR3200</p>", values["description"]
        )
        self.assertIn("<p>5 year warranty</p>", values["description"])
        self.assertNotIn("<script", values["description"])
        with Image.open(io.BytesIO(base64.b64decode(values["image_1920"]))) as image:
            self.assertEqual(image.size, (40, 30))
        # Looking makes nothing.
        self.assertEqual(self.env["product.template"].search_count([]), before)

    def test_open_food_facts(self):
        self.use(food=True)
        answer = self.look_up(SPREAD)
        values = answer["values"]
        self.assertEqual(
            (values["name"], values["weight"], values["net"]),
            ("Hazelnut spread", 0.4, True),
        )
        self.assertTrue(values["image_1920"])
        self.assertIn(
            "<p>Ingredients: Sugar, palm oil, hazelnuts</p>", values["description"]
        )
        self.assertFalse(values["prices"])
        # They ask for their name, a link and the licences.
        self.assertEqual(answer["source"]["name"], "Open Food Facts")
        self.assertTrue(answer["source"]["url"].endswith(f"/product/{SPREAD}"))
        self.assertEqual(
            [one["name"] for one in answer["source"]["licences"]], ["ODbL", "CC BY-SA"]
        )
        # Little is known: no image, and 330 ml is nothing in cubic metres with two decimals.
        values = self.look_up(DRINK)["values"]
        self.assertEqual(
            (values["name"], values["image_1920"], values["volume"]),
            ("Cola", False, False),
        )

    def test_language_of_the_user(self):
        self.env["res.lang"]._activate_lang("nl_NL")
        self.maker.lang = "nl_NL"
        self.use(food=True)
        Template = (
            self.env["product.template"]
            .with_user(self.maker)
            .with_context(lang="nl_NL")
        )
        self.assertEqual(
            Template.pan_lookup_barcode(SPREAD)["values"]["name"], "Hazelnootpasta"
        )

    def test_prices(self):
        """One per currency, with the store it is from and what it is for."""
        prices = self.look_up(SHOE)["values"]["prices"]
        self.assertEqual(
            [(price["amount"], price["currency"], price["store"]) for price in prices],
            [
                (31.38, "GBP", "Pound Store"),
                (41.38, "USD", "Dollar Store"),
                (39.95, "EUR", "Euro Store"),
            ],
        )
        self.env.ref("base.EUR").active = True
        self.env.ref("base.GBP").active = False
        prices = self.look_up(SHOE)["values"]["prices"]
        self.assertEqual(prices[2]["currency_id"], self.env.ref("base.EUR").id)
        self.assertEqual(
            {price["uom_id"] for price in prices},
            {self.env.ref("uom.product_uom_unit").id},
        )
        self.assertFalse(prices[0]["currency_id"])

    def test_weight_in_pounds(self):
        self.env["ir.config_parameter"].sudo().set_param("product.weight_in_lbs", "1")
        values = self.look_up(SHOE)["values"]
        self.assertEqual((values["weight"], values["weight_unit"]), (7.0, "lb"))

    def test_category_is_never_made_or_guessed(self):
        """Not by a wildcard, not when there are two, and no new one."""
        Category = self.env["product.category"]
        Category.create({"name": "Running Shoe_"})
        count = Category.search_count([])
        self.assertFalse(self.look_up(SHOE)["values"]["category"])
        parent = Category.create({"name": "Running Shoes"})
        Category.create({"name": "Running Shoes", "parent_id": parent.id})
        self.assertFalse(self.look_up(SHOE)["values"]["category"])
        self.assertEqual(Category.search_count([]), count + 2)

    def test_already_on_a_product(self):
        """Said, and nothing is sent. Also with other zeros in front, and when it is archived."""
        product = self.Template.create({"name": "Mine", "barcode": SHOE.lstrip("0")})
        answer = self.look_up(SHOE)
        self.assertEqual(answer["state"], "exists")
        self.assertEqual(answer["message"], "Already the barcode of Mine.")
        self.assertEqual(answer["product"]["product_tmpl_id"], product.id)
        product.action_archive()
        self.assertEqual(
            self.look_up(SHOE)["message"],
            "Already the barcode of Mine, which is archived.",
        )
        self.assertFalse(self.fake.asked)
        # Its own barcode is no double.
        self.assertEqual(
            self.look_up(SHOE, product_tmpl_id=product.id)["state"], "found"
        )

    def test_already_on_a_packaging(self):
        product = self.Template.create({"name": "Mine"})
        box = self.env["uom.uom"].create(
            {
                "name": "Box of 6",
                "relative_factor": 6,
                "relative_uom_id": self.env.ref("uom.product_uom_unit").id,
            }
        )
        self.env["product.uom"].create(
            {
                "product_id": product.product_variant_id.id,
                "uom_id": box.id,
                "barcode": SHOE,
                "company_id": self.company.id,
            }
        )
        answer = self.look_up(SHOE.lstrip("0"))
        self.assertEqual((answer["state"], self.fake.asked), ("exists", []))
        self.assertEqual(answer["message"], "Already the packaging Box of 6 of Mine.")

    def test_already_in_another_company(self):
        """Odoo allows that. It is said without a name, and the product can be made."""
        self.env["product.template"].create(
            {"name": "Secret", "barcode": SHOE, "company_id": self.other.id}
        )
        answer = self.look_up(SHOE)
        self.assertEqual(answer["state"], "found")
        self.assertEqual(
            answer["message"], "A product of another company has this barcode."
        )
        self.assertNotIn("Secret", json.dumps(answer))
        with self.assertRaises(ValidationError):  # for all companies it is a double
            self.Template.create({"name": "New", "barcode": SHOE})
        self.Template.create(
            {"name": "New", "barcode": SHOE, "company_id": self.company.id}
        )

    def test_nothing_is_sent(self):
        """For what is no barcode, a shop's own number, and without a source."""
        self.assertEqual(self.look_up("3017620422004")["state"], "invalid")
        self.assertEqual(self.look_up(False)["state"], "invalid")
        self.assertEqual(self.look_up("2012345678903")["state"], "internal")
        self.use()
        answer = self.look_up(SPREAD)
        self.assertEqual(
            (answer["state"], answer["message"]),
            ("none", "Set a source in Settings, under Integrations."),
        )
        self.assertFalse(self.fake.asked)

    def test_making_and_saving_sends_nothing(self):
        product = self.Template.create({"name": "By hand", "barcode": SPREAD})
        product.write({"barcode": BOOK})
        product.copy()
        self.assertFalse(self.fake.asked)

    def test_the_paid_one_first(self):
        """One request when the first one knows it."""
        self.fake.paid[SPREAD] = {"barcode_number": SPREAD, "title": "Paid"}
        self.addCleanup(self.fake.paid.pop, SPREAD)
        self.assertEqual(self.look_up(SPREAD)["values"]["name"], "Paid")
        self.assertEqual(len(self.fake.asked), 1)

    def test_values_for_another_app(self):
        """The hook: the values make a product, without what somebody has to look at."""
        Lookup = self.env["pan.product.lookup"].with_user(self.maker)
        vals = Lookup._create_values(Lookup._find(SHOE))
        product = self.Template.create(vals)
        self.assertEqual((product.barcode, product.weight), (SHOE, 3.18))
        self.assertEqual(product.pan_lookup_source, "barcodelookup")
        self.assertTrue(product.image_1920)
        self.assertNotIn("list_price", vals)
        self.assertNotIn("weight", Lookup._create_values(Lookup._find(SPREAD)))
        # Asked again: it is there now.
        self.assertEqual(Lookup._find(SHOE)["state"], "exists")

    def test_settings(self):
        """On after installing; off stays off."""
        self.assertEqual(
            self.env.ref("pan_product_lookup.open_food_facts").key,
            "pan_product_lookup.open_food_facts",
        )
        Settings = self.env["res.config.settings"]
        settings = Settings.create({})
        self.assertEqual(
            (settings.pan_barcodelookup_key, settings.pan_open_food_facts), (KEY, True)
        )
        Settings.create(
            {"pan_barcodelookup_key": False, "pan_open_food_facts": False}
        ).execute()
        self.assertEqual(self.env["pan.product.lookup"]._sources(), [])

    def test_uninstall(self):
        """The key does not stay behind."""
        uninstall_hook(self.env)
        self.assertEqual(self.env["pan.product.lookup"]._sources(), [])
