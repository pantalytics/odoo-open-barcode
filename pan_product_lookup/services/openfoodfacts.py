# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
"""Open Food Facts, API v3.6, from https://openfoodfacts.github.io/openfoodfacts-server/api/"""

from .barcode import same
from .text import items, measure, plain
from .web import ServiceError, get_json

NAME = "Open Food Facts"
API = "https://world.openfoodfacts.org"
IMAGES = "https://images.openfoodfacts.org"
# Read requests a minute for one address. Who asks for more is shut out.
A_MINUTE = 15


def find(code, lang):
    """What the service has of this number, or None. The names come in this language when there are."""
    fields = [
        "code",
        "product_name",
        f"product_name_{lang}",
        "generic_name",
        f"generic_name_{lang}",
        "brands",
        "quantity",
        "product_quantity",
        "product_quantity_unit",
        "categories_tags",
        "ingredients_text",
        f"ingredients_text_{lang}",
        "selected_images",
    ]
    status, data = get_json(
        f"{API}/api/v3.6/product/{code}", {"fields": ",".join(fields), "lc": lang}
    )
    # 302: it is not food, and another database has it. That one is not asked.
    if status in (302, 404):
        return None
    if status in (429, 503):
        raise ServiceError("busy")
    if status != 200:
        raise ServiceError("down")
    product = data.get("product")
    if not isinstance(product, dict) or str(product.get("code") or "") not in same(
        code
    ):
        return None
    return _read(product, lang)


def _read(product, lang):
    def local(field, limit):
        return plain(product.get(f"{field}_{lang}"), limit) or plain(
            product.get(field), limit
        )

    name = local("product_name", 200) or local("generic_name", 200)
    if not name:
        return None
    amount = f"{product.get('product_quantity') or ''} {plain(product.get('product_quantity_unit'), 5)}"
    return {
        "name": name,
        "notes": [
            ("description", local("generic_name", 2000)),
            ("brand", plain(product.get("brands"), 300)),
            ("size", plain(product.get("quantity"), 100)),
            ("ingredients", local("ingredients_text", 2000)),
        ],
        "features": [],
        "categories": [
            tag.partition(":")[2].replace("-", " ")
            for tag in (
                plain(tag, 100) for tag in items(product.get("categories_tags"))
            )
        ],
        "images": _front(product, lang),
        # What is in it, without the packing.
        "kilos": measure(amount, "weight"),
        "net": True,
        "cubic_metres": measure(amount, "volume"),
        "prices": [],
    }


def _front(product, lang):
    """The front of the pack: in this language, or the best there is."""
    front = product.get("selected_images")
    front = front.get("front") if isinstance(front, dict) else None
    if not isinstance(front, dict):
        return []
    sizes = front.get(lang) or front.get("best")
    return [sizes["400"]] if isinstance(sizes, dict) and sizes.get("400") else []
