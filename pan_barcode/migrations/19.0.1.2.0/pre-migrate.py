# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).


def migrate(cr, version):
    """Version 19.0.1.0.0 took a number once per user, now it is once for everybody: without that
    constraint the server takes no scan at all. Of the same number twice, the first keeps it."""
    cr.execute(
        """UPDATE pan_barcode_scan later SET uid = later.uid || '#' || later.id
            WHERE EXISTS (SELECT 1 FROM pan_barcode_scan first
                           WHERE first.uid = later.uid AND first.id < later.id)"""
    )
