# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from datetime import timedelta

from odoo import api, fields, models


class PanBarcodeScan(models.Model):
    """Every scan the server took, by the number the device gave it: one that is sent again after a
    lost answer is not booked again. `booked` is what it booked, as it is now: a list of pieces that
    follows them to a location or package, and is empty once the scan was refused or undone."""

    _name = "pan.barcode.scan"
    _description = "Barcode Scan"
    _order = "id desc"
    _rec_name = "uid"

    uid = fields.Char("Number", required=True, readonly=True)
    user_id = fields.Many2one(
        "res.users", readonly=True, index=True, ondelete="cascade"
    )
    res_model = fields.Char("Document Model", readonly=True)
    res_id = fields.Many2oneReference(
        "Document", model_field="res_model", readonly=True, index=True
    )
    values = fields.Json(readonly=True)
    booked = fields.Json(readonly=True)
    result = fields.Json(readonly=True)

    # Not per user: another login on the same device can send what waits there.
    _uid_uniq = models.Constraint("unique(uid)", "This scan was already taken.")

    @api.model
    def _take(self, uid, model, res_id, values):
        """The new record, or an empty one when this number was taken before."""
        self.env.cr.execute(
            """INSERT INTO pan_barcode_scan (uid, user_id, res_model, res_id, values, create_uid, create_date, write_uid, write_date)
               VALUES (%s, %s, %s, %s, %s, %s, now() at time zone 'UTC', %s, now() at time zone 'UTC')
               ON CONFLICT (uid) DO NOTHING RETURNING id""",
            [
                uid,
                self.env.uid,
                model,
                res_id,
                fields.Json().convert_to_column_insert(values, self),
                self.env.uid,
                self.env.uid,
            ],
        )
        row = self.env.cr.fetchone()
        return self.browse(row and row[0]).sudo()

    @api.model
    def _earlier(self, uid):
        return self.sudo().search([("uid", "=", uid)], limit=1)

    @api.model
    def _own(self, document, uids=None):
        """Scans of this user on a document, all or those with these numbers, in the order they
        were made. What a colleague scanned is not for this user to undo or to put away."""
        domain = [
            ("user_id", "=", self.env.uid),
            ("res_model", "=", document._name),
            ("res_id", "=", document.id),
        ]
        if uids is not None:
            domain.append(("uid", "in", [str(uid) for uid in uids]))
        return self.sudo().search(domain, order="id")

    @api.autovacuum
    def _gc_scans(self):
        """A device that was off for three months does not send its scans again."""
        self.sudo().search(
            [("create_date", "<", fields.Datetime.now() - timedelta(days=90))],
            limit=10000,
        ).unlink()
