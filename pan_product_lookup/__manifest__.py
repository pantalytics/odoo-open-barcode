# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
{
    "name": "Product Lookup",
    "summary": "Fill in a new product from its barcode, with Barcode Lookup or Open Food Facts",
    "version": "19.0.1.0.0",
    "category": "Supply Chain/Inventory",
    "author": "Pantalytics B.V.",
    "website": "https://github.com/pantalytics/odoo-open-barcode",
    "license": "LGPL-3",
    "depends": ["product", "base_setup"],
    "data": [
        "security/ir.model.access.csv",
        "data/ir_config_parameter.xml",
        "views/product_template_views.xml",
        "views/res_config_settings_views.xml",
    ],
    "uninstall_hook": "uninstall_hook",
    "assets": {
        "web.assets_backend": ["pan_product_lookup/static/src/**/*"],
        "web.assets_unit_tests": ["pan_product_lookup/static/tests/**/*"],
    },
}
