# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from uuid import uuid4

from odoo.tests import tagged

from .common import OrderCase


@tagged("post_install", "-at_install")
class TestOrder(OrderCase):
    """Scanning on an order: every scan is a move line, and the order says the same."""

    def test_both_sides(self):
        order = self._order(qty=2)
        results = self._scan(
            order,
            self._add(self.product, 3),
            self._add(self.lotted, 1, lot_name="GLUE-1"),
            self._add(self.table, 1),
        )
        self.assertEqual(self._codes(results), ["ok"] * 3)
        bolt, table = (
            self._lines(order, product) for product in (self.product, self.table)
        )
        production = order.production_location_id
        self.assertEqual(bolt.location_id, self.stock)
        self.assertEqual(bolt.location_dest_id, production)
        self.assertEqual(table.location_id, production)
        self.assertEqual(table.location_dest_id, self.stock)
        self.assertEqual((order.qty_producing, order.state), (1, "progress"))
        # Odoo counts a picked line as produced. It is not: the order is open.
        self.assertEqual(order.qty_produced, 0)
        self.assertEqual(sorted(order.move_raw_ids.mapped("unit_factor")), [0.5, 4])
        self.assertTrue(all(order.move_raw_ids.mapped("manual_consumption")))
        # What is left still waits, reserved.
        self.assertEqual(self._waiting_of(order, self.product), 5)
        self.assertEqual(self._waiting_of(order, self.table), 1)

    def _waiting_of(self, order, product):
        moves = order.move_raw_ids | order.move_finished_ids
        lines = moves.move_line_ids.filtered(
            lambda line: line.product_id == product and not line.picked
        )
        return sum(lines.mapped("quantity_product_uom"))

    def test_undo(self):
        order = self._order(qty=2)
        bolt = self._scan(order, self._add(self.product, 3))
        table = self._scan(order, self._add(self.table, 1))
        self.assertEqual(self._codes(self._undo(order, *table)), ["ok"])
        self.assertEqual(order.qty_producing, 0)
        self._undo(order, *bolt)
        raw = order.move_raw_ids.filtered(lambda move: move.product_id == self.product)
        self.assertEqual((raw.picked, raw.manual_consumption), (False, False))
        self.assertEqual(self._waiting_of(order, self.product), 8)
        self.assertEqual(self._waiting_of(order, self.table), 2)

    def test_once(self):
        """Sent again, a scan of the finished product counts once."""
        order = self._order(qty=3)
        op = {"uid": uuid4().hex, "kind": "add", **self._add(self.table)}
        for _i in range(2):
            self.app.save(order._name, order.id, [op])
        self.assertEqual(order.qty_producing, 1)

    def test_extra_and_over(self):
        order = self._order(qty=1)
        extra, over = self._add(self.other), self._add(self.product, 5)
        self.assertEqual(self._codes(self._scan(order, extra, over)), ["extra", "over"])
        self._put(self.other, 5)
        good = self._scan(order, {**extra, "yes": ["extra"]}, {**over, "yes": ["over"]})
        self.assertEqual(self._codes(good), ["ok", "ok"])
        move = order.move_raw_ids.filtered(lambda move: move.product_id == self.other)
        self.assertEqual((move.product_uom_qty, move.quantity), (0, 1))
        self._undo(order, good[0])
        self.assertFalse(move.exists())

    def test_strict(self):
        """Blocked by the bill of materials: a yes does not help. The product itself is asked as ever."""
        self.bom.consumption = "strict"
        order = self._order(qty=1)
        results = self._scan(
            order,
            {**self._add(self.other), "yes": ["extra", "stock"]},
            {**self._add(self.product, 5), "yes": ["over"]},
            {**self._add(self.table, 2), "yes": ["over"]},
        )
        self.assertEqual(self._codes(results), ["extra", "over", "ok"])

    def test_component_lots(self):
        order = self._order(qty=4)
        other = self._lot(self.lotted, "GLUE-2")
        self._put(self.lotted, 5, lot_id=other)
        results = self._scan(
            order,
            self._add(self.lotted, 1, lot_name="GLUE-9"),
            self._add(self.lotted, 1, lot_name="GLUE-2"),
            self._add(self.lotted, 1, lot_name="GLUE-2", yes=["lot"]),
            self._add(self.lotted, 1, lot_name="GLUE-1"),
        )
        self.assertEqual(self._codes(results), ["lot", "lot", "ok", "ok"])
        # Made here, when the operation type says that components can have new lots.
        self.make.use_create_components_lots = True
        [new] = self._scan(
            order,
            self._add(self.lotted, 1, lot_name="GLUE-9", yes=["lot", "over", "stock"]),
        )
        self.assertTrue(new["ok"], new)
        self._undo(order, new)
        self.assertFalse(self.lot.search([("name", "=", "GLUE-9")]))

    def test_product_lot(self):
        made = self._product("Paint", tracking="lot")
        self._bom(made, (self.product, 1))
        order = self._order(made, 5)
        [none, one] = self._scan(
            order, self._add(made), self._add(made, 2, lot_name="P-1")
        )
        self.assertEqual(self._codes([none, one]), ["lot", "ok"])
        # There now, not only at the end: a quality check can be about it.
        self.assertEqual(order.lot_producing_ids.name, "P-1")
        [again, second] = self._scan(
            order,
            self._add(made, 1, lot_name="P-1"),
            self._add(made, 1, lot_name="P-2"),
        )
        self.assertEqual(self._codes([again, second]), ["ok", "lot"])
        self.assertEqual(order.qty_producing, 3)
        self._undo(order, again)
        self.assertEqual(order.lot_producing_ids.name, "P-1")
        self._undo(order, one)
        self.assertFalse(order.lot_producing_ids)
        self.assertFalse(self.lot.search([("name", "=", "P-1")]))

    def test_lot_of_the_office_stays(self):
        made = self._product("Paint", tracking="lot")
        self._bom(made, (self.product, 1))
        order = self._order(made, 5)
        order.lot_producing_ids = lot = self._lot(made, "OFFICE")
        [scan] = self._scan(order, self._add(made, 1, lot_name="OFFICE"))
        self._undo(order, scan)
        self.assertEqual(order.lot_producing_ids, lot)
        self.assertEqual(order.qty_producing, 0)

    def test_product_serials(self):
        """The serial numbers are on the order; twice, or one that is in stock already, is refused."""
        self._bom(self.serial, (self.product, 1))
        order = self._order(self.serial, 3)
        self._put(self.serial, 1, lot_id=self._lot(self.serial, "S-9"))
        results = self._scan(
            order, *(self._add(self.serial, 1, lot_name=f"S-{n}") for n in (1, 2, 2, 9))
        )
        self.assertEqual(self._codes(results), ["ok", "ok", "serial", "serial"])
        self.assertEqual(
            (sorted(order.lot_producing_ids.mapped("name")), order.qty_producing),
            (["S-1", "S-2"], 2),
        )
        # The screen knows what is in stock, and has to refuse it without asking.
        payload = self.app.open_document(order._name, order.id)
        self.assertIn("already in stock", str(payload["serials"]))

    def test_next_number(self):
        made = self._product("Paint", tracking="lot")
        self._bom(made, (self.product, 1))
        order = self._order(made, 5)
        document = (order._name, order.id)
        name = self.app.next_lot(*document, made.id)["name"]
        self.assertTrue(name)
        self.assertFalse(order.lot_producing_ids)
        self._scan(order, self._add(made, 1, lot_name=name))
        self.assertEqual(self.app.next_lot(*document, made.id)["name"], name)
        self.assertEqual(
            self.app.next_lot(*document, self.product.id)["refused"], "extra"
        )

    def test_place_and_pack(self):
        """Only what is made is put away: a component is used up."""
        order = self._order(qty=2)
        bolt, table = self._scan(order, self._add(self.product), self._add(self.table))
        self.assertEqual(
            self._codes(self._place(order, self.shelf_a, bolt)), ["location"]
        )
        self.assertEqual(self._codes(self._place(order, self.shelf_a, table)), ["ok"])
        self._scan(order, {"kind": "pack", "name": "BOX", "of": [table["uid"]]})
        line = self._lines(order, self.table)
        self.assertEqual(
            (line.location_dest_id, line.result_package_id.name),
            (self.shelf_a, "BOX"),
        )
        self.assertFalse(self._lines(order, self.product).result_package_id)
        # Loose: everything that is not in a package yet, but for the components.
        self._scan(order, self._add(self.table))
        loose = {"kind": "pack", "name": "BOX2", "loose": {str(self.table.id): 1}}
        self.assertEqual(self._codes(self._scan(order, loose)), ["ok"])

    def test_whole_package(self):
        package = self.env["stock.package"].create({"name": "CRATE"})
        self._put(self.product, 8, self.shelf_a, package_id=package)
        order = self._order(qty=2)
        take = {
            "kind": "take",
            "package": package.id,
            "seen": {str(self.product.id): 8},
        }
        [taken, again] = self._scan(order, take, take)
        self.assertEqual(self._codes([taken, again]), ["ok", "package"])
        line = self._lines(order, self.product)
        self.assertEqual((line.quantity, line.package_id), (8, package))
        self.assertFalse(line.result_package_id)
        done = self._close(order, all=True, components=True)
        self.assertTrue(done.get("done"), done)
        self.assertFalse(package.quant_ids.filtered("quantity"))
        self._put(self.table, 1, package_id=package)
        order = self._order(qty=2)
        table = {**take, "seen": None}
        self.assertEqual(self._codes(self._scan(order, table)), ["package"])

    def test_both_in_and_out(self):
        self._bom(self.other, (self.product, 2), made=[(self.product, 1)])
        order = self._order(self.other, 1)
        self.assertEqual(
            self._codes(self._scan(order, self._add(self.product))), ["both"]
        )

    def test_the_order_changed_elsewhere(self):
        """The form or a tablet says how many are made: the lines follow, and the scans are nobody's."""
        order = self._order(qty=10)
        first = self._scan(order, self._add(self.table, 4))
        order.qty_producing = 7
        payload = self.app.open_document(order._name, order.id)
        line = self._lines(order, self.table)
        self.assertEqual(sum(line.mapped("quantity")), 7)
        self.assertEqual(payload["booked"], {})
        self.assertEqual(self._codes(self._undo(order, *first)), ["changed"])
        order.qty_producing = 2
        self._scan(order, self._add(self.table))
        self.assertEqual(order.qty_producing, 3)
        self.assertEqual(self._waiting_of(order, self.table), 7)

    def test_the_serials_changed_elsewhere(self):
        self._bom(self.serial, (self.product, 1))
        order = self._order(self.serial, 3)
        self._scan(order, self._add(self.serial, 1, lot_name="S-1"))
        order.lot_producing_ids = self._lot(self.serial, "S-2")
        self.app.open_document(order._name, order.id)
        self.assertEqual(self._lines(order, self.serial).lot_id.name, "S-2")

    def test_seen_by_the_other_screen(self):
        order = self._order(qty=2)
        sig = self.app.open_document(order._name, order.id)["sig"]
        self.assertFalse(self.app.check(order._name, order.id, sig))
        self._scan(order, self._add(self.table), user=self.colleague)
        self.assertTrue(self.app.check(order._name, order.id, sig))

    def test_draft(self):
        """Opening changes nothing; the first scan confirms the order."""
        order = self.env["mrp.production"].create(
            {"product_id": self.table.id, "product_qty": 2}
        )
        self.app.open_document(order._name, order.id)
        self.assertEqual(order.state, "draft")
        self._scan(order, self._add(self.table))
        self.assertEqual((order.state, order.qty_producing), ("progress", 1))

    def test_dozens(self):
        """An order in dozens, scanned by the piece: 7 pieces are 7, also when they are 0.58 dozen."""
        dozen = self.env.ref("uom.product_uom_dozen")
        order = self._order(qty=1, product_uom_id=dozen.id)
        self._scan(order, self._add(self.table, 7))
        self.app.open_document(order._name, order.id)
        self.assertEqual(sum(self._lines(order, self.table).mapped("quantity")), 7)
        done = self._close(order, components=True, backorder=False)
        self.assertTrue(done.get("done"), done)
        self.assertEqual(self._on_hand(self.table), 7)
        self.assertEqual(self._used(order, self.product), 28)

    def test_the_office_asks_for_another_quantity(self):
        """What is asked changes, not what was scanned: Odoo alone would take the order for made."""
        order = self._order(qty=10)
        first = self._scan(order, self._add(self.table, 3), self._add(self.product, 5))
        for asked in (12, 2):
            with self.subTest(asked=asked):
                self.env["change.production.qty"].create(
                    {"mo_id": order.id, "product_qty": asked}
                ).change_prod_qty()
                self.app.open_document(order._name, order.id)
                self.assertEqual((order.product_qty, order.qty_producing), (asked, 3))
                table = self._lines(order, self.table)
                self.assertEqual(sum(table.mapped("quantity")), 3)
                bolts = self._lines(order, self.product)
                self.assertEqual(sum(bolts.mapped("quantity")), 5)
                self.assertFalse(self._lines(order, self.lotted))
        self.assertEqual(self._codes(self._undo(order, first[0])), ["ok"])
        self.assertEqual(order.qty_producing, 0)

    def test_the_quantity_of_an_order_in_the_form(self):
        """Without scans the wizard does what it does without this app."""
        order = self._order(qty=10)
        order.qty_producing = 4
        self.env["change.production.qty"].create(
            {"mo_id": order.id, "product_qty": 12}
        ).change_prod_qty()
        self.assertEqual(order.qty_producing, 12)

    def test_the_lot_changed_elsewhere(self):
        """Another number for the same pieces: they stay on their shelf, and can be undone."""
        self._bom(self.lotted, (self.product, 1))
        order = self._order(self.lotted, 5)
        first = self._scan(order, self._add(self.lotted, 3, lot_name="L-1"))
        self._place(order, self.shelf_b, *first)
        order.lot_producing_ids = self._lot(self.lotted, "L-2")
        self.app.open_document(order._name, order.id)
        line = self._lines(order, self.lotted)
        self.assertEqual(
            (line.lot_id.name, line.location_dest_id, line.quantity),
            ("L-2", self.shelf_b, 3),
        )
        self.assertEqual(self._codes(self._undo(order, *first)), ["ok"])
        self.assertFalse(self._lines(order, self.lotted))

    def test_a_kit_is_not_a_component(self):
        """Odoo puts the parts of a kit on an order, never the kit."""
        kit = self._product("Kit")
        self._bom(kit, (self.other, 2), type="phantom")
        order = self._order(qty=1)
        [result] = self._scan(order, self._add(kit, yes=["extra", "stock"]))
        self.assertEqual(result["code"], "extra")
        self.assertIn("is a kit", result["message"])
        self.assertNotIn(self.other, order.move_raw_ids.product_id)
