import { beforeEach, describe, expect, test } from "@odoo/hoot";
import { allowTranslations } from "@web/../tests/web_test_helpers";
import { knownLocations, knownLots, knownProducts, packsOf, sidesOf } from "@pan_barcode/core/hand";
import { Keys } from "@pan_barcode/core/keys";
import { meaning } from "@pan_barcode/core/meaning";
import { A, B, BOLT, count, delivery, DRILL, GLUE, move, NUT, picked, plain, quant, receipt, scan, STOCK } from "./kit";

describe.current.tags("headless");
beforeEach(allowTranslations);

const BOLT_CODE = "4006381333931";
/** The same codes, typed. */
function type(work, ...codes) {
    let result;
    for (const code of codes) {
        result = work.scan({ ...meaning(code, work.records, plain, work.waiting?.product), typed: true });
    }
    return result;
}
const required = (...names) => ({ type: Object.fromEntries(names.map((name) => [name, "required"])) });
const hands = (result) => result.ops.map((op) => op.hand);
const NO = {
    product: "Products cannot be entered by hand here.",
    lot: "Lots and serial numbers cannot be entered by hand here.",
    place: "Locations cannot be entered by hand here.",
};

describe("a code that was typed", () => {
    test("counts as the scan of it, and says that it was typed", () => {
        const [one, two] = [receipt([[NUT, 9]]), receipt([[NUT, 9]])];
        scan(one, "LOC-A", "NUT", "NUT");
        const last = type(two, "LOC-A", "NUT", "NUT");
        expect(picked(two)).toEqual(picked(one));
        expect(hands(last)).toEqual([["product", "dest"]]);
        expect(hands(scan(one, "NUT"))).toEqual([[]]);
    });

    test("product required: refused, scanning goes on", () => {
        const work = receipt([[NUT, 9]], required("product"));
        expect(type(work, "NUT").message).toBe(NO.product);
        expect(work.pending).toEqual([]);
        expect(scan(work, "NUT").ok).toBe(true);
    });

    test("lot required: the product may be typed, its lot not", () => {
        const work = receipt([[GLUE, 9]], required("tracking"));
        expect(type(work, "GLUE").hold).toBe(true);
        expect(type(work, "L1").message).toBe(NO.lot);
        expect(type(work, "NEW-LOT").message).toBe(NO.lot);
        expect(hands(scan(work, "NEW-LOT"))).toEqual([["product"]]);
    });

    test("product required: a lot that is typed cannot say which product it is", () => {
        const work = receipt([[GLUE, 9]], required("product"));
        expect(type(work, "L1").message).toBe(NO.product);
        expect(scan(work, "GLUE").hold).toBe(true);
        expect(hands(type(work, "L1"))).toEqual([["lot"]]);
    });

    test("several in one code, typed: as strict as one by one", () => {
        const work = receipt([[DRILL, 9]], required("tracking"));
        work.records.separator = ",";
        expect(type(work, "DRILL,N1,N2").message).toInclude(NO.lot);
        expect(work.pending).toEqual([]);
        expect(scan(work, "DRILL,N1,N2").ops[0].scans.map((op) => op.hand)).toEqual([[], []]);
        const free = receipt([[DRILL, 9]]);
        free.records.separator = ",";
        const [first, second] = type(free, "DRILL,N1,N2").ops[0].scans.map((op) => op.hand);
        expect([first.includes("product"), first.includes("lot"), second.includes("lot")]).toEqual([true, true, true]);
    });

    test("locations required", () => {
        const work = move([[NUT, 9]], { stock: [quant(NUT, A, 9)], ...required("source", "destination") });
        expect(type(work, "LOC-A").message).toBe(NO.place);
        expect(scan(work, "LOC-A", "NUT").ok).toBe(true);
        expect(type(work, "LOC-B").message).toBe(NO.place);
        expect(scan(work, "LOC-B").ok).toBe(true);
        expect(picked(work)).toEqual(["Nut A>B 1 Units"]);
    });

    test("a package is what is in it", () => {
        const stock = [quant(NUT, STOCK, 4, { package: 1 })];
        const work = delivery([[NUT, 4]], { stock, ...required("product") });
        expect(type(work, "PACK1").message).toBe(NO.product);
        expect(scan(work, "PACK1").ok).toBe(true);
    });
});

describe("chosen from a list", () => {
    test("a product with its quantity asks what a scan of it asks", () => {
        const work = receipt([[NUT, 5]]);
        const chosen = { product: NUT, qty: 7, hand: ["product", "quantity"] };
        const asked = work.scan(chosen);
        expect(asked.ask).toEqual(["Nut: only 5 Units asked."]);
        expect(work.pending).toEqual([]);
        expect(asked.answer().ops[0]).toMatchObject({ kind: "add", qty: 7, hand: ["product", "quantity"], yes: ["over"] });
        expect(work.scan({ product: BOLT, qty: 1, hand: ["product"] }).ask).toEqual(["Bolt is not on this transfer."]);
        expect(work.picked(NUT)).toBe(7);
    });

    test("the quantity waits for the lot", () => {
        const work = receipt([[GLUE, 9]]);
        expect(work.scan({ product: GLUE, qty: 6, hand: ["product", "quantity"] }).hold).toBe(true);
        const last = work.scan({ lotName: "L2", hand: ["lot"] });
        expect([...last.ops[0].hand].sort()).toEqual(["lot", "product", "quantity"]);
        expect(picked(work)).toEqual(["Glue L2 Vendors>Stock 6 Units"]);
    });

    test("typing off: no quantity by hand", () => {
        const work = receipt([[NUT, 5]], { type: { typing: false } });
        expect(work.scan({ product: NUT, qty: 5, hand: ["product", "quantity"] }).ok).toBe(false);
        expect(work.scan({ product: NUT, hand: ["product"] }).ok).toBe(true);
    });

    test("where it comes from and where it goes", () => {
        const work = move([], { stock: [quant(NUT, A, 9), quant(NUT, B, 9)] });
        expect(work.scan({ location: B, chosen: true }).message).toBe("Take from B");
        expect(hands(scan(work, "NUT"))).toEqual([["source"]]);
        // Chosen to take from: also right after a product, where a scan would say where that goes.
        expect(work.scan({ location: A, chosen: true }).message).toBe("Take from A");
        scan(work, "NUT");
        expect(work.scan({ dest: B, chosen: true }).ops[0]).toMatchObject({ kind: "place", dest: B, hand: ["dest"] });
    });

    test("a location that is scanned after it is not by hand any more", () => {
        const work = move([], { stock: [quant(NUT, A, 9)] });
        work.scan({ location: A, chosen: true });
        scan(work, "LOC-A");
        expect(hands(scan(work, "NUT"))).toEqual([[]]);
    });

    test("it is still by hand after a reload", () => {
        const stock = [quant(NUT, A, 9)];
        const work = move([], { stock });
        work.scan({ location: A, chosen: true });
        const again = move([], { stock });
        again.restore(JSON.parse(JSON.stringify(work.remember())));
        expect(hands(scan(again, "NUT"))).toEqual([["source"]]);
    });
});

describe("a row that is tapped", () => {
    test("its product was not scanned", () => {
        const work = receipt([[NUT, 5]], required("product"));
        work.choose(NUT);
        expect(work.setQuantity(work.target(NUT), 5).message).toBe(NO.product);
        scan(work, "NUT");
        expect(work.setQuantity(work.target(NUT), 5).ok).toBe(true);
        expect(work.picked(NUT)).toBe(5);
    });

    test("its lot is the one Odoo planned, nobody scanned it", () => {
        const stock = [quant(GLUE, A, 9, { lot: 1 })];
        const lines = [{ id: 1, product: GLUE, qty: 5, base: 5, uom: 1, picked: false, lot: 1, lot_name: "L1", location: A, dest: 11, picking: 7, package: false, result: false, owner: false, placed: false }];
        const work = delivery([[GLUE, 5]], { stock, lines, ...required("tracking") });
        work.choose(GLUE);
        expect(work.setQuantity(work.target(GLUE), 5).message).toBe(NO.lot);
        scan(work, "GLUE", "L1");
        expect(work.setQuantity(work.target(GLUE), 5).ok).toBe(true);
    });
});

describe("source location required", () => {
    const stock = [quant(NUT, A, 9), quant(NUT, STOCK, 4, { package: 1 })];

    test("a package or a row of another shelf is not from there", () => {
        const work = delivery([[NUT, 9]], { stock, ...required("source") });
        expect(scan(work, "PACK1").message).toBe("Scan the location first");
        scan(work, "LOC-B");
        expect(scan(work, "PACK1").message).toBe("Scan the location first");
        scan(work, "LOC-Stock");
        expect(scan(work, "PACK1").ops[0]).toMatchObject({ kind: "take", here: STOCK });
        expect(scan(work, "NUT").ops[0].here).toBe(STOCK);
    });
});

describe("the lists on the device", () => {
    const names = (list) => list.map((item) => item.name);

    test("products, by every word", () => {
        const work = receipt([[NUT, 5]]);
        expect(names(knownProducts(work, "nu"))).toEqual(["Nut"]);
        expect(names(knownProducts(work, "BOX-bolt"))).toEqual(["Bolt"]);
        expect(names(knownProducts(work, "bolt nut"))).toEqual([]);
        const strict = receipt([[NUT, 5]], { type: { extra: "refuse" } });
        expect(names(knownProducts(strict, ""))).toEqual(["Nut"]);
        expect(knownProducts(count(), "")).toHaveLength(6);
    });

    test("locations of the sides that there are", () => {
        const sides = (work) => sidesOf(work).map((side) => side.name);
        expect(sides(receipt([[NUT, 5]]))).toEqual(["dest"]);
        expect(sides(delivery([[NUT, 5]]))).toEqual(["source"]);
        expect(sides(move([]))).toEqual(["source", "dest"]);
        expect(sides(move([], required("source")))).toEqual(["dest"]);
        expect(sides(count())).toEqual([]);
        expect(names(knownLocations(move([]), STOCK, ""))).toEqual(["Stock", "A", "B"]);
        expect(names(knownLocations(move([]), STOCK, "loc-b"))).toEqual(["B"]);
    });

    test("lots that are where it is taken, or all that can come in", () => {
        const stock = [quant(GLUE, A, 4, { lot: 1 }), quant(GLUE, B, 3, { lot: 1 }), quant(GLUE, B, 2, { lot: 2 })];
        const work = delivery([[GLUE, 5]], { stock });
        const lots = (text = "") => knownLots(work, GLUE, text).map((lot) => lot.name);
        expect(lots()).toEqual(["L1", "L2"]);
        scan(work, "LOC-A");
        expect(lots()).toEqual(["L1"]);
        expect(knownLots(receipt([[GLUE, 5]]), GLUE, "2").map((lot) => lot.name)).toEqual(["L2"]);
    });

    test("packagings in the unit of the product", () => {
        const work = receipt([[NUT, 5]]);
        work.records.products.get(BOLT).packs = [2];
        work.records.products.get(DRILL).packs = [2];
        expect(packsOf(work, BOLT)).toEqual([{ id: 2, name: "Dozens", qty: 12 }]);
        expect([packsOf(work, DRILL), packsOf(work, NUT)]).toEqual([[], []]);
        delete work.records.products.get(BOLT).packs;
        delete work.records.products.get(DRILL).packs;
    });
});

describe("a scanner or a person in a field", () => {
    /** Types `text` with `gap` ms between two keys, after `field` was in it. */
    function keys(text, gap, field = "", keys_ = new Keys(), start = 1000) {
        [...text].forEach((key, at) => keys_.add(key, start + at * gap, field + text.slice(0, at)));
        return [keys_, start + (text.length - 1) * gap];
    }

    test("a scanner with Enter; what was in the field stays", () => {
        for (const gap of [0, 2, 15, 40]) {
            const [found, last] = keys("ABC-123", gap, "gl");
            expect(found.end(last + gap)).toEqual({ code: "ABC-123", before: "gl" });
        }
    });

    test("somebody who types, also a fast one", () => {
        for (const gap of [80, 120, 300]) {
            const [found, last] = keys("ABC-123", gap);
            expect(found.end(last + gap)).toBe(null);
        }
        const [found, last] = keys("12", 5);
        expect(found.end(last + 5)).toBe(null);
    });

    test("a word that was typed, and then a scan", () => {
        const [found, last] = keys("glue", 120);
        keys("ABC-123", 5, "glue", found, last + 400);
        expect(found.end(last + 400 + 7 * 5)).toEqual({ code: "ABC-123", before: "glue" });
    });

    test("a scanner without Enter, only when there is no doubt", () => {
        expect(keys("4006381333931", 10)[0].pause()).toEqual({ code: "4006381333931", before: "" });
        expect(keys("40063", 10)[0].pause()).toBe(null);
        expect(keys("4006381333931", 45)[0].pause()).toBe(null);
    });

    test("pasted, then Enter by hand", () => {
        const found = new Keys();
        found.add("4006381333931", 1000, "");
        expect(found.end(1600)).toBe(null);
    });
});
