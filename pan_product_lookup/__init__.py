from . import services
from . import models


def uninstall_hook(env):
    """The key of the customer goes too, also when it was set by hand."""
    parameters = env["ir.config_parameter"].sudo()
    parameters.search([("key", "=like", "pan_product_lookup.%")]).unlink()
