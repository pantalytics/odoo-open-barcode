# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
from odoo import fields, models


class ResConfigSettings(models.TransientModel):
    _inherit = "res.config.settings"

    pan_barcodelookup_key = fields.Char(
        "Barcode Lookup API Key",
        config_parameter="pan_product_lookup.barcodelookup_key",
        groups="base.group_system",
    )
    pan_open_food_facts = fields.Boolean(
        "Open Food Facts", config_parameter="pan_product_lookup.open_food_facts"
    )
