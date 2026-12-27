# Copyright 2026 Pantalytics B.V.
# License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
"""What a barcode is, before it goes anywhere. No Odoo, no network."""

import re

_GTIN = re.compile(r"[0-9]{8}|[0-9]{12,14}")


def _checked(digits):
    """Whether the last digit is the check digit of the others (EAN, UPC, ISBN-13, GTIN-14)."""
    total = sum(
        int(digit) * (1 if place % 2 else 3)
        for place, digit in enumerate(reversed(digits[:-1]))
    )
    return (10 - total % 10) % 10 == int(digits[-1])


def _from_upce(code):
    """The twelve digits of a UPC-E, or None."""
    system, a, b, c, d, e, last, check = code
    if system not in "01":
        return None
    if last in "012":
        long = f"{system}{a}{b}{last}0000{c}{d}{e}{check}"
    elif last == "3":
        long = f"{system}{a}{b}{c}00000{d}{e}{check}"
    elif last == "4":
        long = f"{system}{a}{b}{c}{d}00000{e}{check}"
    else:
        long = f"{system}{a}{b}{c}{d}{e}0000{last}{check}"
    return long if _checked(long) else None


def typed(barcode):
    """The barcode as somebody typed or scanned it, without what is no part of it."""
    return re.sub(r"[\s-]", "", barcode) if isinstance(barcode, str) else ""


def number(barcode):
    """The number to ask for, or None when the digits or the check digit are wrong."""
    code = typed(barcode)
    if not _GTIN.fullmatch(code):
        return None
    if len(code) == 8:
        # An EAN-8 never starts with 0 outside a shop: that is a UPC-E.
        upce = _from_upce(code)
        if upce and (code[0] == "0" or not _checked(code)):
            return upce
    return code if _checked(code) else None


def is_internal(code):
    """Numbers GS1 keeps for use inside a shop or company, weight codes too: nobody else knows them."""
    if len(code) == 8:
        return code[0] in "02"
    prefix = int(code.zfill(14)[1:4])
    return 20 <= prefix <= 29 or 40 <= prefix <= 49 or 200 <= prefix <= 299


def same(barcode):
    """All ways to write this number: with other zeros in front it is the same product."""
    code = number(barcode) or typed(barcode)
    core = code.lstrip("0")
    return {typed(barcode), code} | {
        core.zfill(size) for size in (8, 12, 13, 14) if core and len(core) <= size
    }
