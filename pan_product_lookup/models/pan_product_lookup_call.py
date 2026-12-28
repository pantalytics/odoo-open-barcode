# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import api, fields, models

# Any number, the same in every worker.
_LOCK = 7_315_019


class PanProductLookupCall(models.Model):
    """The requests of the last minute, of all users and workers. Who asked and for what is not kept."""

    _name = "pan.product.lookup.call"
    _description = "Product Lookup Request"

    source = fields.Char(required=True)
    called_at = fields.Datetime(required=True, index=True)

    @api.model
    def _seconds_to_wait(self, source, a_minute):
        """0: go, and it is counted. Otherwise the seconds until there is room again."""
        # A cursor of its own: the others have to see it before the answer is there.
        with self.env.registry.cursor() as cr:
            cr.execute("SELECT pg_advisory_xact_lock(%s)", [_LOCK])
            cr.execute(
                "DELETE FROM pan_product_lookup_call"
                " WHERE called_at < clock_timestamp() AT TIME ZONE 'UTC' - INTERVAL '1 minute'"
            )
            cr.execute(
                "SELECT count(*), 61 - EXTRACT(EPOCH FROM clock_timestamp() AT TIME ZONE 'UTC' - min(called_at))"
                " FROM pan_product_lookup_call WHERE source = %s",
                [source],
            )
            count, wait = cr.fetchone()
            if count >= a_minute:
                return max(1, int(wait))
            cr.execute(
                "INSERT INTO pan_product_lookup_call (source, called_at)"
                " VALUES (%s, clock_timestamp() AT TIME ZONE 'UTC')",
                [source],
            )
            return 0
