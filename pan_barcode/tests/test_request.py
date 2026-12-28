# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
import json
import random
from datetime import date, timedelta
from unittest.mock import patch

from odoo import fields
from odoo.tests import tagged

from .common import BarcodeCase

SHOW = "stock.show_expected_quantity_count"
# Not a day that Odoo gives by itself, and one that it does.
TODAY, YEAR_END = date(2026, 6, 15), date(2026, 12, 31)


@tagged("post_install", "-at_install")
class TestRequest(BarcodeCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.env["ir.config_parameter"].set_param(SHOW, False)

    def setUp(self):
        super().setUp()
        self._today(TODAY)

    def _today(self, day):
        for name in ("today", "context_today"):
            patcher = patch.object(fields.Date, name, lambda *args, day=day: day)
            patcher.start()
            self.addCleanup(patcher.stop)

    def _quant(self, product, location=None, **more):
        domain = [
            ("product_id", "=", product.id),
            ("location_id", "=", (location or self.shelf_a).id),
            *((name, "=", value.id) for name, value in more.items()),
        ]
        return self.env["stock.quant"].search(domain)

    def _request(self, quants, user=None, day=None, show=None):
        """As the wizard of Physical Inventory does it."""
        vals = {
            "quant_ids": quants.ids,
            "user_id": user and user.id,
            "inventory_date": day or fields.Date.today(),
        }
        if show is not None:
            vals["show_expected_quantity"] = show
        self.env["stock.request.count"].create(vals).action_request_count()

    def _to_count(self, user=None):
        """{location: products}"""
        app = self.app.with_user(user or self.user)
        mine = self.stock.search([("id", "child_of", self.stock.id)]).ids
        requests = app.home()["requests"]
        return {row["id"]: row["count"] for row in requests if row["id"] in mine}

    def _lines(self, user=None):
        app = self.app.with_user(user or self.user)
        lines = app.open_document("stock.location", self.shelf_a.id)["lines"]
        return {line["product"]: line for line in lines}

    def _apply(self, requested=True, user=None, **answers):
        app = self.app.with_user(user or self.user)
        return app.apply_count(self.shelf_a.id, answers, requested)

    def _fill(self):
        self._put(self.product, 5, self.shelf_a)
        self._put(self.other, 4, self.shelf_a)

    # -- what is a request ---------------------------------------------------------------------

    def test_who_sees_a_request(self):
        self._fill()
        self._put(self.product, 2, self.shelf_b)
        self.assertEqual(self._to_count(), {})
        self._request(self._quant(self.product), self.user)
        self._request(self._quant(self.other), self.mate)
        self._request(self._quant(self.product, self.shelf_b))
        self.assertEqual(self._to_count(), {self.shelf_a.id: 1, self.shelf_b.id: 1})
        self.assertEqual(
            self._to_count(self.mate), {self.shelf_a.id: 1, self.shelf_b.id: 1}
        )
        requested = {
            product: line["requested"] for product, line in self._lines().items()
        }
        self.assertEqual(requested, {self.product.id: True, self.other.id: False})

    def test_only_when_it_is_due(self):
        self._fill()
        self._request(self._quant(self.product), self.user, TODAY + timedelta(days=1))
        self.assertEqual(self._to_count(), {})
        self._request(self._quant(self.product), self.user, TODAY - timedelta(days=9))
        self.assertEqual(self._to_count(), {self.shelf_a.id: 1})

    def test_products_not_lots(self):
        """The number is of products; Odoo adds the other lots of a requested one itself."""
        for name in ("L1", "L2"):
            lot = self.env["stock.lot"].create(
                {"name": name, "product_id": self.lotted.id}
            )
            self._put(self.lotted, 3, self.shelf_a, lot_id=lot)
        self._request(self._quant(self.lotted)[:1], self.user)
        self.assertEqual(self._to_count(), {self.shelf_a.id: 1})

    def test_the_year_is_over(self):
        """Every quant is due on 31 December, and after it: that is not a request. One that
        somebody made for that day is."""
        self._fill()
        self.assertEqual(self._quant(self.product).inventory_date, YEAR_END)
        self._today(YEAR_END)
        self.assertEqual(self._to_count(), {})
        self._request(self._quant(self.product))
        self.assertEqual(self._to_count(), {self.shelf_a.id: 1})
        self._quant(self.other).with_context(inventory_mode=True).user_id = self.user
        self.assertEqual(self._to_count(), {self.shelf_a.id: 2})
        self._today(date(2027, 2, 1))
        self.assertEqual(self._to_count(), {self.shelf_a.id: 2})

    def test_another_day_of_the_year(self):
        """Also when the company chose another day, with the old date on what was there."""
        self._fill()
        company = self.env.company
        company.write({"annual_inventory_month": "2", "annual_inventory_day": 30})
        self._put(self.lotted, 3, self.shelf_a)
        self.assertEqual(self._quant(self.lotted).inventory_date, date(2027, 2, 28))
        self._today(date(2027, 3, 1))
        self.assertEqual(self._to_count(), {})

    def test_a_date_by_hand_or_of_the_location(self):
        self._fill()
        quant = self._quant(self.product).with_context(inventory_mode=True)
        quant.inventory_date = TODAY
        self.assertEqual(self._to_count(), {self.shelf_a.id: 1})
        self.shelf_b.cyclic_inventory_frequency = 7
        self._put(self.product, 2, self.shelf_b)
        self.env.flush_all()
        self._today(TODAY + timedelta(days=7))
        self.assertEqual(self._to_count(), {self.shelf_a.id: 1, self.shelf_b.id: 1})

    def test_another_company(self):
        company = self.env["res.company"].create({"name": "Second Company"})
        warehouse = self.env["stock.warehouse"].search(
            [("company_id", "=", company.id)]
        )
        self._put(self.product, 5, warehouse.lot_stock_id)
        self._request(self._quant(self.product, warehouse.lot_stock_id))
        names = [row["name"] for row in self.app.home()["requests"]]
        self.assertNotIn(warehouse.lot_stock_id.complete_name, names)

    # -- counting it ---------------------------------------------------------------------------

    def test_only_the_request_is_asked(self):
        """Two requested, one counted, and one that nobody asked for scanned as well."""
        self._fill()
        extra = self._product("Washer")
        self._put(self.lotted, 9, self.shelf_a)
        self._put(extra, 6, self.shelf_a)
        self._request(self._quant(self.product) | self._quant(self.other), self.user)
        self._scan(
            self.shelf_a,
            {"product": self.product.id, "qty": 3},
            {"product": extra.id, "qty": 7},
        )
        asked = self._apply()
        self.assertEqual((asked["ask"], len(asked["names"])), ("rest", 1))
        self.assertIn(self.other.name, asked["names"][0])
        self.assertTrue(self._apply(rest="zero", sig=asked["sig"])["done"])
        products = (self.product, self.other, extra, self.lotted)
        stock = [self._quant(product).quantity for product in products]
        self.assertEqual(stock, [3, 0, 7, 9])

    def test_an_answer_is_for_its_own_question(self):
        """Set to 0 for the one that was requested is not Set to 0 for the entire location."""
        self._fill()
        self._put(self.lotted, 9, self.shelf_a)
        self._request(self._quant(self.product) | self._quant(self.other), self.user)
        self._scan(self.shelf_a, {"product": self.product.id})
        asked = self._apply()
        again = self._apply(requested=False, rest="zero", sig=asked["sig"])
        self.assertEqual((again.get("ask"), len(again["names"])), ("rest", 2))
        self.assertEqual(self._quant(self.lotted).quantity, 9)

    def test_a_request_of_somebody_else(self):
        """Not asked of me; when I count it all the same it is done."""
        self._fill()
        self._request(self._quant(self.product), self.user)
        self._request(self._quant(self.other), self.mate)
        self._scan(self.shelf_a, {"product": self.product.id})
        self.assertTrue(self._apply()["done"])
        self.assertEqual(self._to_count(self.mate), {self.shelf_a.id: 1})
        self._scan(self.shelf_a, {"product": self.other.id})
        self.assertTrue(self._apply()["done"])
        self.assertEqual(self._to_count(self.mate), {})

    def test_over_when_it_is_applied(self):
        self._fill()
        self._request(self._quant(self.product) | self._quant(self.other), self.user)
        self._scan(self.shelf_a, {"product": self.product.id, "qty": 5})
        self.assertEqual(self._to_count(), {self.shelf_a.id: 1})
        self.assertTrue(self._apply(rest="keep")["done"])
        quant = self._quant(self.product)
        self.assertEqual(
            (quant.inventory_date, quant.user_id.id, quant.pan_barcode_requested),
            (YEAR_END, False, False),
        )
        # Left as it is: still to count, also a year later no request of what is done.
        self.assertEqual(self._to_count(), {self.shelf_a.id: 1})
        self._today(date(2027, 2, 1))
        self.assertFalse(self._lines()[self.product.id]["requested"])

    def test_taken_back(self):
        """Undo, Start Again and Count Again give the request back to who had it, also when
        somebody else counted."""
        self._fill()
        self._request(self._quant(self.product), self.user)
        scan = {"product": self.product.id}
        for how in ("undo", "clear", "again"):
            with self.subTest(how):
                mine = self._scan(self.shelf_a, scan, scan, user=self.mate)
                self.assertEqual(self._quant(self.product).user_id, self.mate)
                self.assertEqual(self._to_count(), {})
                if how == "undo":
                    self._undo(self.shelf_a, *mine, user=self.mate)
                elif how == "clear":
                    self.app.clear_count(self.shelf_a.id, True)
                else:
                    self._put(self.product, 1, self.shelf_a)
                    self._apply(moved="again")
                self.assertEqual(self._to_count(), {self.shelf_a.id: 1})
                self.assertEqual(self._to_count(self.mate), {})

    def test_nothing_that_odoo_has_is_a_request(self):
        """Odoo dates what is counted from nothing today: taken back it is not to be counted."""
        new = self._scan(self.shelf_a, {"product": self.product.id})
        self.assertEqual(self._to_count(), {})
        self._undo(self.shelf_a, *new)
        self._put(self.product, 2, self.shelf_a)
        self.assertEqual(self._to_count(), {})
        self.assertFalse(self._lines()[self.product.id]["requested"])

    def test_all_of_it_is_gone(self):
        """Assigned to somebody, and sold meanwhile: still theirs to count, and 0 is an answer."""
        self._fill()
        self._request(self._quant(self.product), self.user)
        self._put(self.product, -5, self.shelf_a)
        self.assertTrue(self._lines()[self.product.id]["requested"])
        self._scan(self.shelf_a, {"product": self.other.id, "qty": 4})
        self.assertEqual(self._apply()["ask"], "rest")
        self.assertTrue(self._apply(rest="zero")["done"])
        self.assertEqual(self._to_count(), {})

    def test_random_requests(self):
        """What was counted is in stock, of the rest nothing changed, whatever was requested."""
        chance = random.Random(7)
        products = [self._product(f"Random {at}") for at in range(8)]
        for turn in range(25):
            for product in products:
                self._put(product, chance.randint(1, 9), self.shelf_a)
            before = {p: self._quant(p).quantity for p in products}
            mine, others = [
                set(chance.sample(products, chance.randint(1, 4))) for _i in range(2)
            ]
            for asked, user in ((others, self.mate), (mine, self.user)):
                quants = self._quant(self.env["product.product"].browse())
                for product in asked:
                    quants |= self._quant(product)
                self._request(quants, user)
            counted = {p: chance.randint(1, 9) for p in chance.sample(products, 3)}
            self._scan(
                self.shelf_a,
                *[{"product": p.id, "qty": qty} for p, qty in counted.items()],
            )
            rest = chance.choice(["zero", "keep"])
            expected = {**before, **counted}
            left = mine - set(counted)
            if rest == "zero":
                expected.update(dict.fromkeys(left, 0))
            touched = set(counted) | (left if rest == "zero" else set())
            quiet = {p: self._quant(p).write_date for p in set(products) - touched}
            moves = self.env["stock.move"].search_count([("is_inventory", "=", True)])
            with self.subTest(turn=turn):
                self.assertTrue(self._apply(rest=rest)["done"])
                self.assertEqual(
                    {p: self._quant(p).quantity for p in products}, expected
                )
                self.assertEqual({p: self._quant(p).write_date for p in quiet}, quiet)
                made = (
                    self.env["stock.move"].search_count([("is_inventory", "=", True)])
                    - moves
                )
                self.assertLessEqual(made, len(touched))
                self.assertEqual(
                    self._to_count().get(self.shelf_a.id, 0),
                    len(left) if rest == "keep" else 0,
                )
            # Nothing left over for the next turn.
            all_ = self._quant(products[0]).browse()
            for product in products:
                all_ |= self._quant(product)
            all_.with_context(inventory_mode=True).write(
                {"user_id": False, "inventory_date": YEAR_END}
            )

    # -- the expected quantity -----------------------------------------------------------------

    def _said(self):
        """Everything the app says of a location before and while it is counted. No numbers that
        are not quantities: names and ids are left out by looking for the keys and the texts."""
        app, shelf = self.app, self.shelf_a
        info = app.scan([shelf.barcode])
        payload = app.open_document("stock.location", shelf.id)
        scan = {"uid": "one", "kind": "add", "product": self.product.id, "qty": 1}
        saved = app.save("stock.location", shelf.id, [scan], payload["sig"])
        asked = self._apply(requested=False)
        again = app.check("stock.location", shelf.id, "")
        lines = [*payload["lines"], *saved["part"]["lines"], *again["lines"]]
        return {
            "info": [quant["qty"] for quant in info["stock"]],
            "lines": [line.get("expected", "hidden") for line in lines],
            "names": asked["names"],
            "all": json.dumps([payload["sig"], saved, asked, again, info]),
        }

    def test_blind(self):
        """Of a company that counts blind, or in a request that does not show it: nowhere."""
        self._put(self.product, 41739, self.shelf_a)
        self._put(self.other, 58262, self.shelf_a)
        both = self._quant(self.product) | self._quant(self.other)
        for blind, show in ((True, True), (False, False)):
            self.env.company.pan_barcode_blind = blind
            self._request(both, self.user, show=show)
            with self.subTest(blind=blind, show=show):
                said = self._said()
                self.assertEqual(set(said["info"]), {False})
                self.assertEqual(set(said["lines"]), {"hidden"})
                for number in ("41739", "58262", "100001"):
                    self.assertNotIn(number, said["all"])
            self.app.clear_count(self.shelf_a.id)
            self.env["pan.barcode.scan"].sudo().search([]).unlink()

    def test_not_blind(self):
        self._put(self.product, 41739, self.shelf_a)
        self._put(self.other, 58262, self.shelf_a)
        self._request(self._quant(self.product), self.user, show=True)
        said = self._said()
        self.assertNotIn("hidden", said["lines"])
        self.assertIn("58262", said["names"][0])

    def test_blind_is_only_for_the_request(self):
        """Who counts what nobody asked for sees what they saw before there were requests; who
        counts the request of a colleague does not."""
        self._fill()
        self._request(self._quant(self.product), self.mate, show=False)
        lines = self._lines()
        self.assertNotIn("expected", lines[self.product.id])
        self.assertEqual(lines[self.other.id]["expected"], 4)
        self._scan(self.shelf_a, {"product": self.product.id})
        self.assertNotIn("expected", self._lines()[self.product.id])

    def test_no_quantity_of_a_package(self):
        pack = self.env["stock.package"].create({"name": "PACK1"})
        self._put(self.product, 41739, self.shelf_b, package_id=pack)
        found = self.app.find("stock.location", self.shelf_a.id, ["PACK1"])
        self.assertEqual(len(found["records"]["packages"]), 1)
        self.assertNotIn("41739", json.dumps(found))

    def test_blind_and_moved(self):
        """Sealed, what the worker had on the screen still tells that goods moved since."""
        self._put(self.product, 10, self.shelf_a)
        self._request(self._quant(self.product), self.user, show=False)
        seen = self._lines()[self.product.id]["seen"]
        self._put(self.product, -4, self.shelf_a)
        scan = {"product": self.product.id, "seen": seen}
        self.assertEqual(
            self._codes(self._scan(self.shelf_a, {**scan, "qty": 9}, scan)),
            ["ok", "ok"],
        )
        self.assertEqual(self._apply()["ask"], "moved")
        self.assertEqual(self._quant(self.product).quantity, 6)
        self.assertTrue(self._apply(moved="keep")["done"])
        self.assertEqual(self._quant(self.product).quantity, 10)
        for made_up in ("10", "x" * 100, 5, ["x"]):
            with self.subTest(made_up):
                [result] = self._scan(self.shelf_a, {**scan, "seen": made_up})
                self.assertFalse(result["ok"])
        self.assertFalse(self._quant(self.product).inventory_quantity_set)

    def test_refused_and_the_answer_lost(self):
        """Sent again it is refused again, and the screen is told what is there: it still shows
        the scan as counted, and nothing else changed."""
        self._put(self.product, 10, self.shelf_a)
        shelf = self.shelf_a.id
        scan = {"uid": "lost", "kind": "add", "product": self.product.id, "qty": 0}
        sig = self.app.open_document("stock.location", shelf)["sig"]
        for again in (False, True):
            with self.subTest(again=again):
                answer = self.app.save("stock.location", shelf, [scan], sig)
                self.assertFalse(answer["results"][0]["ok"])
                self.assertEqual(answer["part"]["only"], [self.product.id])
                self.assertEqual(len(answer["part"]["lines"]), 1)

    def test_blind_on_other_screens(self):
        """Not on the first screen, however it is looked up, and not in a question on a transfer."""
        lot = self.env["stock.lot"].create(
            {"name": "LOT-BLIND", "product_id": self.lotted.id}
        )
        pack = self.env["stock.package"].create({"name": "PACK-BLIND"})
        self._put(self.lotted, 41739, self.shelf_a, lot_id=lot)
        self._put(self.product, 41739, self.shelf_a, package_id=pack)
        picking = self._transfer("internal", (self.product, 1))
        codes = (self.shelf_a.barcode, self.product.barcode, lot.name, pack.name)
        for blind in (False, True):
            self.env.company.pan_barcode_blind = blind
            told = [json.dumps(self.app.scan([code])) for code in codes]
            [refused] = self._scan(
                picking,
                {
                    "product": self.product.id,
                    "qty": 50000,
                    "location": self.shelf_a.id,
                    "package": pack.id,
                    "yes": ["over"],
                },
            )
            self.assertEqual(refused["code"], "stock")
            for text in (*told, refused["message"]):
                with self.subTest(blind=blind, text=text):
                    self.assertEqual("41739" in text, not blind)
