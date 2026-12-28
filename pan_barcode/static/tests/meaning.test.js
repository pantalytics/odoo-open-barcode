import { describe, expect, test } from "@odoo/hoot";
import { lookUp, meaning } from "@pan_barcode/core/meaning";
import { Records } from "@pan_barcode/core/records";
import { BOLT, DOZEN, DRILL, FLOUR, GLUE, gs1, KILO, plain, RECORDS, SETTINGS, SPICE, UNIT } from "./kit";

describe.current.tags("headless");

function records() {
    const all = new Records();
    all.add({ records: RECORDS, uoms: SETTINGS.uoms });
    return all;
}
const FNC1 = "\x1D";

test("a product, its box, and the same number with other zeros in front", () => {
    const all = records();
    expect(meaning("4006381333931", all, plain)).toEqual({ product: BOLT, uom: UNIT, unit: false });
    expect(meaning("BOX-BOLT", all, plain)).toEqual({ product: BOLT, uom: DOZEN, unit: true });
    expect(meaning("04006381333931", all, plain).product).toBe(BOLT);
    expect(meaning(" 4006381333931 ", all, plain).product).toBe(BOLT);
});

test("commands go before everything", () => {
    expect(meaning("OBTVALI", records(), plain)).toEqual({ command: "validate" });
    expect(meaning("OCDNEXT", records(), gs1)).toEqual({ command: "next" });
});

test("a lot number goes before a product only while that product waits for it", () => {
    const all = records();
    all.add({ records: { lots: [{ id: 9, name: "NUT", product: GLUE }] } });
    expect(meaning("NUT", all, plain, GLUE)).toEqual({ lotName: "NUT" });
    expect(meaning("NUT", all, plain).product).toBe(2);
    expect(meaning("NUT", all, plain, DRILL).product).toBe(2);
});

test("GS1: product, lot, date and quantity in one code", () => {
    const scan = meaning(`010400638133393117281231` + `10LOT-7${FNC1}3724`, records(), gs1);
    expect(scan).toMatchObject({ product: BOLT, lotName: "LOT-7", expiry: "2028-12-31 12:00:00", qty: 24, qtyUom: false, unknown: [] });
    expect(meaning(`010400638133393110LOT-7#3724`, records(), gs1)).toMatchObject({ lotName: "LOT-7", qty: 24 });
});

test("GS1: a serial number, a weight, a location to put it in", () => {
    expect(meaning(`010400638133393121SN9`, records(), gs1)).toMatchObject({ product: BOLT, serialName: "SN9" });
    expect(meaning(`01087171639943063102001250`, records(), gs1)).toMatchObject({ product: SPICE, qty: 12.5, qtyUom: KILO });
    expect(meaning(`4104006381333931`, records(), gs1)).toMatchObject({ missing: "4006381333931" });
});

test("GS1: a wrong check digit is told, and nothing of the code is taken", () => {
    const scan = meaning("01040063813339323724", records(), gs1);
    expect(scan.product).toBe(undefined);
    expect(scan.qty).toBe(undefined);
    expect(scan.unknown).toEqual(["01040063813339323724"]);
});

test("the scale: the weight is in the code", () => {
    expect(meaning("2112345012506", records(), plain)).toMatchObject({ product: FLOUR, qty: 1.25 });
});

test("the server is asked once, and only for what is unknown", async () => {
    const all = records();
    const asked = [];
    const ask = async (codes) => {
        asked.push(codes);
        all.add({ records: { products: [{ ...RECORDS.products[1], id: 50, barcode: "NEW" }] } });
    };
    expect((await lookUp("NUT", all, plain, null, ask)).product).toBe(2);
    expect((await lookUp("NEW", all, plain, null, ask)).product).toBe(50);
    expect((await lookUp("NEW", all, plain, null, ask)).product).toBe(50);
    expect(asked).toEqual([["NEW"]]);
    const lost = () => Promise.reject(new Error("no network"));
    expect(await lookUp("ELSE", all, plain, null, lost)).toMatchObject({ code: "ELSE", offline: true });
});
