# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
"""Barcode Lookup, API v3, from https://www.barcodelookup.com/api-documentation"""

import re

from .barcode import same
from .text import items, measure, plain
from .web import ServiceError, get_json

NAME = "Barcode Lookup"
API = "https://api.barcodelookup.com"
IMAGES = "https://images.barcodelookup.com"


def find(code, key):
    """What the service has of this number, or None."""
    status, data = get_json(f"{API}/v3/products", {"barcode": code, "key": key})
    if status == 403:
        raise ServiceError("key")
    if status == 429:
        raise ServiceError("busy")
    if status == 404:
        return None
    if status != 200:
        raise ServiceError("down")
    for product in items(data.get("products")):
        if isinstance(product, dict) and _is(product, code):
            return _read(product)
    return None


def _is(product, code):
    """An answer about another number is no answer."""
    formats = plain(product.get("barcode_formats"), 500)
    numbers = [
        str(product.get("barcode_number") or ""),
        *re.findall(r"[0-9]{8,14}", formats),
    ]
    return bool(same(code) & set(numbers))


def _read(product):
    name = plain(product.get("title"), 200)
    if not name:
        return None
    sides = [
        measure(product.get(side), "length") for side in ("length", "width", "height")
    ]
    return {
        "name": name,
        "notes": [
            (what, plain(product.get(field), 2000))
            for what, field in (
                ("description", "description"),
                ("brand", "brand"),
                ("manufacturer", "manufacturer"),
                ("mpn", "mpn"),
                ("size", "size"),
                ("color", "color"),
                ("material", "material"),
                ("ingredients", "ingredients"),
            )
        ],
        "features": [
            plain(feature, 300) for feature in items(product.get("features"))[:20]
        ],
        # From wide to narrow.
        "categories": [
            part.strip() for part in plain(product.get("category"), 500).split(">")
        ],
        "images": items(product.get("images"))[:2],
        "kilos": measure(product.get("weight"), "weight"),
        "net": False,
        "cubic_metres": sides[0] * sides[1] * sides[2] if all(sides) else None,
        "prices": [
            price for store in items(product.get("stores")) if (price := _price(store))
        ],
    }


def _price(store):
    if not isinstance(store, dict):
        return None
    amount, currency = plain(store.get("price"), 20), plain(store.get("currency"), 3)
    if not re.fullmatch(r"[0-9]{1,9}(\.[0-9]{1,4})?", amount) or not float(amount):
        return None
    if not re.fullmatch(r"[A-Z]{3}", currency):
        return None
    return {
        "amount": float(amount),
        "currency": currency,
        "store": plain(store.get("name"), 80),
    }
