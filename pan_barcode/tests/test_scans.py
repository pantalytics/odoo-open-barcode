# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
import runpy
from pathlib import Path
from uuid import uuid4

from odoo.exceptions import AccessError
from odoo.tests import tagged

from .common import BarcodeCase


@tagged("post_install", "-at_install")
class TestScans(BarcodeCase):
    """What comes after a scan names that scan: undo, location, package."""

    def _package(self, name, parent=None):
        vals = {"name": name, "parent_package_id": parent and parent.id}
        return self.env["stock.package"].create(vals)

    def _done(self, picking, **answers):
        answer = self.app.validate(picking._name, picking.id, answers)
        self.assertTrue(answer.get("done"), answer)

    def test_undo_of_a_refused_scan(self):
        """It booked nothing: the piece on the line is a colleague's and stays."""
        picking = self._transfer("incoming", (self.product, 1))
        self._scan(picking, {"product": self.product.id}, user=self.mate)
        mine = self._scan(picking, {"product": self.product.id})
        self.assertEqual(self._codes(mine), ["over"])
        self.assertEqual(self._codes(self._undo(picking, *mine)), ["ok"])
        self.assertEqual(self._picked(picking), 1)

    def test_a_scan_of_a_colleague_is_theirs(self):
        picking = self._transfer("incoming", (self.product, 5))
        theirs = self._scan(picking, {"product": self.product.id}, user=self.mate)
        self._undo(picking, *theirs)
        self.assertEqual(
            self._codes(self._place(picking, self.shelf_a, *theirs)), ["empty"]
        )
        self.assertEqual(self._picked(picking), 1)

    def test_a_number_counts_once_for_everybody(self):
        """What waits on a device goes out with the next login, and once more with its own."""
        picking = self._transfer("incoming", (self.product, 5))
        scan = {"uid": uuid4().hex, "product": self.product.id}
        self._scan(picking, scan, user=self.mate)
        [again] = self._scan(picking, scan)
        self.assertTrue(again["ok"] and again["again"])
        self.assertEqual(self._picked(picking), 1)
        with self.assertRaises(AccessError):
            self.app.save(
                picking._name,
                picking.id,
                [
                    {
                        "uid": uuid4().hex,
                        "kind": "add",
                        "product": self.product.id,
                        "qty": 1,
                    }
                ],
                None,
                self.mate.id,
            )

    def test_the_answer_says_what_was_booked(self):
        picking = self._transfer("incoming", (self.product, 5))
        [answer] = self._scan(picking, {"product": self.product.id, "qty": 4})
        self.assertEqual([piece["qty"] for piece in answer["booked"]], [4])
        self.assertEqual({piece["dest"] for piece in answer["booked"]}, {self.stock.id})
        [placed] = self._place(picking, self.shelf_a, answer)
        self.assertEqual(
            {piece["dest"] for piece in placed["moved"][answer["uid"]]},
            {self.shelf_a.id},
        )

    def test_package_and_then_shelf(self):
        """Products, a package, a shelf: a new package, and one with a name."""
        for name in ("", "MINE"):
            picking = self._transfer("incoming", (self.product, 2), (self.other, 1))
            mine = self._scan(
                picking,
                {"product": self.product.id, "qty": 2},
                {"product": self.other.id},
            )
            pack = {"kind": "pack", "name": name, "of": self._uids(mine)}
            self.assertEqual(self._codes(self._scan(picking, pack)), ["ok"])
            self.assertEqual(
                self._codes(self._place(picking, self.shelf_b, *mine)), ["ok"]
            )
            self._done(picking)
            package = picking.move_line_ids.result_package_id
            self.assertEqual(len(package), 1)
            self.assertEqual(package.location_id, self.shelf_b)

    def test_undo_after_package_and_shelf(self):
        picking = self._transfer("incoming", (self.product, 5))
        first, last = self._scan(picking, *[{"product": self.product.id}] * 2)
        self._scan(picking, {"kind": "pack", "of": self._uids([first, last])})
        self._place(picking, self.shelf_b, first, last)
        self._undo(picking, last)
        self.assertEqual((self._picked(picking), self._waiting(picking)), (1, 4))

    def test_add_to_a_package_that_stands_somewhere(self):
        """What goes in a package goes where the package is; and it is not carried away in Odoo."""
        package = self._package("THERE")
        self._put(self.other, 1, self.shelf_b, package_id=package)
        picking = self._transfer("incoming", (self.product, 1))
        mine = self._scan(picking, {"product": self.product.id})
        pack = {"kind": "pack", "name": "THERE", "of": self._uids(mine)}
        self.assertEqual(self._codes(self._scan(picking, pack)), ["ok"])
        self.assertEqual(
            self._codes(self._place(picking, self.shelf_a, *mine)), ["package"]
        )
        self._done(picking)
        self.assertEqual(package.location_id, self.shelf_b)
        self.assertEqual(sum(package.quant_ids.mapped("quantity")), 2)

    def test_pack_everything_that_is_loose(self):
        """Only when it is still what the screen showed."""
        picking = self._transfer("incoming", (self.product, 5))
        self._scan(picking, {"product": self.product.id, "qty": 2})
        pack = {"kind": "pack", "loose": {str(self.product.id): 1}}
        self.assertEqual(self._codes(self._scan(picking, pack)), ["changed"])
        pack = {"kind": "pack", "loose": {str(self.product.id): 2}}
        self.assertEqual(self._codes(self._scan(picking, pack)), ["ok"])
        lines = picking.move_line_ids.filtered("picked")
        self.assertEqual((lines.quantity, len(lines.result_package_id)), (2, 1))

    # -- packages in packages ------------------------------------------------------------------

    def _pallet(self):
        pallet = self._package("PALLET")
        boxes = [self._package(f"BOX{at}", pallet) for at in (1, 2)]
        self._put(self.product, 3, self.shelf_a, package_id=boxes[0])
        self._put(self.other, 2, self.shelf_a, package_id=boxes[1])
        return pallet, boxes

    def test_pallet_goes_whole(self):
        pallet, boxes = self._pallet()
        picking = self._transfer("outgoing", (self.product, 3), (self.other, 2))
        sent = self.app.open_document(picking._name, picking.id)["records"]["packages"]
        self.assertEqual(
            {package["name"]: package["path"] for package in sent},
            {package.name: package.parent_path for package in [pallet, *boxes]},
        )
        take = {"kind": "take", "package": pallet.id}
        [taken] = self._scan(picking, take)
        self.assertEqual(len(taken["booked"]), 2)
        self.assertEqual(
            self._codes(self._scan(picking, {**take, "package": boxes[0].id})),
            ["package"],
        )
        self._done(picking)
        for box in boxes:
            self.assertEqual(
                (box.parent_package_id, box.location_id), (pallet, self.customers)
            )

    def test_pallet_to_another_shelf_and_back(self):
        pallet, boxes = self._pallet()
        pallet.package_type_id = self.env["stock.package.type"].create(
            {"name": "Euro", "package_use": "reusable"}
        )
        picking = self._transfer("internal")
        taken = self._scan(picking, {"kind": "take", "package": pallet.id})
        self.assertEqual(
            self._codes(self._place(picking, self.shelf_b, *taken)), ["ok"]
        )
        self._done(picking)
        self.assertEqual(pallet.location_id, self.shelf_b)
        self.assertEqual(boxes[1].parent_package_id, pallet)
        picking = self._transfer("internal")
        [box] = self._scan(picking, {"kind": "take", "package": boxes[0].id})
        self._place(picking, self.shelf_a, box)
        self._done(picking)
        self.assertEqual(boxes[0].location_id, self.shelf_a)
        self.assertFalse(boxes[0].parent_package_id)
        self.assertEqual(boxes[1].location_id, self.shelf_b)

    def test_box_off_a_reserved_pallet(self):
        """Odoo reserved the whole pallet; one box of it is scanned and goes, the pallet stays."""
        pallet, boxes = self._pallet()
        picking = self._transfer("outgoing", (self.product, 3), (self.other, 2))
        self._scan(picking, {"kind": "take", "package": boxes[0].id})
        self._done(picking, backorder=True)
        self.assertEqual(boxes[0].location_id, self.customers)
        self.assertFalse(boxes[0].parent_package_id)
        self.assertEqual(
            (boxes[1].location_id, boxes[1].parent_package_id), (self.shelf_a, pallet)
        )

    def test_more_in_a_box_off_a_pallet(self):
        """The box goes to another shelf, also with more in it; the pallet stays where it is."""
        pallet, boxes = self._pallet()
        picking = self._transfer("internal")
        [box] = self._scan(picking, {"kind": "take", "package": boxes[0].id})
        self._place(picking, self.shelf_b, box)
        add = {"product": self.product.id, "location": self.stock.id, "yes": ["stock"]}
        for package in (boxes[0], pallet):
            [piece] = self._scan(picking, add)
            pack = {"kind": "pack", "package": package.id, "of": [piece["uid"]]}
            self.assertEqual(self._codes(self._scan(picking, pack)), ["ok"])
        lines = self.app.open_document(picking._name, picking.id)["lines"]
        outer = {line["result"]: (line["outer"], line["dest"]) for line in lines}
        self.assertEqual(
            outer,
            {
                boxes[0].id: (boxes[0].id, self.shelf_b.id),
                pallet.id: (pallet.id, self.shelf_a.id),
            },
        )
        self._done(picking)
        self.assertEqual(boxes[0].location_id, self.shelf_b)
        self.assertFalse(boxes[0].parent_package_id)
        self.assertEqual(boxes[1].parent_package_id, pallet)

    def test_typed_over_a_whole_package(self):
        """A part of a package cannot go to another place while the rest stays in it."""
        pallet, boxes = self._pallet()
        picking = self._transfer("internal")
        self._scan(picking, {"kind": "take", "package": pallet.id})
        typed = {
            "kind": "set",
            "product": self.product.id,
            "location": self.shelf_a.id,
            "package": boxes[0].id,
            "result": boxes[0].id,
            "qty": 1,
            "base": 3,
        }
        self.assertEqual(self._codes(self._scan(picking, typed)), ["package"])
        self.assertEqual(self._picked(picking), 5)

    def test_undo_of_a_package(self):
        """It waits again as a package, as Odoo reserved it."""
        pallet, boxes = self._pallet()
        picking = self._transfer("outgoing", (self.product, 3), (self.other, 2))
        self._undo(
            picking, *self._scan(picking, {"kind": "take", "package": pallet.id})
        )
        self.assertEqual((self._picked(picking), self._waiting(picking)), (0, 5))
        self._done(picking, all=True)
        self.assertEqual(boxes[0].parent_package_id, pallet)
        self.assertEqual(boxes[0].location_id, self.customers)

    def test_package_with_something_else_in_it_now(self):
        pallet, _boxes = self._pallet()
        picking = self._transfer("internal")
        seen = {str(self.product.id): 3, str(self.other.id): 1}
        take = {"kind": "take", "package": pallet.id, "seen": seen}
        self.assertEqual(self._codes(self._scan(picking, take)), ["changed"])

    def test_package_with_products_of_no_line(self):
        """The screen is told what else is in a package, and gets it when it asks."""
        pallet, _boxes = self._pallet()
        picking = self._transfer("outgoing", (self.product, 3))
        sent = self.app.open_document(picking._name, picking.id)["records"]["packages"]
        self.assertEqual(
            {package["name"]: package["more"] for package in sent},
            {"PALLET": self.other.ids, "BOX1": []},
        )
        found = self.app.find(picking._name, picking.id, ["PALLET"])
        self.assertEqual([p["more"] for p in found["records"]["packages"]], [[]] * 3)
        self.assertEqual(sum(quant["qty"] for quant in found["stock"]), 5)

    def test_serial_taken_where_it_is_not(self):
        """Odoo has it on another shelf: moving it from here would leave it on both."""
        lot = self.env["stock.lot"].create({"name": "S1", "product_id": self.serial.id})
        self._put(self.serial, 1, self.shelf_a, lot_id=lot)
        picking = self._transfer("internal")
        scan = {"product": self.serial.id, "lot": lot.id, "yes": ["stock"]}
        wrong = {**scan, "location": self.shelf_b.id}
        [refused] = self._scan(picking, wrong)
        self.assertIn(self.shelf_a.name, refused["message"])
        self.assertEqual(
            self._codes(self._scan(picking, {**scan, "location": self.shelf_a.id})),
            ["ok"],
        )

    # -- what only a yes allows ----------------------------------------------------------------

    def test_more_than_there_is(self):
        """Exactly there: not what is in a package next to it, or what is somebody else's."""
        owner = self.env["res.partner"].create({"name": "Owner"})
        self._put(self.product, 2, self.shelf_a)
        self._put(self.product, 5, self.shelf_a, package_id=self._package("P"))
        self._put(self.product, 5, self.shelf_a, owner_id=owner)
        picking = self._transfer("internal")
        piece = {"product": self.product.id, "location": self.shelf_a.id}
        results = self._scan(
            picking,
            {**piece, "qty": 2},
            piece,
            {**piece, "owner": owner.id, "qty": 6},
            {**piece, "owner": owner.id, "qty": 5},
            {**piece, "yes": ["stock"]},
        )
        self.assertEqual(self._codes(results), ["ok", "stock", "stock", "ok", "ok"])

    def test_another_lot_than_reserved(self):
        one, two = self.env["stock.lot"].create(
            [{"name": name, "product_id": self.lotted.id} for name in ("L1", "L2")]
        )
        self._put(self.lotted, 2, lot_id=one)
        picking = self._transfer("outgoing", (self.lotted, 2))
        self._put(self.lotted, 2, lot_id=two)
        scan = {"product": self.lotted.id, "lot_name": "L2"}
        self.assertEqual(self._codes(self._scan(picking, scan)), ["lot"])
        self.assertEqual(
            self._codes(self._scan(picking, {**scan, "yes": ["lot"]})), ["ok"]
        )

    def test_something_else_is_not_a_lot(self):
        """A shelf or a transfer scanned while the screen waits for a lot, also of a company that
        this user does not see."""
        company = self.env["res.company"].create({"name": "Far"})
        self.env["stock.location"].create(
            {"name": "Far", "barcode": "FAR", "company_id": company.id}
        )
        picking = self._transfer("incoming", (self.lotted, 9))
        names = ["FAR", picking.name, self.product.barcode, "GOOD"]
        results = self._scan(
            picking, *[{"product": self.lotted.id, "lot_name": name} for name in names]
        )
        self.assertEqual(self._codes(results), ["lot", "lot", "lot", "ok"])
        found = self.app.find(picking._name, picking.id, names)
        self.assertEqual(set(found["no_lots"]), set(names[:3]))

    def test_a_package_needs_a_yes_too(self):
        package = self._package("P")
        self._put(self.product, 5, package_id=package)
        picking = self._transfer("outgoing", (self.product, 3))
        take = {"kind": "take", "package": package.id}
        self.assertEqual(self._codes(self._scan(picking, take)), ["over"])
        self.assertEqual(
            self._codes(self._scan(picking, {**take, "yes": ["over"]})), ["ok"]
        )

    def test_serial_on_two_receipts(self):
        """Both scanned before one was validated: the second is stopped at Validate."""
        pickings = [self._transfer("incoming", (self.serial, 1)) for _i in range(2)]
        for picking in pickings:
            self._scan(picking, {"product": self.serial.id, "lot_name": "TWICE"})
        self._done(pickings[0])
        answer = self.app.validate(pickings[1]._name, pickings[1].id)
        self.assertEqual((answer["refused"], pickings[1].state), ("serial", "assigned"))

    # -- typed quantities ----------------------------------------------------------------------

    def test_typed_on_a_shelf(self):
        """Of one place, in the unit of the product, also over boxes; and then it is one scan."""
        dozen = self.env.ref("uom.product_uom_dozen")
        self.product.uom_ids = dozen
        self._put(self.product, 30, self.shelf_a)
        self._put(self.product, 30, self.shelf_b)
        picking = self._transfer("internal")
        product = {"product": self.product.id}
        self._scan(
            picking,
            {**product, "location": self.shelf_a.id, "uom": dozen.id},
            {**product, "location": self.shelf_a.id, "qty": 3},
            {**product, "location": self.shelf_b.id, "qty": 2},
        )
        typed = {**product, "kind": "set", "location": self.shelf_a.id}
        [answer] = self._scan(picking, {**typed, "base": 15, "qty": 7})
        self.assertTrue(answer["ok"])
        self.assertEqual(self._picked(picking), 9)
        places = {
            line.location_id: line.quantity_product_uom
            for line in picking.move_line_ids
        }
        self.assertEqual(places, {self.shelf_a: 7, self.shelf_b: 2})
        self._place(picking, self.shelf_b, answer)
        self.assertEqual(
            sum(
                picking.move_line_ids.filtered(
                    lambda line: line.location_dest_id == self.shelf_b
                ).mapped("quantity_product_uom")
            ),
            7,
        )

    def test_opened_with_scans_waiting(self):
        """The screen gets what the waiting scans name, not what this user may not see."""
        company = self.env["res.company"].create({"name": "Far"})
        far = self.env["product.product"].create(
            {"name": "Far", "company_id": company.id}
        )
        picking = self._transfer("internal")
        scans = [
            {"kind": "add", "product": self.product.id, "dest": self.shelf_a.id},
            {"kind": "add", "product": far.id, "result": True},
        ]
        opened = self.app.open_document(picking._name, picking.id, scans)
        ids = {record["id"] for record in opened["records"]["products"]}
        self.assertEqual(ids, {self.product.id})

    def test_typed_in_a_new_package(self):
        """Typed before the screen knows which package it is: the scan that is in it says so."""
        picking = self._transfer("incoming", (self.product, 9))
        mine = self._scan(picking, {"product": self.product.id})
        self._scan(picking, {"kind": "pack", "of": self._uids(mine)})
        typed = {"kind": "set", "product": self.product.id, "qty": 5, "base": 1}
        like = {"result": True, "like": mine[0]["uid"]}
        self.assertEqual(self._codes(self._scan(picking, {**typed, **like})), ["ok"])
        lines = picking.move_line_ids.filtered("picked")
        self.assertEqual((lines.quantity, len(lines.result_package_id)), (5, 1))

    def test_typed_over_by_a_colleague(self):
        """What I scanned is in their total now: my undo and my shelf do not touch it."""
        picking = self._transfer("incoming", (self.product, 9))
        mine = self._scan(picking, {"product": self.product.id, "qty": 2})
        typed = {"kind": "set", "product": self.product.id, "qty": 5, "base": 2}
        self._scan(picking, typed, user=self.mate)
        self.assertEqual(self._codes(self._undo(picking, *mine)), ["changed"])
        self.assertEqual(
            self._codes(self._place(picking, self.shelf_a, *mine)), ["changed"]
        )
        self.assertEqual(self._picked(picking), 5)

    def test_rest_of_a_dozen(self):
        """17 of 24 pieces that were asked as 2 dozen: 7 are left, not 6.96."""
        dozen = self.env.ref("uom.product_uom_dozen")
        self.product.uom_ids = dozen
        picking = self._transfer("incoming", (self.product, 24))
        picking.move_ids.write({"product_uom": dozen.id, "product_uom_qty": 2})
        picking.do_unreserve()
        picking.action_assign()
        self._scan(picking, *[{"product": self.product.id}] * 17)
        self.assertEqual((self._picked(picking), self._waiting(picking)), (17, 7))

    def test_opened_after_a_lost_answer(self):
        """The device still has a scan that was booked: it is told, or the screen counts it twice."""
        picking = self._transfer("incoming", (self.product, 5))
        [mine] = self._scan(picking, {"product": self.product.id})
        [theirs] = self._scan(picking, {"product": self.product.id}, user=self.mate)
        ops = [
            {"uid": uid, "kind": "add", "product": self.product.id, "qty": 1}
            for uid in (mine["uid"], theirs["uid"], "not yet")
        ]
        payload = self.app.open_document(picking._name, picking.id, ops)
        self.assertEqual(payload["taken"], [mine["uid"]])

    def test_update_from_a_number_per_user(self):
        """The first version took a number once per user: twice the same must not stop the update."""
        picking = self._transfer("incoming", (self.product, 5))
        scans = self.env["pan.barcode.scan"].sudo()
        self.env.cr.execute(
            "ALTER TABLE pan_barcode_scan DROP CONSTRAINT pan_barcode_scan_uid_uniq"
        )
        values = {"uid": "twice", "res_model": picking._name, "res_id": picking.id}
        first, later = scans.create(
            [{**values, "user_id": user.id} for user in (self.user, self.mate)]
        )
        script = Path(__file__).parents[1] / "migrations/19.0.1.2.0/pre-migrate.py"
        runpy.run_path(str(script))["migrate"](self.env.cr, "19.0.1.0.0")
        scans.invalidate_model()
        self.assertEqual((first.uid, later.uid), ("twice", f"twice#{later.id}"))

    def test_box_off_its_pallet_and_goods_in_the_other(self):
        """Odoo checks the pallet for the other box first, and then this one was on it still."""
        pallet = self.env["stock.package"].create({"name": "PALLET"})
        boxes = self.env["stock.package"].create(
            [{"name": name, "parent_package_id": pallet.id} for name in ("B1", "B2")]
        )
        self._put(self.product, 7, self.shelf_a)
        for box, qty in zip(boxes, (2, 6), strict=True):
            self._put(self.product, qty, self.shelf_b, package_id=box)
        picking = self._transfer("internal")
        [added] = self._scan(
            picking,
            {"product": self.product.id, "qty": 7, "location": self.shelf_a.id},
        )
        results = self._scan(
            picking,
            {"kind": "pack", "package": boxes[1].id, "of": [added["uid"]]},
            {"kind": "take", "package": boxes[0].id},
        )
        self.assertEqual(self._codes(results), ["ok", "ok"])
        self.assertTrue(self.app.validate(picking._name, picking.id).get("done"))
        self.assertEqual(
            [(box.location_id, box.parent_package_id) for box in boxes],
            [(self.stock, pallet.browse()), (self.shelf_b, pallet)],
        )
        self.assertEqual(sum(boxes[1].quant_ids.mapped("quantity")), 13)
