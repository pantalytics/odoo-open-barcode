# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
{
    "name": "Open Barcode for Manufacturing",
    "summary": "Scan components and finished products of a manufacturing order",
    "version": "19.0.1.2.0",
    "category": "Supply Chain/Inventory",
    "author": "Pantalytics B.V.",
    "website": "https://github.com/pantalytics/odoo-open-barcode",
    "license": "LGPL-3",
    "depends": ["pan_barcode", "mrp"],
    "data": [
        "views/mrp_production_views.xml",
        "views/stock_picking_type_views.xml",
    ],
    "assets": {
        "web.assets_backend": ["pan_barcode_mrp/static/src/**/*"],
        "web.assets_unit_tests": ["pan_barcode_mrp/static/tests/**/*"],
    },
    "auto_install": True,
    "uninstall_hook": "uninstall_hook",
    "installable": True,
}
