# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
"""Text and measures from outside: never trusted to be what the documentation says."""

import html
import re
import unicodedata

_TO = {
    "weight": {
        **dict.fromkeys(("kg", "kilogram", "kilograms"), 1.0),
        **dict.fromkeys(("g", "gram", "grams"), 0.001),
        **dict.fromkeys(("lb", "lbs", "pound", "pounds"), 0.45359237),
        **dict.fromkeys(("oz", "ounce", "ounces"), 0.028349523125),
    },
    "length": {
        "m": 1.0,
        "cm": 0.01,
        "mm": 0.001,
        **dict.fromkeys(("in", "inch", "inches"), 0.0254),
        **dict.fromkeys(("ft", "foot", "feet"), 0.3048),
    },
    "volume": {"l": 0.001, "ml": 0.000001},
}


def items(value):
    return value if isinstance(value, list) else []


def plain(value, limit):
    """Text only: no tags, no control or direction characters, not longer than this."""
    if not isinstance(value, str):
        return ""
    value = re.sub(r"(?is)<(script|style)\b.*?(</\1\s*>|$)", " ", value[: limit * 5])
    value = re.sub(r"(?i)</?(br|p|div|li|ul|ol|tr|td|h[1-6])\b[^<>]*>", " ", value)
    value = re.sub(r"<[/!a-zA-Z][^<>]*>", "", value)
    value = "".join(
        " " if letter.isspace() else letter
        for letter in html.unescape(value)
        if letter.isspace() or unicodedata.category(letter)[0] != "C"
    )
    return re.sub(r" +", " ", value).strip()[:limit]


def measure(value, kind):
    """In kilos, metres or cubic metres. None without a unit that is sure: a guess is worse."""
    found = re.fullmatch(
        r"([0-9]{1,7}(?:\.[0-9]{1,6})?) ?([a-z]+)", plain(value, 30).lower()
    )
    factor = found and _TO[kind].get(found[2])
    return float(found[1]) * factor if factor else None
