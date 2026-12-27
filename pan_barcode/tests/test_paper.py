# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo.tests import tagged

from .common import BarcodeCase

PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="


@tagged("post_install", "-at_install")
class TestPaper(BarcodeCase):
    """Barcodes of operation types, printing, signing, instructions and who does it."""

    def _names(self, document):
        choices = self.app.print_choices(document._name, document.id)
        return [choice["name"] for choice in choices]

    def _html(self, action):
        report = self.env["ir.actions.report"].with_user(self.user)
        ids = action["context"]["active_ids"]
        return str(report._render_qweb_html(action["report_name"], ids)[0], "utf-8")

    # -- operation types -----------------------------------------------------------------------

    def test_barcode_of_an_operation_type(self):
        """Receipts and moves open a new one, a delivery its list; in the company somebody works in."""
        company = self.env["res.company"].create({"name": "Second Company"})
        theirs = self.env["stock.warehouse"].search(
            [("company_id", "=", company.id)], limit=1
        )
        self.user.company_ids |= company
        kinds = {
            self.warehouse.in_type_id: True,
            self.warehouse.int_type_id: True,
            self.warehouse.out_type_id: False,
        }
        for number, (kind, new) in enumerate(kinds.items()):
            kind.barcode = f"TYPE-{number}"
            found = self.app.scan([kind.barcode])
            self.assertEqual((found["id"], found["new"]), (kind.id, new))
        theirs.in_type_id.barcode = "TYPE-0"
        for mine, kind in (
            (self.env.company, self.warehouse.in_type_id),
            (company, theirs.in_type_id),
        ):
            both = [mine.id, *(self.env.company | company - mine).ids]
            app = self.app.with_context(allowed_company_ids=both)
            self.assertEqual(app.scan(["TYPE-0"])["id"], kind.id)

    def test_command_sheet(self):
        """The commands, and the operation types of this company that have a barcode."""
        self.warehouse.int_type_id.barcode = "BRC-MOVE"
        self.warehouse.pick_type_id.barcode = False
        report = self.env["ir.actions.report"]
        html = str(
            report._render_qweb_html("pan_barcode.command_sheet", self.env.company.ids)[
                0
            ],
            "utf-8",
        )
        for text in ("OBTVALI", "OBTSCRA", "OBTSLIP", "OBTSIGN", "BRC-MOVE"):
            self.assertIn(text, html)
        types = self.env.company._pan_barcode_types()
        self.assertIn(self.warehouse.int_type_id, types)
        self.assertEqual(types.company_id, self.env.company)
        self.assertNotIn(self.warehouse.pick_type_id, types)

    # -- printing ------------------------------------------------------------------------------

    def test_what_can_be_printed(self):
        """Only what gives something on paper, before and after Validate."""
        empty = self._transfer("incoming")
        self.assertEqual(self._names(empty), [])
        receipt = self._transfer("incoming", (self.lotted, 3))
        self.assertEqual(self._names(receipt), ["operations", "slip", "products"])
        lot = {"product": self.lotted.id, "lot_name": "L1", "qty": 3}
        [scan] = self._scan(receipt, lot)
        self._scan(receipt, {"kind": "pack", "of": [scan["uid"]], "name": "BOX-7"})
        self.app.validate(receipt._name, receipt.id)
        self.assertEqual(
            self._names(receipt),
            ["operations", "slip", "products", "lots", "packages"],
        )
        for name, text in (
            ("operations", "L1"),
            ("slip", "Glue"),
            ("packages", "BOX-7"),
        ):
            action = self.app.print_choice(receipt._name, receipt.id, name)
            self.assertEqual(action["type"], "ir.actions.report")
            self.assertIn(text, self._html(action))
        for name, field, count in (
            ("products", "default_move_ids", 1),
            ("lots", "default_move_line_ids", 1),
        ):
            action = self.app.print_choice(receipt._name, receipt.id, name)
            self.assertEqual(len(action["context"][field]), count)
        answer = self.app.print_choice(empty._name, empty.id, "slip")
        self.assertEqual(answer["refused"], "print")
        answer = self.app.print_choice(receipt._name, receipt.id, "made up")
        self.assertEqual(answer["refused"], "print")

    def test_label_of_a_lot_and_a_package(self):
        lot = self.env["stock.lot"].create({"name": "L1", "product_id": self.lotted.id})
        box = self.env["stock.package"].create({"name": "BOX-1"})
        self._put(self.lotted, 5, lot_id=lot, package_id=box)
        self.assertEqual(self.app.scan(["BOX-1"])["label"], box.id)
        self.assertEqual(self.app.scan(["L1"])["lots"][0]["id"], lot.id)
        for record in (lot, box):
            action = self.app.print_label(record._name, record.id)
            self.assertIn(record.name, self._html(action))
        self.assertEqual(self.app.print_label(lot._name, 999999999)["refused"], "gone")

    # -- signature -----------------------------------------------------------------------------

    def test_sign(self):
        """A delivery, with the setting of Odoo on; once; and only a picture."""
        self._put(self.product, 5)
        picking = self._transfer("outgoing", (self.product, 1))
        document = (picking._name, picking.id)
        self.assertEqual(self.app.sign(*document, PNG)["refused"], "sign")
        self.env.ref("base.group_user").implied_ids |= self.env.ref(
            "stock.group_stock_sign_delivery"
        )
        self.assertTrue(self.app.open_document(*document)["document"]["sign"])
        receipt = self._transfer("incoming", (self.product, 1))
        self.assertEqual(
            self.app.sign(receipt._name, receipt.id, PNG)["refused"], "sign"
        )
        for wrong in ("", "x", "PHN2Zz4=", 5, None):
            self.assertEqual(self.app.sign(*document, wrong)["refused"], "sign")
        self.assertFalse(picking.is_signed)
        self.assertTrue(self.app.sign(*document, PNG)["done"])
        self.assertTrue(picking.is_signed)
        self.assertFalse(self.app.open_document(*document)["document"]["sign"])
        self.assertEqual(self.app.sign(*document, PNG)["refused"], "sign")

    # -- what there is to read -----------------------------------------------------------------

    def test_instructions(self):
        self.product.description_pickingout = "Wear gloves"
        self._put(self.product, 5)
        picking = self._transfer("outgoing", (self.product, 1), (self.other, 1))
        document = (picking._name, picking.id)
        self.assertEqual(self.app.open_document(*document)["document"]["notes"], [])
        picking.note = "<p>Ring <b>twice</b></p>"
        payload = self.app.open_document(*document)
        [note] = payload["document"]["notes"]
        self.assertEqual(note["text"], "Ring twice")
        self.assertNotIn("<", note["text"])
        texts = {move["product"]: move["text"] for move in payload["moves"]}
        self.assertEqual(texts, {self.product.id: "Wear gloves", self.other.id: ""})

    def test_properties_of_a_lot(self):
        self.lotted.lot_properties_definition = [
            {
                "name": "colour",
                "type": "selection",
                "string": "Colour",
                "selection": [["r", "Red"], ["b", "Blue"]],
            },
            {"name": "weight", "type": "float", "string": "Weight"},
            {"name": "checked", "type": "boolean", "string": "Checked"},
        ]
        lot = self.env["stock.lot"].create(
            {
                "name": "L1",
                "product_id": self.lotted.id,
                "lot_properties": {"colour": "b", "weight": 1234567.5},
            }
        )
        [shown] = self.app.scan(["L1"])["lots"]
        self.assertEqual(
            [(one["label"], one["text"]) for one in shown["properties"]],
            [("Colour", "Blue"), ("Weight", "1234567.5"), ("Checked", "No")],
        )
        self.assertTrue(shown["edit"])
        # The form that edits them opens for who may write lots.
        view = self.env.ref("pan_barcode.lot_properties_form")
        fields = lot.with_user(self.user).get_view(view.id, "form")["models"]
        self.assertIn("lot_properties", fields["stock.lot"])

    def test_date_of_a_lot(self):
        if "expiration_date" not in self.env["stock.lot"]._fields:
            lot = self.env["stock.lot"].create(
                {"name": "L1", "product_id": self.lotted.id}
            )
            self.assertEqual(self.app._expires(lot), {})
            return
        self.lotted.use_expiration_date = True
        self.lotted.product_tmpl_id.expiration_time = 0
        lots = self.env["stock.lot"].create(
            [
                {
                    "name": name,
                    "product_id": self.lotted.id,
                    "expiration_date": date,
                }
                for name, date in (
                    ("OLD", "2020-01-31 12:00:00"),
                    ("NEW", "2090-01-31 12:00:00"),
                )
            ]
        )
        for lot, expired in zip(lots, (True, False), strict=True):
            self._put(self.lotted, 1, lot_id=lot)
            [shown] = self.app.scan([lot.name])["lots"]
            self.assertEqual(shown["expired"], expired)
            self.assertIn("20", shown["expires"])
        picking = self._transfer("outgoing", (self.lotted, 2))
        known = self.app.open_document(picking._name, picking.id)["records"]["lots"]
        self.assertEqual(
            {lot["name"]: lot["expired"] for lot in known}, {"OLD": True, "NEW": False}
        )

    # -- who does it ---------------------------------------------------------------------------

    def test_responsible(self):
        """The first who scans, not who opens it, is refused, or comes later."""
        picking = self._transfer("incoming", (self.product, 5))
        picking.user_id = False
        self.app.open_document(picking._name, picking.id)
        self._scan(picking, {"product": self.product.id, "qty": 0})
        self.assertFalse(picking.user_id)
        self._scan(picking, {"product": self.product.id})
        self.assertEqual(picking.user_id, self.user)
        self._scan(picking, {"product": self.product.id}, user=self.mate)
        self.assertEqual(picking.user_id, self.user)
