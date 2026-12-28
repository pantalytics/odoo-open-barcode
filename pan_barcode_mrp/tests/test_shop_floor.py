# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from uuid import uuid4

from odoo import Command
from odoo.tests import tagged

from .common import OrderCase


@tagged("post_install", "-at_install", "-standard", "beside_shop_floor")
class TestShopFloor(OrderCase):
    """Next to the tablets of Open Manufacturing. Not in the ordinary run: that app is not a dependency. With it
    installed: --test-tags beside_shop_floor -i pan_barcode_mrp,pan_quality_mrp,pan_shop_floor_quality"""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.center = cls.env["mrp.workcenter"].create({"name": "Bench"})
        cls.bom.operation_ids = [
            Command.create({"name": "Assemble", "workcenter_id": cls.center.id})
        ]
        cls.bom.bom_line_ids.operation_id = cls.bom.operation_ids
        cls.ann, cls.bob = cls.env["hr.employee"].create(
            [
                {"name": name, "user_id": user.id}
                for name, user in (("Ann", cls.maker), ("Bob", cls.colleague))
            ]
        )

    def _tap(self, order, kind, **values):
        op = {
            "uid": str(uuid4()),
            "kind": kind,
            "workorder": order.workorder_ids.id,
            **values,
        }
        floor = self.env["pan.shop.floor"].with_user(self.colleague)
        [result] = floor.run([op])["results"]
        self.env.invalidate_all()
        return result

    def _point(self, **vals):
        return self.env["pan.quality.point"].create(
            {"title": "Look", "test_type": "pass_fail", **vals}
        )

    def _pass(self, checks):
        self.assertTrue(checks)
        checks.write({"state": "pass"})

    def test_one_order_two_screens(self):
        """Components with the scanner, the work on the tablet, the finished product with the scanner."""
        order = self._order(qty=3)
        scans = [
            self._add(self.product, 13),
            self._add(self.lotted, 1.5, lot_name="GLUE-1"),
        ]
        results = self._scan(order, *({**scan, "yes": ["over"]} for scan in scans))
        self.assertEqual(self._codes(results), ["ok", "ok"])
        done = self._tap(order, "done", qty=3, seen=0)
        self.assertTrue(done["ok"], done)
        self.assertEqual(sum(self._lines(order, self.product).mapped("quantity")), 13)
        # The tablet said 3: the scanner shows them, and puts them on a shelf.
        self.app.open_document(order._name, order.id)
        line = self._lines(order, self.table)
        self.assertEqual((line.quantity, order.qty_producing), (3, 3))
        done = self._close(order, more=True)
        self.assertTrue(done.get("done"), done)
        self.assertEqual(self._used(order, self.product), 13)
        self.assertEqual(self._on_hand(self.table), 3)

    def test_closed_on_the_tablet(self):
        """What was scanned is what is booked, also when the tablet closes the order."""
        order = self._order(qty=2)
        [table, *_rest] = self._scan(
            order,
            self._add(self.table, 2),
            {**self._add(self.product, 9), "yes": ["over"]},
            self._add(self.lotted, 1, lot_name="GLUE-1"),
        )
        self._place(order, self.shelf_a, table)
        self.assertTrue(self._tap(order, "done", qty=2, seen=0, yes=["more"])["ok"])
        closed = self._tap(order, "close", yes=["consumption"])
        self.assertTrue(closed["ok"], closed)
        self.assertEqual(order.state, "done")
        self.assertEqual(self._used(order, self.product), 9)
        self.assertEqual(self._on_hand(self.table, self.shelf_a), 2)

    def test_work_orders_first(self):
        """A scan does not finish the work of a tablet."""
        order = self._order(qty=2)
        self._scan(order, self._add(self.table, 2))
        refused = self._close(order, components=True)
        self.assertEqual(refused["refused"], "steps")
        self.assertIn("Assemble", refused["message"])
        self.assertNotEqual(order.workorder_ids.state, "done")
        self.assertFalse(self._lines(order, self.product))

    def test_allowed_operators(self):
        order = self._order(qty=2)
        before = self._scan(order, self._add(self.product))
        self.env.company.pan_shop_floor_sign_in = True
        self.center.pan_employee_ids = self.bob
        scans = (self._add(self.product), self._add(self.table))
        results = self._scan(order, *scans)
        self.assertEqual(self._codes(results), ["worker", "worker"])
        self.assertIn("Bench", results[0]["message"])
        self.assertEqual(order.qty_producing, 0)
        results = self._scan(order, *scans, user=self.colleague)
        self.assertEqual(self._codes(results), ["ok", "ok"])
        # Not scrap, not undo and not Validate either.
        refused = self._scan(
            order,
            {**scans[0], "kind": "scrap"},
            {"kind": "undo", "of": self._uids(before)},
        )
        self.assertEqual(self._codes(refused), ["worker", "worker"])
        self.assertFalse(order.scrap_ids)
        self.assertEqual(self._close(order, components=True)["refused"], "steps")
        less = {"yes": ["less"], "operator": self._badge()}
        done = self._tap(order, "done", qty=2, seen=0, **less)
        self.assertTrue(done["ok"], done)
        refused = self._close(order, components=True)
        self.assertEqual(refused.get("refused"), "worker", refused)
        done = self._close(order, components=True, user=self.colleague)
        self.assertTrue(done.get("done"), done)

    def _badge(self):
        self.bob.barcode = "BOB"
        floor = self.env["pan.shop.floor"].with_user(self.colleague)
        return floor.sign_in("BOB")["pass"]

    def test_step_of_a_work_order(self):
        self._point(operation_id=self.bom.operation_ids.id)
        order = self._order(qty=1)
        self._scan(order, self._add(self.table))
        self.assertEqual(self._tap(order, "done", qty=1, seen=0)["code"], "steps")
        self.assertEqual(self._close(order, components=True)["refused"], "steps")
        self._pass(order.sudo().pan_check_ids)
        done = self._tap(order, "done", qty=1, seen=0, yes=["less"])
        self.assertTrue(done["ok"], done)
        # Less was used, said the tablet: not asked again.
        done = self._close(order)
        self.assertTrue(done.get("done"), done)
        self.assertEqual(self._used(order, self.lotted), 0)

    def test_check_of_the_order(self):
        """A required check of the order itself: the scanner shows it, and the order waits as it was."""
        self.bom.operation_ids = [Command.clear()]
        self._point(picking_type_ids=self.make.ids, product_ids=self.table.ids)
        order = self._order(qty=2)
        self._scan(order, self._add(self.table, 1), self._add(self.product, 3))
        answers = {"components": True, "backorder": True}
        asked = self._close(order, **answers)
        self.assertFalse(asked.get("done"), asked)
        self.assertTrue(asked.get("action") or asked.get("refused"), asked)
        self.assertNotEqual(order.state, "done")
        self.assertEqual(self._on_hand(self.table), 0)
        self._pass(order.sudo().pan_check_ids)
        done = self._close(order, **answers)
        self.assertTrue(done.get("done"), done)
        self.assertEqual(self._on_hand(self.table), 1)
        self.assertEqual(self._used(order, self.product), 4)

    def test_failed_check(self):
        self.bom.operation_ids = [Command.clear()]
        self._point(picking_type_ids=self.make.ids, product_ids=self.table.ids)
        order = self._order(qty=1)
        self._scan(order, self._add(self.table))
        order._pan_sync_checks()
        order.sudo().pan_check_ids.write({"state": "fail"})
        for _i in range(2):
            answer = self._close(order, components=True)
            self.assertFalse(answer.get("done"), answer)
        self.assertNotEqual(order.state, "done")
        self.assertEqual(self._on_hand(self.table), 0)
