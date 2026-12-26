import { beforeEach, describe, expect, test } from "@odoo/hoot";
import { allowTranslations } from "@web/../tests/web_test_helpers";
import { buildRows } from "@pan_barcode/core/rows";
import { A, B, BOLT, delivery, GLUE, gs1, line, move, NUT, payload, picked, quant, receipt, scan, SPICE, STOCK, VENDOR, waiting } from "./kit";

describe.current.tags("headless");
beforeEach(allowTranslations);
const BOLT_CODE = "4006381333931";

describe("receiving", () => {
    test("pieces and boxes count, and take off what waits", () => {
        const work = receipt([[BOLT, 30]]);
        scan(work, BOLT_CODE, BOLT_CODE, "BOX-BOLT");
        expect(picked(work)).toEqual(["Bolt Vendors>Stock 2 Units", "Bolt Vendors>Stock 1 Dozens"]);
        expect(work.picked(BOLT)).toBe(14);
        expect(waiting(work, BOLT)).toBe(16);
    });

    test("more than asked: asked once, then counted", () => {
        const work = receipt([[NUT, 1]]);
        const last = scan(work, "NUT", "NUT");
        expect(last.ask).toEqual(["Nut: only 1 Units asked."]);
        expect(work.picked(NUT)).toBe(1);
        expect(last.answer().ok).toBe(true);
        expect(scan(work, "NUT").ok).toBe(true);
        expect(work.picked(NUT)).toBe(3);
    });

    test("not on the document: asked, or refused by the operation type", () => {
        const work = receipt([[NUT, 1]]);
        expect(scan(work, BOLT_CODE).ask).toEqual(["Bolt is not on this transfer."]);
        const strict = receipt([[NUT, 1]], { type: { extra: "refuse", over: "refuse" } });
        expect(scan(strict, BOLT_CODE)).toEqual({ ok: false, message: "Bolt is not on this transfer." });
        expect(scan(strict, "NUT", "NUT").ask).toBe(undefined);
        expect(strict.picked(NUT)).toBe(1);
    });

    test("nothing was planned: no questions", () => {
        const work = receipt([]);
        expect(scan(work, "NUT", "NUT").ok).toBe(true);
        expect(work.picked(NUT)).toBe(2);
    });

    test("a location after products is for those, before products for what comes", () => {
        const work = receipt([
            [BOLT, 5],
            [NUT, 5],
        ]);
        scan(work, BOLT_CODE, BOLT_CODE, "LOC-A", "NUT", "LOC-B", "LOC-A", "NUT");
        expect(picked(work)).toEqual(["Bolt Vendors>A 2 Units", "Nut Vendors>B 1 Units", "Nut Vendors>A 1 Units"]);
        expect(scan(work, "LOC-Elsewhere").ok).toBe(false);
    });

    test("a package is for what was scanned since the last one", () => {
        const work = receipt([
            [BOLT, 5],
            [NUT, 5],
        ]);
        scan(work, BOLT_CODE, BOLT_CODE, "PACK-9", "NUT");
        expect(picked(work)).toEqual(["Bolt Vendors>Stock in PACK-9 2 Units", "Nut Vendors>Stock 1 Units"]);
        expect(work.pack().ops[0].items.map((item) => [item.product, item.qty])).toEqual([[NUT, 1]]);
        expect(work.pack().ok).toBe(false);
    });

    test("undo takes back the last scan, and what waited waits again", () => {
        const work = receipt([[NUT, 3]]);
        scan(work, "NUT", "NUT");
        expect(work.undo().ops[0].qty).toBe(-1);
        expect([work.picked(NUT), waiting(work, NUT)]).toEqual([1, 2]);
        work.undo();
        expect(work.undo().ok).toBe(false);
    });

    test("typing a quantity: with what was there, to see a colleague's change", () => {
        const work = receipt([[NUT, 300]]);
        scan(work, "NUT");
        expect(work.typed(NUT)).toEqual({ qty: 1, unit: "Units", asked: 300 });
        expect(work.setQuantity(NUT, 250).ops[0]).toMatchObject({ kind: "set", qty: 250, base: 1 });
        expect([work.picked(NUT), waiting(work, NUT)]).toEqual([250, 50]);
        expect(work.setQuantity(NUT, 301).ask).toHaveLength(1);
    });

    test("GS1: grams of a weight in kilos", () => {
        const work = receipt([[SPICE, 1500]]);
        work.parser = gs1;
        scan(work, "01087171639943063103001500");
        expect(work.picked(SPICE)).toBe(1500);
    });
});

describe("lots", () => {
    test("product, then the lot; the lot stays until another one", () => {
        const work = receipt([[GLUE, 9]]);
        expect(scan(work, "GLUE").hold).toBe(true);
        expect(work.picked(GLUE)).toBe(0);
        scan(work, "NEW-1", "GLUE", "NEW-2");
        expect(picked(work)).toEqual(["Glue NEW-1 Vendors>Stock 2 Units", "Glue NEW-2 Vendors>Stock 1 Units"]);
    });

    test("a product scanned instead of the lot is that product", () => {
        const work = receipt([
            [GLUE, 9],
            [NUT, 1],
        ]);
        scan(work, "GLUE", "NUT");
        expect(picked(work)).toEqual(["Nut Vendors>Stock 1 Units"]);
        expect(work.waiting).toBe(null);
    });

    test("a serial number is one piece, once", () => {
        const work = receipt([[4, 9]]);
        scan(work, "DRILL", "S7", "S8");
        expect(scan(work, "S7")).toEqual({ ok: false, message: "S7 was already scanned." });
        expect(work.picked(4)).toBe(2);
        expect(work.setQuantity(4, 5).ok).toBe(false);
    });

    test("another lot than reserved is asked, or refused", () => {
        const lines = [line({ id: 1, product: GLUE, qty: 2, lot: 1, lot_name: "L1", location: STOCK, dest: 11 })];
        const stock = [quant(GLUE, STOCK, 5, { lot: 1 }), quant(GLUE, STOCK, 5, { lot: 2 })];
        const work = delivery([[GLUE, 2]], { lines, stock });
        expect(scan(work, "L1").ok).toBe(true);
        expect(scan(work, "L2").ask).toEqual(["L2 is not the lot that was reserved: L1"]);
        const strict = delivery([[GLUE, 2]], { lines, stock, type: { lot: "refuse" } });
        expect(scan(strict, "L2").ask).toBe(undefined);
        const known = delivery([[GLUE, 2]], { lines, stock, type: { create_lots: false } });
        expect(scan(known, "GLUE", "L9").message).toBe("L9 is not a lot of Glue.");
    });
});

describe("taking from stock", () => {
    test("the location is where Odoo reserved it, or what was scanned", () => {
        const lines = [line({ id: 1, product: NUT, qty: 2, location: A, dest: 11 })];
        const stock = [quant(NUT, A, 2), quant(NUT, B, 2)];
        const work = delivery([[NUT, 2]], { lines, stock });
        scan(work, "NUT", "LOC-B", "NUT");
        expect(picked(work)).toEqual(["Nut A>Customers 1 Units", "Nut B>Customers 1 Units"]);
        expect(waiting(work, NUT)).toBe(0);
    });

    test("more than there is: asked", () => {
        const work = delivery([[NUT, 5]], { stock: [quant(NUT, A, 1)] });
        expect(scan(work, "LOC-A", "NUT").ok).toBe(true);
        expect(scan(work, "NUT").ask).toEqual(["Odoo has 1 of Nut in A."]);
    });

    test("location first, when the operation type wants it", () => {
        const work = delivery([[NUT, 5]], { stock: [quant(NUT, A, 9)], type: { source: "required" } });
        expect(scan(work, "NUT").message).toBe("Scan the location first");
        expect(scan(work, "LOC-A", "NUT").ok).toBe(true);
    });

    test("from, products, to; and again", () => {
        const work = move([[NUT, 9]], { stock: [quant(NUT, A, 9)] });
        scan(work, "LOC-A", "NUT", "NUT", "LOC-B", "LOC-A", "NUT");
        expect(picked(work)).toEqual(["Nut A>B 2 Units", "Nut A>Stock 1 Units"]);
    });

    test("a whole package, once", () => {
        const stock = [quant(NUT, STOCK, 4, { package: 1 }), quant(BOLT, STOCK, 1, { package: 1 })];
        const asked = [
            [NUT, 4],
            [BOLT, 1],
        ];
        const work = delivery(asked, { stock });
        const ops = scan(work, "PACK1").ops;
        expect(ops.map((op) => [op.kind, op.package])).toEqual([["take", 1]]);
        expect([work.picked(NUT), work.picked(BOLT)]).toEqual([4, 1]);
        expect(scan(work, "PACK1").message).toBe("PACK1 was already scanned.");
    });
});

describe("a batch", () => {
    const pickings = [
        { id: 1, name: "OUT/1" },
        { id: 2, name: "OUT/2" },
    ];
    const batch = () =>
        delivery(
            [
                [BOLT, 2, 1],
                [BOLT, 20, 2],
            ],
            { pickings, model: "stock.picking.batch", stock: [quant(BOLT, STOCK, 99)] }
        );

    test("each piece says for which transfer; a box for two is counted in pieces", () => {
        const work = batch();
        expect(scan(work, BOLT_CODE).message).toBe("OUT/1 · Bolt: 1 / 22 Units");
        const last = scan(work, "BOX-BOLT");
        expect(last.ops.map((op) => [op.picking, op.qty, op.uom])).toEqual([
            [1, 1, 1],
            [2, 11, 1],
        ]);
        expect(scan(work, "NUT")).toEqual({ ok: false, message: "Nut is not on this batch." });
    });
});

describe("with the server", () => {
    test("scans that were not confirmed stay on top of what the server says", () => {
        const work = receipt([[NUT, 9]]);
        const [first] = scan(work, "NUT").ops;
        scan(work, "NUT");
        const mine = line({ id: 5, product: NUT, qty: 1, picked: true, location: VENDOR, dest: STOCK });
        const rest = line({ id: 1, product: NUT, qty: 8, location: VENDOR, dest: STOCK });
        const part = { ...payload("receipt", [[NUT, 9]], { lines: [mine, rest] }), only: [NUT], sig: "2" };
        expect(work.confirm({ results: [{ uid: first.uid, ok: true }], part })).toEqual([]);
        expect([work.picked(NUT), waiting(work, NUT), work.pending.length, work.sig]).toEqual([2, 7, 1, "2"]);
    });

    test("a refused scan goes off the screen, and is told", () => {
        const work = receipt([[NUT, 9]]);
        const [op] = scan(work, "NUT").ops;
        const part = { ...payload("receipt", [[NUT, 9]]), only: [NUT] };
        const refused = work.confirm({ results: [{ uid: op.uid, ok: false, message: "No" }], part });
        expect(refused.map((result) => result.message)).toEqual(["No"]);
        expect([work.picked(NUT), work.undo().ok]).toEqual([0, false]);
    });

    test("only the row that changed is another row", () => {
        const work = receipt([
            [NUT, 9],
            [BOLT, 1],
        ]);
        const before = new Map(buildRows(work).map((row) => [row.key, row]));
        scan(work, "NUT");
        const after = buildRows(work, before);
        const changed = after.filter((row) => before.get(row.key) !== row);
        expect(changed.map((row) => [row.name, row.done, row.asked, row.status])).toEqual([["Nut", 1, 9, "part"]]);
    });
});
