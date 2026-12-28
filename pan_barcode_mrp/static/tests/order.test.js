import { beforeEach, describe, expect, test } from "@odoo/hoot";
import { allowTranslations } from "@web/../tests/web_test_helpers";
import { buildRows } from "@pan_barcode/core/rows";
import { A, B, BOLT, confirm, DRILL, FLOUR, GLUE, line, NUT, payload, picked, quant, RECORDS, scan, STOCK, UNIT, waiting } from "@pan_barcode/../tests/kit";
import { Order } from "@pan_barcode_mrp/order";

describe.current.tags("headless");
beforeEach(allowTranslations);

const PRODUCTION = 40;
const BOLT_CODE = "4006381333931";
const LOCATIONS = [...RECORDS.locations, { id: PRODUCTION, name: "Production", path: "40/", usage: "production", barcode: "" }];

/** An order that makes `made` (the first one is the finished product) of `used`, all [[product, qty], ...]. */
function order(used, made, { stock = [], lots = [], consumption = "flexible", type = {}, products = {} } = {}) {
    const one = payload("move", [...used, ...made], { stock, type });
    const isMade = (product) => made.some(([id]) => id === product);
    const ends = (product) => (isMade(product) ? { location: PRODUCTION, dest: STOCK } : { location: STOCK, dest: PRODUCTION });
    const ids = (list) => list.map(([id]) => id);
    return new Order({
        ...one,
        document: { ...one.document, model: "mrp.production", name: "WH/MO/7", production: PRODUCTION, product: made[0][0], made: ids(made), used: ids(used), lots, consumption },
        records: { ...RECORDS, locations: LOCATIONS, products: RECORDS.products.map((product) => ({ ...product, ...products[product.id] })) },
        moves: one.moves.map((move) => ({ ...move, picking: false, location: ends(move.product).location })),
        lines: one.lines.map((item) => line({ ...item, picking: false, ...ends(item.product) })),
    });
}
const lots = { [GLUE]: {}, [DRILL]: {} };

describe("two sides", () => {
    test("components go in, the product comes out", () => {
        const work = order([[BOLT, 8]], [[NUT, 2]], { stock: [quant(BOLT, STOCK, 50)] });
        scan(work, BOLT_CODE, "NUT");
        expect(picked(work)).toEqual(["Bolt Stock>Production 1 Units", "Nut Production>Stock 1 Units"]);
        expect([waiting(work, BOLT), waiting(work, NUT)]).toEqual([7, 1]);
        confirm(work);
        work.undo();
        expect(picked(work)).toEqual(["Bolt Stock>Production 1 Units"]);
    });

    test("under headings: components, finished product, by-products", () => {
        const work = order([[BOLT, 1]], [[NUT, 1], [FLOUR, 1]], { stock: [quant(BOLT, STOCK, 5)] });
        scan(work, BOLT_CODE);
        expect(buildRows(work).map((row) => `${row.part}: ${row.name}`)).toEqual(["Components: Bolt", "Finished Product: Nut", "By-Products: Flour"]);
    });

    test("not on the order: a component, after a question; blocked by the bill of materials: refused", () => {
        const stock = [quant(BOLT, STOCK, 50)];
        const work = order([[FLOUR, 1]], [[NUT, 1]], { stock });
        const asked = scan(work, BOLT_CODE);
        expect(asked.ask).toEqual(["Bolt is not on WH/MO/7."]);
        asked.answer();
        expect(picked(work)).toEqual(["Bolt Stock>Production 1 Units"]);
        const strict = order([[BOLT, 1]], [[NUT, 1]], { stock, consumption: "strict" });
        expect(scan(strict, BOLT_CODE, BOLT_CODE)).toEqual({ ok: false, message: "Bolt: only 1 Units asked." });
        expect(scan(strict, "NUT", "NUT").ask).toEqual(["Nut: only 1 Units asked."]);
    });

    test("a product that goes in and comes out", () => {
        const work = order([[NUT, 1]], [[BOLT, 1], [NUT, 1]]);
        expect(scan(work, "NUT").message).toMatch("goes in and comes out");
        expect(work.pending).toEqual([]);
    });
});

describe("locations and packages", () => {
    const stock = [quant(BOLT, A, 5), quant(BOLT, STOCK, 50)];

    test("after the product it is where it goes; after a component where the next one comes from", () => {
        const work = order([[BOLT, 8]], [[NUT, 2]], { stock });
        scan(work, "LOC-A", BOLT_CODE, "LOC-B");
        expect(work.here).toBe(B);
        scan(work, "NUT", "LOC-A", "NUT");
        expect(picked(work)).toEqual(["Bolt A>Production 1 Units", "Nut Production>A 1 Units", "Nut Production>Stock 1 Units"]);
        expect(work.here).toBe(B);
    });

    test("the product goes in a package, components do not", () => {
        const work = order([[BOLT, 8]], [[NUT, 2]], { stock });
        scan(work, BOLT_CODE);
        expect(work.pack({ name: "BOX" }).ok).toBe(false);
        scan(work, "NUT");
        expect(work.pack({ name: "BOX" }).ok).toBe(true);
        expect(picked(work)).toEqual(["Bolt Stock>Production 1 Units", "Nut Production>Stock in BOX 1 Units"]);
    });

    test("a package of components is used up", () => {
        const work = order([[BOLT, 8]], [[NUT, 2]], { stock: [quant(BOLT, STOCK, 8, { package: 1 })] });
        expect(scan(work, "PACK1").ok).toBe(true);
        expect(work.pending[0].kind).toBe("take");
        const [taken] = work.lines.filter((item) => item.picked);
        expect([taken.package, taken.result, taken.dest, taken.qty]).toEqual([1, false, PRODUCTION, 8]);
        expect(scan(work, "PACK1").ok).toBe(false);
        // The box stays where it stands, and what is made can go in it.
        scan(work, "NUT", "PACK1");
        const made = work.lines.find((item) => item.picked && item.product === NUT);
        expect([made.result, made.dest]).toEqual([1, STOCK]);
    });

    test("a box with the same product in it: the product goes with it", () => {
        const work = order([[BOLT, 8]], [[NUT, 2]], { stock: [quant(NUT, STOCK, 3, { package: 1 })] });
        expect(scan(work, "PACK1").message).toBe("PACK1 is not a component.");
        expect(scan(work, "NUT", "PACK1").ask).toBe(undefined);
        expect(work.lines.find((item) => item.picked).result).toBe(1);
    });
});

describe("the lot of the product", () => {
    test("once for the order; a second one is refused", () => {
        const work = order([[BOLT, 8]], [[GLUE, 5]], { products: lots });
        expect(scan(work, "GLUE").hold).toBe(true);
        expect(work.numbered).toBe(GLUE);
        scan(work, "NEW-1", "GLUE", "GLUE");
        expect(picked(work)).toEqual(["Glue NEW-1 Production>Stock 3 Units"]);
        expect(work.numbered).toBe(false);
        expect(scan(work, "NEW-2").message).toBe("WH/MO/7 makes lot NEW-1.");
    });

    test("the office gave it one", () => {
        const work = order([[BOLT, 8]], [[GLUE, 5]], { lots: ["L1"] });
        expect(scan(work, "GLUE").ok).toBe(true);
        expect(picked(work)).toEqual(["Glue L1 Production>Stock 1 Units"]);
        expect(scan(work, "L2").ok).toBe(false);
    });

    test("a serial number for each piece", () => {
        const work = order([[BOLT, 8]], [[DRILL, 3]]);
        scan(work, "DRILL", "N1");
        expect(work.numbered).toBe(DRILL);
        expect(work.scan({ product: DRILL, lotName: "N2" }).ok).toBe(true);
        expect(scan(work, "N2").message).toBe("N2 was already scanned.");
        expect(work.picked(DRILL)).toBe(2);
    });

    test("new lots of components only when the operation type makes them", () => {
        const work = (type) => order([[GLUE, 5]], [[NUT, 1]], { type, stock: [quant(GLUE, STOCK, 5, { lot: 1 })] });
        expect(scan(work({ create_component_lots: false }), "GLUE", "NEW").message).toBe("NEW is not a lot of Glue.");
        expect(scan(work({ create_component_lots: true }), "GLUE", "NEW").ask.length).toBeGreaterThan(0);
        expect(work({}).numbered).toBe(false);
    });
});

describe("scrap", () => {
    const stock = [quant(BOLT, STOCK, 10), quant(GLUE, STOCK, 5, { lot: 1 })];

    test("asked, sent once, and not a component of the product", () => {
        const work = order([[BOLT, 8], [GLUE, 1]], [[NUT, 2]], { stock });
        scan(work, BOLT_CODE);
        work.startScrap();
        const { keypad } = scan(work, BOLT_CODE);
        expect([keypad.name, keypad.place, keypad.qty]).toEqual(["Scrap Bolt", "From Stock", 1]);
        expect(work.setQuantity(keypad, 10).message).toBe("Bolt: only 9 Units to scrap. From Stock");
        const asked = work.setQuantity(keypad, 2);
        expect(asked.choices.map((choice) => choice.label)).toEqual(["Scrap"]);
        expect(work.pending.length).toBe(1);
        const [op] = asked.choices[0].answer().ops;
        expect([op.kind, op.product, op.qty, op.uom, op.location]).toEqual(["scrap", BOLT, 2, UNIT, STOCK]);
        expect(picked(work)).toEqual(["Bolt Stock>Production 1 Units"]);
        // The next one is a component again, and undo is about that.
        scan(work, BOLT_CODE);
        expect(work.picked(BOLT)).toBe(2);
        work.undo();
        work.undo();
        expect(work.picked(BOLT)).toBe(0);
        expect(work.undo().ok).toBe(false);
    });

    test("with its lot, also after a reload in between", () => {
        const work = order([[BOLT, 8], [GLUE, 1]], [[NUT, 2]], { stock });
        work.startScrap();
        expect(scan(work, "GLUE").hold).toBe(true);
        const again = order([[BOLT, 8], [GLUE, 1]], [[NUT, 2]], { stock });
        again.restore(JSON.parse(JSON.stringify(work.remember())));
        expect(again.scraps).toBe(true);
        expect(scan(again, "L1").keypad.name).toBe("Scrap Glue L1");
        expect([again.scraps, again.pending.length]).toEqual([false, 0]);
    });

    test("not of what is made or not used, and undo stops it", () => {
        const work = order([[BOLT, 8]], [[NUT, 2]], { stock });
        work.startScrap();
        expect(scan(work, "NUT").message).toMatch("Validate first");
        expect(scan(work, "2112345000008").ok).toBe(false);
        work.undo();
        expect(scan(work, "NUT").ok).toBe(true);
        expect(work.picked(NUT)).toBe(1);
    });
});

test("serial numbers of components and of what is made, in one code", () => {
    const work = order([[DRILL, 1]], [[GLUE, 2]], { stock: [quant(DRILL, A, 1, { lot: 3 })] });
    work.records.add({ separator: "," });
    const result = scan(work, "DRILL,S1,GLUE,G1");
    expect(result.ops.map((op) => [op.kind, op.scans.length])).toEqual([["many", 2]]);
    expect(picked(work)).toEqual(["Drill S1 A>Production 1 Units", "Glue G1 Production>Stock 1 Units"]);
    work.undo();
    expect(picked(work)).toEqual([]);
    work.startScrap();
    expect(scan(work, "DRILL,S1,GLUE,G1")).toMatchObject({ ok: false, message: "Scan the component to scrap" });
});

test("the questions of Validate", () => {
    const work = order([[BOLT, 8]], [[NUT, 2]]);
    const missing = [{ name: "Bolt", qty: 8, uom: "Units", expected: 4 }];
    const labels = (answer) => work.question({ missing, ...answer }).choices.map(([label]) => label);
    expect(labels({ ask: "make", nothing: true })).toEqual(["Take Everything"]);
    expect(labels({ ask: "make" })).toEqual(["All Made"]);
    expect(labels({ ask: "components" })).toEqual(["As Planned", "Only What Was Scanned"]);
    expect(labels({ ask: "components", strict: true })).toEqual(["As Planned"]);
    expect(work.question({ ask: "more", missing }).lines).toEqual(["Bolt: 8 / 4 Units"]);
});

describe("by hand", () => {
    const stock = [quant(BOLT, STOCK, 10), quant(BOLT, A, 5)];
    const used = [[BOLT, 8]];
    const made = [[NUT, 2]];

    test("a component with its quantity, and where the product goes", () => {
        const work = order(used, made, { stock });
        const add = work.scan({ product: BOLT, qty: 4, hand: ["product", "quantity"] });
        expect(add.ops[0]).toMatchObject({ kind: "add", product: BOLT, qty: 4, hand: ["product", "quantity"] });
        scan(work, "NUT");
        expect(work.scan({ dest: B, chosen: true }).ops[0]).toMatchObject({ kind: "place", dest: B, hand: ["dest"] });
        expect(picked(work)).toEqual(["Bolt Stock>Production 4 Units", "Nut Production>B 1 Units"]);
    });

    test("scrap says what was by hand and where it was taken", () => {
        const work = order(used, made, { stock });
        work.scan({ location: A, chosen: true });
        work.startScrap();
        const { keypad } = work.scan({ product: BOLT, hand: ["product"] });
        const [op] = work.setQuantity(keypad, 2).choices[0].answer().ops;
        expect(op).toMatchObject({ kind: "scrap", location: A, here: A, hand: ["product", "quantity", "source"] });
    });

    test("typing off: scrap goes one by one", () => {
        const work = order(used, made, { stock, type: { typing: false } });
        work.startScrap();
        const asked = scan(work, BOLT_CODE);
        expect(asked.keypad).toBe(undefined);
        const sure = asked.choices[0].answer();
        expect([sure.keypad, sure.ask]).toEqual([undefined, ["Bolt: 1 Units"]]);
        expect(sure.choices[0].answer().ops[0]).toMatchObject({ kind: "scrap", qty: 1, hand: [] });
    });

    test("product required", () => {
        const work = order(used, made, { stock, type: { product: "required" } });
        expect(work.scan({ product: BOLT, hand: ["product"] }).message).toBe("Products cannot be entered by hand here.");
        expect(scan(work, BOLT_CODE).ok).toBe(true);
    });
});
