# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from unittest.mock import patch
from uuid import uuid4

from odoo.tests import tagged

from .common import BarcodeCase


@tagged("post_install", "-at_install")
class TestBooking(BarcodeCase):
    def test_scan_is_taken_once(self):
        """The answer got lost and the device sends again: counted once, with the same answer."""
        picking = self._transfer("incoming", (self.product, 5))
        scan = {"uid": uuid4().hex, "kind": "add", "product": self.product.id, "qty": 2}
        first = self.app.save(picking._name, picking.id, [scan])["results"][0]
        second = self.app.save(picking._name, picking.id, [scan])["results"][0]
        self.assertTrue(first["ok"] and second["ok"] and second["again"])
        self.assertEqual((self._picked(picking), self._waiting(picking)), (2, 3))

    def test_refused_scan_is_refused_again(self):
        """Also a refusal is remembered: what was told is what happened."""
        picking = self._transfer("incoming", (self.product, 1))
        scan = {"uid": uuid4().hex, "kind": "add", "product": self.product.id, "qty": 2}
        for _again in range(2):
            self.assertEqual(
                self.app.save(picking._name, picking.id, [scan])["results"][0]["code"],
                "over",
            )
        self.assertEqual(self._picked(picking), 0)

    def test_one_refusal_does_not_stop_the_rest(self):
        picking = self._transfer("incoming", (self.product, 5))
        results = self._scan(
            picking,
            {"product": self.product.id},
            {"product": self.other.id},
            {"product": self.product.id},
        )
        self.assertEqual(self._codes(results), ["ok", "extra", "ok"])
        self.assertEqual(self._picked(picking), 2)

    def test_receipt_and_backorder(self):
        picking = self._transfer("incoming", (self.product, 5))
        self._scan(picking, {"product": self.product.id, "qty": 3})
        asked = self.app.validate(picking._name, picking.id)
        self.assertEqual(
            (asked["ask"], asked["missing"][0]["qty"], picking.state),
            ("backorder", 2, "assigned"),
        )
        answer = self.app.validate(picking._name, picking.id, {"backorder": True})
        self.assertTrue(answer["done"])
        self.assertEqual(self._on_hand(self.product), 3)
        self.assertEqual(picking.backorder_ids.move_ids.product_uom_qty, 2)
        self.assertEqual(
            [transfer["id"] for transfer in answer["next"]], picking.backorder_ids.ids
        )

    def test_no_backorder_is_for_what_was_shown(self):
        """A colleague takes a scan back while the question is open: that is asked again."""
        picking = self._transfer("incoming", (self.product, 5), (self.other, 2))
        self._scan(picking, {"product": self.product.id, "qty": 5})
        [theirs] = self._scan(
            picking, {"product": self.other.id, "qty": 1}, user=self.mate
        )
        asked = self.app.validate(picking._name, picking.id)
        self.assertEqual([item["qty"] for item in asked["missing"]], [1])
        self._undo(picking, theirs, user=self.mate)
        answer = {"backorder": False, "sig": asked["sig"]}
        again = self.app.validate(picking._name, picking.id, answer)
        self.assertEqual([item["qty"] for item in again["missing"]], [2])
        self.assertEqual(picking.state, "assigned")
        answer["sig"] = again["sig"]
        self.assertTrue(self.app.validate(picking._name, picking.id, answer)["done"])

    def test_validate_twice(self):
        picking = self._transfer("incoming", (self.product, 1))
        self._scan(picking, {"product": self.product.id})
        self.assertTrue(self.app.validate(picking._name, picking.id)["done"])
        self.assertTrue(self.app.validate(picking._name, picking.id)["closed"])
        self.assertEqual(self._on_hand(self.product), 1)

    def test_nothing_scanned(self):
        """Odoo books everything when nothing was picked: here never without a yes."""
        picking = self._transfer("incoming", (self.product, 5))
        self.assertEqual(self.app.validate(picking._name, picking.id)["ask"], "all")
        self.assertEqual(picking.state, "assigned")
        picking.picking_type_id.pan_barcode_all = False
        self.assertEqual(
            self.app.validate(picking._name, picking.id, {"all": True})["refused"],
            "nothing",
        )
        self.assertEqual(self._on_hand(self.product), 0)

    def test_scan_on_a_closed_transfer(self):
        picking = self._transfer("incoming", (self.product, 5))
        picking.button_validate()
        results = self._scan(picking, {"product": self.product.id})
        self.assertEqual(self._codes(results), ["closed"])
        self.assertEqual(self._on_hand(self.product), 5)
        picking = self._transfer("incoming", (self.product, 5))
        picking_id = picking.id
        picking.unlink()
        answer = self.app.save(
            "stock.picking",
            picking_id,
            [{"uid": uuid4().hex, "kind": "add", "product": self.product.id, "qty": 1}],
        )
        self.assertEqual(answer["results"][0]["code"], "gone")

    def test_reservation_follows_what_was_taken(self):
        """Taken from B where A was reserved: A is free again and B is not left reserved."""
        self._put(self.product, 5, self.shelf_a)
        picking = self._transfer("outgoing", (self.product, 3))
        self._put(self.product, 5, self.shelf_b)
        self._scan(
            picking, {"product": self.product.id, "qty": 2, "location": self.shelf_b.id}
        )
        self.assertEqual(
            (
                self._on_hand(self.product, self.shelf_a),
                self._on_hand(self.product, self.shelf_b),
            ),
            (4, 3),
        )
        self.app.validate(picking._name, picking.id, {"backorder": False})
        self.assertEqual(
            (
                self._on_hand(self.product, self.shelf_a),
                self._on_hand(self.product, self.shelf_b),
            ),
            (5, 3),
        )

    def test_undo_puts_back_what_was_reserved(self):
        self._put(self.product, 5, self.shelf_a)
        picking = self._transfer("outgoing", (self.product, 3))
        piece = {"product": self.product.id, "location": self.shelf_a.id}
        _first, last = self._scan(picking, {**piece, "qty": 2}, piece)
        self._undo(picking, last)
        self.assertEqual((self._picked(picking), self._waiting(picking)), (2, 1))
        self.assertEqual(self._on_hand(self.product, self.shelf_a), 2)
        # Taken back once, also when it is asked twice.
        self.assertEqual(self._codes(self._undo(picking, last)), ["changed"])
        self.assertEqual(self._picked(picking), 2)
        self.assertEqual(
            self._codes(self._scan(picking, {**piece, "qty": -1})), ["zero"]
        )

    def test_typing_over_somebody_else(self):
        picking = self._transfer("incoming", (self.product, 50))
        self._scan(picking, {"product": self.product.id, "qty": 3})
        typed = {"kind": "set", "product": self.product.id, "qty": 10}
        self.assertEqual(
            self._codes(self._scan(picking, {**typed, "base": 1})), ["changed"]
        )
        self.assertEqual(self._picked(picking), 3)
        self.assertEqual(self._codes(self._scan(picking, {**typed, "base": 3})), ["ok"])
        self.assertEqual(self._picked(picking), 10)

    def test_lots_and_serials(self):
        picking = self._transfer("incoming", (self.lotted, 3), (self.serial, 2))
        results = self._scan(
            picking,
            {"product": self.lotted.id, "lot_name": "L1", "qty": 2},
            {"product": self.lotted.id, "lot_name": "L2"},
            {"product": self.serial.id, "lot_name": "S1"},
            {"product": self.serial.id, "lot_name": "S1"},
            {"product": self.serial.id, "lot_name": "S2", "qty": 2},
            {"product": self.serial.id, "lot_name": self.product.barcode},
        )
        self.assertEqual(
            self._codes(results), ["ok", "ok", "ok", "serial", "serial", "lot"]
        )
        self._scan(picking, {"product": self.serial.id, "lot_name": "S2"})
        self.assertTrue(self.app.validate(picking._name, picking.id)["done"])
        lots = self.env["stock.lot"].search(
            [("product_id", "in", (self.lotted | self.serial).ids)]
        )
        self.assertEqual(
            {lot.name: lot.product_qty for lot in lots},
            {"L1": 2, "L2": 1, "S1": 1, "S2": 1},
        )

    def test_lot_missing(self):
        """Odoo's own refusal comes through, and nothing is booked."""
        picking = self._transfer("incoming", (self.lotted, 3))
        self._scan(picking, {"product": self.lotted.id, "qty": 3})
        answer = self.app.validate(picking._name, picking.id)
        self.assertEqual((answer["refused"], picking.state), ("error", "assigned"))

    def test_unknown_lot_on_a_delivery(self):
        self._put(
            self.lotted,
            5,
            lot_id=self.env["stock.lot"].create(
                {"name": "L1", "product_id": self.lotted.id}
            ),
        )
        picking = self._transfer("outgoing", (self.lotted, 1))
        self.assertEqual(
            self._codes(
                self._scan(picking, {"product": self.lotted.id, "lot_name": "L9"})
            ),
            ["lot"],
        )

    def test_box_in_another_unit(self):
        dozen = self.env.ref("uom.product_uom_dozen")
        self.product.uom_ids = dozen
        picking = self._transfer("incoming", (self.product, 24))
        self._scan(
            picking,
            {"product": self.product.id, "uom": dozen.id, "qty": 1},
            {"product": self.product.id, "qty": 2},
        )
        self.assertEqual((self._picked(picking), self._waiting(picking)), (14, 10))
        kilo = self.env.ref("uom.product_uom_kgm")
        self.assertEqual(
            self._codes(
                self._scan(picking, {"product": self.product.id, "uom": kilo.id})
            ),
            ["unit"],
        )

    def test_place_only_what_was_scanned(self):
        """Two people on one receipt: my location is for my scans, not for a colleague's."""
        picking = self._transfer("incoming", (self.product, 10))
        mine = self._scan(picking, {"product": self.product.id, "qty": 2})
        self._scan(picking, {"product": self.product.id, "qty": 3}, user=self.mate)
        self.assertEqual(self._codes(self._place(picking, self.shelf_a, *mine)), ["ok"])
        self.app.validate(picking._name, picking.id, {"backorder": False})
        self.assertEqual(self._on_hand(self.product, self.shelf_a), 2)
        self.assertEqual(self._on_hand(self.product), 5)

    def test_put_away_rule_does_not_move_a_scanned_place(self):
        self.env["stock.putaway.rule"].create(
            {
                "product_id": self.product.id,
                "location_in_id": self.stock.id,
                "location_out_id": self.shelf_b.id,
            }
        )
        picking = self._transfer("incoming", (self.product, 2))
        placed = {"dest": self.shelf_a.id, "placed": True}
        mine = self._scan(picking, {"product": self.product.id, "qty": 2, **placed})
        self._scan(picking, {"kind": "pack", "name": "PUT", "of": self._uids(mine)})
        self.app.validate(picking._name, picking.id)
        package = self.env["stock.package"].search([("name", "=", "PUT")])
        self.assertEqual(
            (package.location_id, package.quant_ids.quantity), (self.shelf_a, 2)
        )

    def test_goods_that_start_somewhere_else(self):
        """A subcontractor's goods are on a receipt, and come from the location on their move."""
        picking = self._transfer("incoming", (self.product, 5), (self.other, 5))
        move = picking.move_ids.filtered(lambda one: one.product_id == self.product)
        elsewhere = self.env["stock.location"].create({"name": "Subcontracting"})
        self._put(self.product, 5, elsewhere)
        move.location_id = move.move_line_ids.location_id = elsewhere
        first, second = self._scan(
            picking,
            {"product": self.product.id, "location": self.vendors.id},
            {"product": self.product.id, "location": elsewhere.id},
        )
        bolts = {"product": self.product.id, "location": elsewhere.id}
        typed = {**bolts, "dest": self.stock.id, "kind": "set", "qty": 4, "base": 2}
        results = [first, second, *self._scan(picking, typed)]
        results += self._scan(picking, {"product": self.other.id})
        self.assertEqual(self._codes(results), ["ok"] * 4)
        nuts = {"product": self.other.id, "location": elsewhere.id}
        self.assertEqual(self._codes(self._scan(picking, nuts)), ["location"])
        lines = picking.move_line_ids.filtered("picked")
        self.assertEqual(
            {(line.product_id, line.location_id, line.quantity) for line in lines},
            {(self.product, elsewhere, 4), (self.other, self.vendors, 1)},
        )
        self.app.validate(picking._name, picking.id, {"backorder": True})
        quant = self.env["stock.quant"]._gather(self.product, elsewhere)
        self.assertEqual(sum(quant.mapped("quantity")), 1)

    def test_whole_package(self):
        package = self.env["stock.package"].create({"name": "BOX"})
        self._put(self.product, 4, package_id=package)
        self._put(self.other, 1, package_id=package)
        picking = self._transfer("outgoing", (self.product, 4), (self.other, 1))
        take = {"kind": "take", "package": package.id}
        self.assertEqual(
            self._codes(self._scan(picking, take, take)), ["ok", "package"]
        )
        self.assertTrue(self.app.validate(picking._name, picking.id)["done"])
        self.assertEqual(package.location_id, self.customers)
        self.assertEqual(sum(package.quant_ids.mapped("quantity")), 5)

    def test_a_package_that_something_was_put_in_stays(self):
        """It cannot stay where it stands and go along: that was only told when validating."""
        shelf = self.env["stock.location"].create(
            {"name": "Shelf", "location_id": self.stock.id}
        )
        package = self.env["stock.package"].create({"name": "BOX"})
        self._put(self.product, 3, location=shelf, package_id=package)
        self._put(self.product, 5)
        picking = self._transfer("internal")
        one = {"product": self.product.id, "yes": ["add"]}
        [scanned] = self._scan(picking, one)
        pack = {"kind": "pack", "package": package.id, "of": [scanned["uid"]]}
        take = {"kind": "take", "package": package.id, "yes": ["add"]}
        self.assertEqual(
            self._codes(self._scan(picking, pack, take)), ["ok", "package"]
        )
        self.assertTrue(self.app.validate(picking._name, picking.id)["done"])
        self.assertEqual(package.location_id, shelf)
        self.assertEqual(sum(package.quant_ids.mapped("quantity")), 4)

    def test_return(self):
        self._put(self.product, 2)
        picking = self._transfer("outgoing", (self.product, 2))
        self.assertEqual(self.app.make_return(picking.id)["refused"], "open")
        self.app.validate(picking._name, picking.id, {"all": True})
        back = self.env["stock.picking"].browse(self.app.make_return(picking.id)["id"])
        self._scan(back, {"product": self.product.id, "qty": 2})
        self.assertTrue(self.app.validate(back._name, back.id)["done"])
        self.assertEqual(self._on_hand(self.product), 2)

    def test_two_moves_of_one_product(self):
        """Two order lines of the same product: filled one after the other, and only the last over."""
        picking = self._transfer("incoming", (self.product, 2), (self.product, 3))
        moves = picking.move_ids
        self._scan(picking, {"product": self.product.id, "qty": 4})
        self.assertEqual(
            sum(moves.move_line_ids.filtered("picked").mapped("quantity")), 4
        )
        self.assertEqual(
            self._codes(self._scan(picking, {"product": self.product.id, "qty": 2})),
            ["over"],
        )
        self._scan(picking, {"product": self.product.id, "qty": 2, "yes": ["over"]})
        self.assertTrue(self.app.validate(picking._name, picking.id)["done"])
        self.assertEqual(self._on_hand(self.product), 6)

    def test_question_of_another_app(self):
        """Its screen opens as behind Odoo's own button, which adds the views; nothing is done yet."""
        picking = self._transfer("incoming", (self.product, 1))
        self._scan(picking, {"product": self.product.id, "qty": 1})
        action = {
            "type": "ir.actions.act_window",
            "name": "Check",
            "res_model": "res.partner",
            "view_mode": "form",
            "target": "new",
        }
        with patch.object(
            type(picking), "button_validate", autospec=True, return_value=action
        ):
            answer = self.app.validate(picking._name, picking.id)
        self.assertFalse(answer["done"])
        self.assertEqual(answer["action"]["views"], [(False, "form")])
        self.assertEqual(answer["action"]["target"], "new")

    def test_command_sheet(self):
        html = (
            self.env["ir.actions.report"]
            ._render_qweb_html("pan_barcode.command_sheet", self.env.company.ids)[0]
            .decode()
        )
        for code in ("OBTVALI", "OBTPACK", "OBTYESS", "OCDDISC", "OBTRETU"):
            self.assertIn(code, html)
