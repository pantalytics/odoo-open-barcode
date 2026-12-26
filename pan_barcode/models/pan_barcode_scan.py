# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from datetime import timedelta

from odoo import api, fields, models


class PanBarcodeScan(models.Model):
    """Every scan the server took, by the number the device gave it: a scan that is sent again
    after a lost answer is not booked again."""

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
        "Document", model_field="res_model", readonly=True
    )
    values = fields.Json(readonly=True)
    result = fields.Json(readonly=True)

    _uid_uniq = models.Constraint(
        "unique(user_id, uid)", "This scan was already taken."
    )

    @api.model
    def _take(self, uid, model, res_id, values):
        """The new record, or an empty one when this number was taken before."""
        self.env.cr.execute(
            """INSERT INTO pan_barcode_scan (uid, user_id, res_model, res_id, values, create_uid, create_date, write_uid, write_date)
               VALUES (%s, %s, %s, %s, %s, %s, now() at time zone 'UTC', %s, now() at time zone 'UTC')
               ON CONFLICT (user_id, uid) DO NOTHING RETURNING id""",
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
        return self.sudo().search(
            [("uid", "=", uid), ("user_id", "=", self.env.uid)], limit=1
        )

    @api.autovacuum
    def _gc_scans(self):
        """A device that was off for three months does not send its scans again."""
        self.sudo().search(
            [("create_date", "<", fields.Datetime.now() - timedelta(days=90))],
            limit=10000,
        ).unlink()
