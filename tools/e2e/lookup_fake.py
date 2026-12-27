# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
"""The lab's Odoo asks this machine, never the real services: any other address is an error. Never on
an addons path of a customer."""

import importlib.util

from odoo.addons.pan_product_lookup.services import barcodelookup, openfoodfacts, web
from odoo.modules import get_module_path

# By its path: the tests around it are only for a test run.
spec = importlib.util.spec_from_file_location(
    "lookup_fake_server", f"{get_module_path('pan_product_lookup')}/tests/fake.py"
)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
fake = module.Fake()
# Long enough to scan again meanwhile.
fake.slow = 0.4
for service in (barcodelookup, openfoodfacts):
    service.API = service.IMAGES = fake.base
real_get = web._get


def only_here(url, *args, **kwargs):
    if not url.startswith(f"{fake.base}/"):
        raise RuntimeError("The lab asks nothing outside this machine.")
    return real_get(url, *args, **kwargs)


web._get = only_here
