import { beforeEach, describe, expect, test } from "@odoo/hoot";
import { rowsOf, valuesOf } from "@pan_product_lookup/rows";
import { allowTranslations } from "@web/../tests/web_test_helpers";

describe.current.tags("headless");
beforeEach(allowTranslations);

const EUR = 1;
const UNIT = 1;
const FIELDS = ["name", "barcode", "description", "image_1920", "categ_id", "weight", "volume", "list_price"];
const EMPTY = { fields: FIELDS, currency: EUR, uom: UNIT, list_price: 1 };
const PRICE = { amount: 39.95, currency: "EUR", currency_id: EUR, uom_id: UNIT, store: "Euro Store" };
const DOLLARS = { ...PRICE, amount: 41.38, currency: "USD", currency_id: 3, store: "Dollar Store" };
const ANSWER = {
    state: "found",
    barcode: "3017620422003",
    source: { id: "openfoodfacts" },
    values: {
        name: "Hazelnut spread",
        description: "<p>Sugar</p>",
        image_1920: "aW1hZ2U=",
        category: { id: 7, display_name: "Food / Spreads" },
        weight: 0.4,
        weight_unit: "kg",
        net: false,
        volume: 0.2,
        volume_unit: "m³",
        prices: [DOLLARS, PRICE],
    },
};

const ticked = (rows) => rows.filter((row) => row.take).map((row) => row.field);
const row = (answer, now, field) => rowsOf(answer, now).find((one) => one.field === field);

test("a new product: everything is ticked but the price", () => {
    const rows = rowsOf(ANSWER, EMPTY);
    expect(ticked(rows)).toEqual(["image_1920", "name", "barcode", "description", "categ_id", "weight", "volume"]);
    expect(valuesOf(ANSWER, rows)).toEqual({
        image_1920: "aW1hZ2U=",
        name: "Hazelnut spread",
        barcode: "3017620422003",
        description: "<p>Sugar</p>",
        categ_id: { id: 7, display_name: "Food / Spreads" },
        weight: 0.4,
        volume: 0.2,
        pan_lookup_source: "openfoodfacts",
    });
});

test("what the product has stays, unless it is ticked", () => {
    const now = { ...EMPTY, name: "Mine", description: true, categ_id: 3, weight: 1, barcode: "3017620422003" };
    const rows = rowsOf(ANSWER, now);
    expect(ticked(rows)).toEqual(["image_1920", "volume"]);
    const name = rows.find((one) => one.field === "name");
    expect(name.current).toBe("Mine");
    // The same value is nothing to choose.
    expect(row(ANSWER, now, "barcode")).toBe(undefined);
    expect(row(ANSWER, { ...now, categ_id: 7 }, "categ_id")).toBe(undefined);
    name.take = true;
    expect(valuesOf(ANSWER, rows).name).toBe("Hazelnut spread");
    expect("weight" in valuesOf(ANSWER, rows)).toBe(false);
});

test("a price in another currency or for another unit cannot be taken", () => {
    const own = row(ANSWER, EMPTY, "list_price");
    expect([own.allowed, own.take, own.shown, own.note]).toEqual([true, false, "39.95 EUR", "Euro Store"]);
    const only = (price) => ({ ...ANSWER, values: { ...ANSWER.values, prices: [price] } });
    for (const [answer, now, note] of [
        [only(DOLLARS), EMPTY, "other currency"],
        [only({ ...DOLLARS, currency_id: false }), { ...EMPTY, currency: false }, "other currency"],
        [ANSWER, { ...EMPTY, currency: 2 }, "other currency"],
        [ANSWER, { ...EMPTY, uom: 12 }, "price is per unit"],
    ]) {
        const price = row(answer, now, "list_price");
        expect([price.allowed, price.take, price.note]).toEqual([false, false, note]);
        // Also not when something ticks it all the same.
        expect(valuesOf(answer, [{ ...price, take: true }])).toEqual({});
    }
});

test("a weight without packaging is not ticked", () => {
    const answer = { ...ANSWER, values: { ...ANSWER.values, net: true } };
    const weight = row(answer, EMPTY, "weight");
    expect([weight.allowed, weight.take, weight.note]).toEqual([true, false, "without packaging"]);
    expect(weight.shown).toBe("0.4 kg");
});

test("nothing found: the barcode can be used, and no source is named", () => {
    const answer = { state: "none", barcode: "4006381333931", message: "Nothing found" };
    const rows = rowsOf(answer, EMPTY);
    expect(valuesOf(answer, rows)).toEqual({ barcode: "4006381333931" });
    expect(rowsOf({ state: "exists", message: "x" }, EMPTY)).toEqual([]);
});

test("only fields the form has", () => {
    expect(rowsOf(ANSWER, { ...EMPTY, fields: ["name"] }).map((one) => one.field)).toEqual(["name"]);
});
