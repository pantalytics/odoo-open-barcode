# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
{
    "name": "Open Barcode",
    "summary": "Receive, pick, move and count with a barcode scanner or a phone",
    "version": "19.0.1.4.0",
    "category": "Supply Chain/Inventory",
    "author": "Pantalytics B.V.",
    "website": "https://github.com/pantalytics/odoo-open-barcode",
    "license": "LGPL-3",
    "depends": ["stock", "barcodes", "barcodes_gs1_nomenclature"],
    "data": [
        "security/ir.model.access.csv",
        "report/command_sheet.xml",
        "report/lot_codes.xml",
        "views/barcode_menus.xml",
        "views/stock_picking_type_views.xml",
        "views/stock_picking_views.xml",
        "views/product_views.xml",
        "views/res_config_settings_views.xml",
    ],
    "assets": {
        "web.assets_backend": ["pan_barcode/static/src/**/*"],
        "web.assets_unit_tests": ["pan_barcode/static/tests/**/*"],
    },
    "installable": True,
    "application": True,
}
