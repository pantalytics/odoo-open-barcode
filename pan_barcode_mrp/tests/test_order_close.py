# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import Command
from odoo.addons.pan_barcode_mrp import uninstall_hook
from odoo.tests import tagged

from .common import OrderCase


@tagged("post_install", "-at_install")
class TestOrderClose(OrderCase):
    """Validate, new orders and scrap."""

    def test_as_planned(self):
        order = self._order(qty=2)
        self._scan(
            order,
            self._add(self.product, 8),
            self._add(self.lotted, 1, lot_name="GLUE-1"),
            self._add(self.table, 2),
        )
        answer = self._close(order)
        self.assertEqual((answer["done"], answer["next"]), (True, []))
        self.assertEqual(self._on_hand(self.table), 2)
        self.assertEqual(self._on_hand(self.product), 92)
        self.assertEqual(self._on_hand(self.lotted), 19)
        self.assertTrue(self._close(order)["closed"])
        self.assertEqual(self._on_hand(self.table), 2)

    def test_nothing_scanned(self):
        order = self._order(qty=2)
        ask = self._close(order)
        self.assertEqual((ask["ask"], ask["nothing"]), ("make", True))
        self.assertEqual((order.qty_producing, order.state), (0, "confirmed"))
        self.assertTrue(self._close(order, all=True, sig=ask["sig"])["done"])
        self.assertEqual(self._used(order, self.product), 8)
        self.assertEqual(self._used(order, self.lotted), 1)
        self.assertEqual(self._on_hand(self.table), 2)

    def test_nothing_scanned_refused(self):
        self.make.pan_barcode_all = False
        order = self._order(qty=2)
        self.assertEqual(self._close(order, all=True)["refused"], "nothing")
        self._scan(order, self._add(self.product))
        self.assertEqual(self._close(order, all=True)["refused"], "nothing")

    def test_only_the_product(self):
        """The components are asked, for what was made and not for what was planned."""
        order = self._order(qty=10)
        self._scan(order, self._add(self.table, 3), self._add(self.product, 2))
        ask = self._close(order)
        self.assertEqual(ask["ask"], "components")
        self.assertEqual(
            {item["id"]: item["qty"] for item in ask["missing"]},
            {self.product.id: 10, self.lotted.id: 1.5},
        )
        answers = {"components": True, "sig": ask["sig"]}
        ask = self._close(order, **answers)
        self.assertEqual((ask["ask"], ask["missing"][0]["qty"]), ("backorder", 7))
        done = self._close(order, **{**answers, "backorder": True, "sig": ask["sig"]})
        self.assertTrue(done["done"])
        [rest] = done["next"]
        rest = order.browse(rest["id"])
        self.assertEqual((rest.product_qty, rest.state), (7, "confirmed"))
        self.assertEqual(
            {
                move.product_id: (move.product_uom_qty, move.quantity)
                for move in rest.move_raw_ids
            },
            {self.product: (28, 28), self.lotted: (3.5, 3.5)},
        )
        self.assertEqual(self._used(order, self.product), 12)
        self.assertEqual(self._used(order, self.lotted), 1.5)

    def test_only_what_was_scanned(self):
        order = self._order(qty=2)
        self._scan(order, self._add(self.table, 2), self._add(self.product, 5))
        self.assertTrue(self._close(order, components=False)["done"])
        self.assertEqual(self._used(order, self.product), 5)
        self.assertEqual(self._used(order, self.lotted), 0)
        self.assertEqual(self._on_hand(self.lotted), 20)

    def test_lot_is_not_guessed(self):
        order = self._order(qty=60)
        self._scan(order, self._add(self.table, 60))
        # 30 glue is needed and 20 is there.
        refused = self._close(order, components=True)
        self.assertEqual(refused["refused"], "lot")
        self.assertIn("Glue", refused["message"])
        self.assertNotEqual(order.state, "done")
        self.assertFalse(self._lines(order, self.product))

    def test_backorder_by_the_type(self):
        for rule, waits in (("always", 1), ("never", 0)):
            with self.subTest(rule=rule):
                self.make.create_backorder = rule
                order = self._order(qty=2)
                self._scan(order, self._add(self.table, 1))
                done = self._close(order, components=True)
                self.assertEqual((done["done"], len(done["next"])), (True, waits))
                self.assertEqual(self._used(order, self.product), 4)

    def test_more_than_the_bill_of_materials(self):
        self.bom.consumption = "flexible"
        order = self._order(qty=2)
        scans = [
            self._add(self.table, 1),
            self._add(self.product, 8),
            self._add(self.lotted, 0.5, lot_name="GLUE-1"),
        ]
        self.bom.consumption = "warning"
        self._scan(order, *scans)
        # Flexible when the order was made: nobody asks. Then the same with a warning.
        self.assertEqual(self._close(order)["ask"], "backorder")
        warned = self._order(qty=2)
        self._scan(warned, *scans)
        ask = self._close(warned)
        self.assertEqual((ask["ask"], len(ask["missing"])), ("more", 1))
        self.assertEqual(
            (ask["missing"][0]["qty"], ask["missing"][0]["expected"]), (8, 4)
        )
        self.assertTrue(self._close(warned, more=True, backorder=False)["done"])
        self.assertEqual(self._used(warned, self.product), 8)

    def test_strict(self):
        self.bom.consumption = "strict"
        order = self._order(qty=2)
        self._scan(order, self._add(self.table, 1), self._add(self.product, 8))
        self.assertEqual(self._close(order, components=True)["refused"], "strict")
        self._scan(order, self._add(self.table, 1))
        ask = self._close(order)
        self.assertEqual((ask["ask"], ask["strict"]), ("components", True))
        self.assertEqual(self._close(order, components=False)["refused"], "strict")
        self.assertTrue(self._close(order, components=True)["done"])

    def test_by_products(self):
        dust = self._product("Dust", tracking="lot")
        self.bom.byproduct_ids = [
            Command.create({"product_id": self.other.id, "product_qty": 1}),
            Command.create({"product_id": dust.id, "product_qty": 2}),
        ]
        order = self._order(qty=2)
        self._scan(order, self._add(self.table, 2))
        self.assertEqual(self._close(order, components=True)["refused"], "lot")
        self._scan(order, self._add(dust, 3, lot_name="D-1"))
        ask = self._close(order)
        self.assertEqual(
            {item["id"]: (item["qty"], item["made"]) for item in ask["missing"]},
            {
                self.product.id: (8, False),
                self.lotted.id: (1, False),
                self.other.id: (2, True),
                dust.id: (1, True),
            },
        )
        self._scan(order, self._add(dust, 1, lot_name="D-1"))
        self.assertTrue(self._close(order, components=True)["done"])
        lot = self.lot.search([("name", "=", "D-1")])
        self.assertEqual(self._on_hand(dust, lot_id=lot), 4)
        self.assertEqual(self._on_hand(self.other), 2)
        order = self._order(qty=1)
        self._scan(order, self._add(self.table))
        self.assertTrue(self._close(order, components=False)["done"])
        self.assertEqual(self._on_hand(self.other), 2)

    def test_lots_and_places_in_stock(self):
        """Serial numbers, a shelf and a package at once: the stock is what was scanned."""
        self._bom(self.serial, (self.product, 1))
        order = self._order(self.serial, 3)
        one, two = self._scan(
            order, *(self._add(self.serial, 1, lot_name=f"S-{n}") for n in (1, 2))
        )
        self._place(order, self.shelf_a, one)
        self._scan(order, {"kind": "pack", "name": "BOX", "of": [two["uid"]]})
        done = self._close(order, components=True, backorder=True)
        self.assertTrue(done.get("done"), done)
        quants = self.env["stock.quant"].search(
            [
                ("product_id", "=", self.serial.id),
                ("location_id.usage", "=", "internal"),
            ]
        )
        self.assertEqual(
            {
                (quant.lot_id.name, quant.location_id, quant.package_id.name)
                for quant in quants
            },
            {("S-1", self.shelf_a, False), ("S-2", self.stock, "BOX")},
        )
        rest = order.browse(done["next"][0]["id"])
        self.assertEqual((rest.product_qty, rest.lot_producing_ids.ids), (1, []))

    def test_closed_in_the_form(self):
        """Odoo's own button on a half scanned order: what was scanned is what is booked."""
        order = self._order(qty=5)
        scans = self._scan(
            order,
            self._add(self.table, 1),
            self._add(self.table, 2),
            self._add(self.product, 9),
        )
        self._place(order, self.shelf_b, scans[0])
        order.with_context(
            skip_consumption=True, skip_backorder=True
        ).button_mark_done()
        self.assertEqual((order.state, order.qty_produced), ("done", 3))
        self.assertEqual(self._on_hand(self.table, self.shelf_b), 1)
        self.assertEqual(self._on_hand(self.table), 3)
        self.assertEqual(self._used(order, self.product), 9)

    def test_uninstall(self):
        """Half scanned orders go on in Odoo alone: no finished line is picked, the order says what is made."""
        self._bom(self.serial, (self.product, 1))
        order, other = self._order(self.serial, 3), self._order(qty=5)
        self._scan(order, self._add(self.serial, 1, lot_name="S-1"))
        self._scan(other, self._add(self.table, 3), self._add(self.product, 7))
        uninstall_hook(self.env)
        for one, made in ((order, 1), (other, 3)):
            moves = one.move_finished_ids
            self.assertEqual(one.qty_producing, made)
            self.assertFalse(any(moves.move_line_ids.mapped("picked")))
            self.assertFalse(any(moves.mapped("picked")))
        self.assertEqual(order.lot_producing_ids.name, "S-1")
        self.assertEqual(sum(self._lines(other, self.product).mapped("quantity")), 7)

    def test_changed_while_asked(self):
        order = self._order(qty=2)
        ask = self._close(order)
        self._scan(order, self._add(self.table), user=self.colleague)
        again = self._close(order, all=True, sig=ask["sig"])
        self.assertEqual(again["ask"], "components")

    def test_cancel_and_print(self):
        order = self._order(qty=2)
        document = (order._name, order.id)
        self.assertEqual(
            self.app.print_document(*document)["report_name"],
            "mrp.report_mrporder",
        )
        self.assertTrue(self.app.cancel(*document)["done"])
        self.assertEqual(order.state, "cancel")
        self.assertEqual(
            self._codes(self._scan(order, self._add(self.table))), ["closed"]
        )

    # -- work orders of Community --------------------------------------------------------------

    def test_work_orders(self):
        """Without a shop floor Odoo finishes the work orders. Their components are what was scanned."""
        center = self.env["mrp.workcenter"].create({"name": "Bench"})
        self.bom.operation_ids = [
            Command.create({"name": "Assemble", "workcenter_id": center.id})
        ]
        self.bom.bom_line_ids.operation_id = self.bom.operation_ids
        order = self._order(qty=2)
        self._scan(order, self._add(self.table, 2), self._add(self.product, 7))
        done = self._close(order, components=False)
        if "pan.shop.floor" in self.env:
            self.assertEqual(done["refused"], "steps")
            return
        self.assertTrue(done["done"])
        self.assertEqual(order.workorder_ids.state, "done")
        self.assertEqual(self._used(order, self.product), 7)
        self.assertEqual(self._used(order, self.lotted), 0)

    # -- new -----------------------------------------------------------------------------------

    def test_new_order(self):
        found = self.app.scan([self.table.barcode])
        self.assertIn(
            (self.table.id, self.make.id),
            [(make["id"], make["type"]) for make in found["make"]],
        )
        self.assertFalse(self.app.scan([self.product.barcode])["make"])
        product = self.app.product_to_make([self.table.barcode], self.make.id)
        self.assertEqual(product["id"], self.table.id)
        answer = self.app.new_order(product["id"], 3, self.make.id)
        order = self.env["mrp.production"].browse(answer["id"])
        self.assertEqual(
            (order.state, order.reservation_state, order.product_qty, order.user_id),
            ("confirmed", "assigned", 3, self.maker),
        )
        self.assertEqual(order.picking_type_id, self.make)
        for args, code in (
            ((self.product.id, 1), "bom"),
            ((self.table.id, 0), "zero"),
            ((self.table.id, "x"), "quantity"),
            ((999999999, 1), "gone"),
        ):
            with self.subTest(code=code):
                self.assertEqual(self.app.new_order(*args)["refused"], code)

    def test_barcode_of_the_type(self):
        """It opens a new order: the next scan is what is made."""
        self.make.barcode = "TYPE-MAKE"
        found = self.app.scan(["TYPE-MAKE"])
        self.assertEqual(
            (found["kind"], found["id"], found["code"], found["new"]),
            ("type", self.make.id, "mrp_operation", True),
        )

    def test_new_order_once(self):
        """Asked again after a lost answer it is the same order, and only for who asked."""
        args = (self.table.id, 3, self.make.id, "number-of-the-screen")
        answer = self.app.new_order(*args)
        self.assertEqual(self.app.new_order(*args), answer)
        orders = self.env["mrp.production"].search([("product_id", "=", self.table.id)])
        self.assertEqual(orders.ids, [answer["id"]])
        other = self.app.with_user(self.colleague).new_order(*args)
        self.assertEqual(other["refused"], "gone")
        # Refused is not made: the same number can be used for what is right.
        more = (self.table.id, 0, self.make.id, "second"), (*args[:3], "second")
        self.assertEqual(self.app.new_order(*more[0])["refused"], "zero")
        self.assertNotEqual(self.app.new_order(*more[1])["id"], answer["id"])

    def test_new_order_in_the_other_company(self):
        """With two companies open an order is of the company of its operation type."""
        company = self.env["res.company"].create({"name": "Second Company"})
        self.maker.company_ids |= company
        warehouse = self.env["stock.warehouse"].search(
            [("company_id", "=", company.id)], limit=1
        )
        make = warehouse.manu_type_id
        self.bom.company_id = False
        app = self.app.with_context(
            allowed_company_ids=[self.env.company.id, company.id]
        )
        found = app.product_to_make([self.table.barcode], make.id)
        self.assertEqual(found.get("id"), self.table.id)
        answer = app.new_order(self.table.id, 1, make.id)
        self.assertNotIn("refused", answer)
        order = self.env["mrp.production"].browse(answer["id"])
        self.assertEqual(
            (order.company_id, order.picking_type_id, order.location_src_id),
            (company, make, warehouse.lot_stock_id),
        )

    def test_new_order_of_nothing(self):
        """What no screen sends is refused, and not an error of the server."""
        for codes in ([], [""], [False]):
            self.assertEqual(self.app.product_to_make(codes)["refused"], "unknown")
        for args in (("x", 1), (self.table.id, 1, "x")):
            self.assertEqual(self.app.new_order(*args)["refused"], "gone")

    def test_new_order_in_the_right_warehouse(self):
        """With a second warehouse nobody guesses where; a bill of materials of one of them decides."""
        other = self.env["stock.warehouse"].create({"name": "Second", "code": "SEC"})
        made = self.app.scan([self.table.barcode])["make"]
        self.assertLessEqual(
            {self.make.id, other.manu_type_id.id}, {make["type"] for make in made}
        )
        self.assertTrue(all(make["where"] for make in made))
        for args in ((), (other.in_type_id.id,)):
            refused = self.app.new_order(self.table.id, 1, *args)
            self.assertEqual(refused["refused"], "type")
        answer = self.app.new_order(self.table.id, 1, other.manu_type_id.id)
        order = self.env["mrp.production"].browse(answer["id"])
        self.assertEqual(order.location_src_id, other.lot_stock_id)
        self.bom.picking_type_id = other.manu_type_id
        [make] = self.app.scan([self.table.barcode])["make"]
        self.assertEqual((make["type"], make["where"]), (other.manu_type_id.id, ""))
        answer = self.app.new_order(self.table.id, 1)
        order = self.env["mrp.production"].browse(answer["id"])
        self.assertEqual(order.picking_type_id, other.manu_type_id)

    def test_first_screen(self):
        order = self._order(qty=2, origin="SO-77")
        kind = next(
            kind for kind in self.app.home()["types"] if kind["id"] == self.make.id
        )
        self.assertEqual((kind["ready"], kind["waiting"]), (1, 0))
        [card] = self.app.transfers(self.make.id)["transfers"]
        self.assertEqual((card["id"], card["state"]), (order.id, "assigned"))
        for code in (order.name, "SO-77"):
            self.assertEqual(self.app.scan([code])["id"], order.id)
        for code in (self.product.barcode, self.lot.name):
            found = [card["id"] for card in self.app.scan([code])["transfers"]]
            self.assertIn(order.id, found)

    # -- scrap ---------------------------------------------------------------------------------

    def test_orders_of_a_subcontractor(self):
        """They are of an archived type and close with their receipt: nobody here scans them."""
        order = self._order(qty=2, origin="SO-78")
        self.assertEqual(
            [card["id"] for card in self.app.scan([self.product.barcode])["transfers"]],
            order.ids,
        )
        self.make.active = False
        self.assertEqual(self.app.scan([self.product.barcode])["transfers"], [])
        self.assertEqual(self.app.scan(["SO-78"])["kind"], "none")

    def test_scrap(self):
        order = self._order(qty=2)
        self._scan(order, self._add(self.product, 3))
        scrap = {**self._add(self.product, 2), "kind": "scrap"}
        [done] = self._scan(order, scrap)
        self.assertTrue(done["ok"], done)
        self.assertEqual(order.scrap_ids.mapped("scrap_qty"), [2])
        quants = self.env["stock.quant"].search(
            [("product_id", "=", self.product.id), ("location_id", "=", self.stock.id)]
        )
        self.assertEqual(sum(quants.mapped("quantity")), 98)
        # What was scanned still is, and what is asked is what it was.
        self.assertEqual(sum(self._lines(order, self.product).mapped("quantity")), 3)
        payload = self.app.open_document(order._name, order.id)
        demand = [
            move["demand"]
            for move in payload["moves"]
            if move["product"] == self.product.id
        ]
        self.assertEqual(demand, [8])
        self._scan(order, self._add(self.table, 2))
        self.assertTrue(self._close(order, components=True)["done"])
        self.assertEqual(self._used(order, self.product), 8)
        self.assertEqual(self._on_hand(self.product), 90)

    def test_scrap_of_a_lot(self):
        order = self._order(qty=2)
        [scan] = self._scan(order, self._add(self.lotted, 0.5, lot_name="GLUE-1"))
        glue = {**self._add(self.lotted, 1), "kind": "scrap"}
        [none, unknown, much, good] = self._scan(
            order,
            glue,
            {**glue, "lot_name": "GLUE-9"},
            {**glue, "lot_name": "GLUE-1", "qty": 20},
            {**glue, "lot_name": "GLUE-1"},
        )
        self.assertEqual(
            self._codes([none, unknown, much, good]), ["lot", "lot", "stock", "ok"]
        )
        self.assertTrue(self._lines(order, self.lotted).picked)
        self.assertEqual(self._codes(self._undo(order, scan)), ["ok"])
        for product, code in ((self.table, "scrap"), (self.other, "extra")):
            [refused] = self._scan(order, {**glue, "product": product.id})
            self.assertEqual(refused["code"], code)
