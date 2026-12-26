# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
{
    "name": "Barcode: Batch Transfers",
    "summary": "Pick a batch or wave of transfers by scanning",
    "version": "19.0.1.0.0",
    "category": "Supply Chain/Inventory",
    "author": "Pantalytics B.V.",
    "website": "https://github.com/pantalytics/odoo-open-barcode",
    "license": "LGPL-3",
    "depends": ["pan_barcode", "stock_picking_batch"],
    "data": ["views/stock_picking_batch_views.xml"],
    "auto_install": True,
}
