import { beforeEach, describe, expect, test } from "@odoo/hoot";
import { allowTranslations } from "@web/../tests/web_test_helpers";
import { FNC1_CHAR as FNC1 } from "@barcodes_gs1_nomenclature/js/barcode_parser";
import { lookUp, meaning } from "@pan_barcode/core/meaning";
import { Records } from "@pan_barcode/core/records";
import { buildRows } from "@pan_barcode/core/rows";
import { ScanQueue } from "@pan_barcode/core/queue";
import { A, B, BOLT, confirm, count, delivery, DRILL, GLUE, gs1, line, NUT, picked, plain, quant, receipt, RECORDS, scan, SETTINGS, STOCK, waiting } from "./kit";

describe.current.tags("headless");
beforeEach(allowTranslations);

const BOLT_GTIN = "0104006381333931";
const by = (separator, parser = plain) => (work) => {
    work.records.separator = separator;
    work.parser = parser;
    return work;
};
const comma = by(",");
const serials = (from, to) => Array.from({ length: to - from }, (_, at) => `N${from + at}`);

describe("what is in it", () => {
    const read = (code, separator, parser = plain, waits) => {
        const records = new Records();
        records.add({ records: RECORDS, uoms: SETTINGS.uoms, separator });
        return meaning(code, records, parser, waits);
    };

    test("without the setting nothing is split", () => {
        expect(read("DRILL,N1,N2", "").many).toBe(undefined);
        expect(read("DRILL,N1,N2", ",").many.map((part) => part.code)).toEqual(["DRILL", "N1", "N2"]);
        expect(read("DRILL;N1;N2", ";").many.length).toBe(3);
        expect(read("DRILL||N1||", "||").many.length).toBe(2);
    });

    test("an ordinary barcode with that character in it stays one", () => {
        const records = new Records();
        const cable = { ...RECORDS.products[1], id: 99, barcode: "NUT,M8" };
        records.add({ records: { products: [...RECORDS.products, cable], lots: [{ id: 9, name: "L,9", product: GLUE }] }, separator: "," });
        expect(meaning("NUT,M8", records, plain)).toMatchObject({ product: 99 });
        expect(meaning("L,9", records, plain)).toEqual({ lotName: "L,9" });
        expect(meaning("OBTVALI", records, plain)).toEqual({ command: "validate" });
    });

    test("so does one GS1 code, with that character in the lot or as its own separator", () => {
        expect(read(`${BOLT_GTIN}10LOT,1`, ",", gs1)).toMatchObject({ product: BOLT, lotName: "LOT,1" });
        expect(read(`${BOLT_GTIN}10LOT-7#3724`, "#", gs1)).toMatchObject({ product: BOLT, lotName: "LOT-7", qty: 24 });
        expect(read(`${BOLT_GTIN}10LOT-7${FNC1}3724`, ",", gs1)).toMatchObject({ product: BOLT, lotName: "LOT-7", qty: 24 });
    });

    test("several GS1 codes, each with its own separator in it", () => {
        const { many } = read(`${BOLT_GTIN}10LOT-7${FNC1}3724,${BOLT_GTIN}10LOT-8${FNC1}376`, ",", gs1);
        expect(many.map(({ product, lotName, qty }) => [product, lotName, qty])).toEqual([
            [BOLT, "LOT-7", 24],
            [BOLT, "LOT-8", 6],
        ]);
        expect(read(`${BOLT_GTIN}21A#${BOLT_GTIN}21B`, "#", gs1).many.map((part) => part.serialName)).toEqual(["A", "B"]);
    });

    test("what Odoo prints on a package is read without the GS1 nomenclature too", () => {
        const { many } = read(`${BOLT_GTIN}21tsn-1,${BOLT_GTIN}300000001510L4\t`, ",");
        expect(many[0]).toMatchObject({ product: BOLT, serialName: "tsn-1" });
        expect(many[1]).toMatchObject({ product: BOLT, lotName: "L4", qty: 15 });
    });

    test("one question to the server about all of it", async () => {
        const records = new Records();
        records.add({ separator: "," });
        const asked = [];
        const found = await lookUp("DRILL,N1,N2", records, plain, undefined, async (codes) => {
            asked.push(codes);
            records.add({ records: RECORDS });
        });
        expect(asked).toEqual([["DRILL,N1,N2", "DRILL", "N1", "N2"]]);
        expect(found.many[0].product).toBe(DRILL);
    });
});

describe("one scan", () => {
    test("a product and its serial numbers: once, and taken back at once", () => {
        const work = comma(receipt([[DRILL, 20]]));
        const result = scan(work, ["DRILL", ...serials(0, 20)].join(","));
        expect(result.ok).toBe(true);
        expect(result.complete).toBe(true);
        expect(result.message).toBe("Drill: 20 / 20 Units");
        expect(result.ops.map((op) => [op.kind, op.scans.length])).toEqual([["many", 20]]);
        expect(work.pending.length).toBe(1);
        expect([work.picked(DRILL), waiting(work, DRILL)]).toEqual([20, 0]);
        confirm(work);
        const undone = work.undo();
        expect(undone.ops).toMatchObject([{ kind: "undo", of: [result.ops[0].uid] }]);
        expect(work.picked(DRILL)).toBe(0);
        // Not confirmed yet: the same.
        scan(work, "DRILL,A1,A2");
        expect(work.picked(DRILL)).toBe(2);
        work.undo();
        expect([work.picked(DRILL), work.undo().ok]).toEqual([0, false]);
    });

    test("one that is wrong: it is named, nothing counts and nothing is left behind", () => {
        const work = comma(receipt([[DRILL, 5], [NUT, 2]]));
        scan(work, "NUT", "DRILL,N1");
        const before = JSON.stringify([work.lines, work.remember(), work.pending]);
        for (const code of ["DRILL,N2,N1,N3", "DRILL,N2,N2", "DRILL,N2,LOC-A", "DRILL,N2,PACK1"]) {
            const result = scan(work, code);
            expect(result.ok).toBe(false);
            expect(result.message).toInclude("Nothing of this barcode was counted.");
        }
        expect(scan(work, "DRILL,N2,LOC-A").message).toBe("LOC-A is not a product or a lot. Nothing of this barcode was counted.");
        const strict = comma(delivery([[BOLT, 2], [NUT, 2]], { type: { source: "required" } }));
        expect(scan(strict, "NUT,4006381333931").message).toBe("Scan the location first. Nothing of this barcode was counted.");
        expect(scan(work, "DRILL,N2,N1").message).toBe("N1 was already scanned. Nothing of this barcode was counted.");
        expect(scan(work, "GLUE,NUT").message).toInclude("Glue: the lot or serial number is missing.");
        expect(JSON.stringify([work.lines, work.remember(), work.pending])).toBe(before);
    });

    test("a lot in hand is not counted again by the product in front of the next ones", () => {
        const work = comma(receipt([[GLUE, 20]]));
        scan(work, "GLUE", "L1");
        expect(scan(work, "GLUE,L2,L2").ops[0].scans.map((op) => op.lot_name)).toEqual(["L2", "L2"]);
        expect(scan(work, "GLUE,L1,GLUE,L2").ops[0].scans.map((op) => op.lot_name)).toEqual(["L1", "L2"]);
        expect(scan(work, "GLUE,L1,GLUE").message).toBe("Glue: the lot or serial number is missing. Nothing of this barcode was counted.");
        expect(work.picked(GLUE)).toBe(5);
        const counting = comma(count());
        scan(counting, "GLUE", "L1").answer?.();
        const before = counting.counted(GLUE);
        const next = scan(counting, "GLUE,L2");
        (next.answer ? next.answer() : next).ops.forEach((op) => expect(op.scans.length).toBe(1));
        expect(counting.counted(GLUE)).toBe(before + 1);
    });

    test("questions are asked in one go", () => {
        const work = comma(receipt([[NUT, 1]]));
        const result = scan(work, "NUT,NUT,NUT,DRILL,N1,N2");
        expect(result.ask).toEqual(["Nut: only 1 Units asked.", "Drill is not on this transfer."]);
        expect(work.pending.length).toBe(0);
        const done = result.answer();
        expect(done.ops[0].scans.map((op) => [op.qty, op.yes])).toEqual([
            [1, []], // that one was asked for
            [1, ["over"]],
            [1, ["over"]],
            [1, ["extra"]],
            [1, ["extra"]],
        ]);
        expect([work.picked(NUT), work.picked(DRILL)]).toEqual([3, 2]);
    });

    test("only numbers, with a serial product in hand: it says so itself or it is asked", () => {
        const work = comma(receipt([[DRILL, 5]]));
        const asked = scan(work, "DRILL", "N1,N2");
        expect(asked.choices.map((choice) => choice.label)).toEqual(["2 numbers", "One: N1,N2"]);
        expect(work.picked(DRILL)).toBe(0);
        asked.choices[1].answer();
        expect(picked(work)).toEqual(["Drill N1,N2 Vendors>Stock 1 Units"]);
        scan(work, "N3,N4").choices[0].answer();
        expect(scan(work, "N5,N6").ok).toBe(true);
        expect(work.picked(DRILL)).toBe(5);
    });

    test("a new lot with that character in it is one lot", () => {
        const work = comma(receipt([[GLUE, 5]]));
        scan(work, "GLUE", "L1,5");
        expect(picked(work)).toEqual(["Glue L1,5 Vendors>Stock 1 Units"]);
    });

    test("taken from where each number is", () => {
        const work = comma(delivery([[DRILL, 2]], { stock: [quant(DRILL, A, 1, { lot: 3 }), quant(DRILL, B, 1, { lot: 4 })] }));
        work.records.add({ records: { lots: [{ id: 4, name: "S2", product: DRILL }] } });
        expect(scan(work, "DRILL,S1,S2,S9").ask).toEqual(["Drill: only 2 Units asked.", "Odoo has 0 of Drill S9 in B."]);
        expect(work.pending.length).toBe(0);
        expect(scan(work, "S1,S2").ok).toBe(true);
        expect(picked(work)).toEqual(["Drill S1 A>Customers 1 Units", "Drill S2 B>Customers 1 Units"]);
    });

    test("without a connection: new numbers count, what only the server knows does not", () => {
        const offline = (work, code) => work.scan({ ...meaning(code, work.records, plain), offline: true });
        const work = comma(receipt([[DRILL, 2]]));
        expect(offline(work, "DRILL,N1,N2").ok).toBe(true);
        expect(offline(comma(receipt([[NUT, 2]])), "NUT,NOBODY").message).toInclude("Not connected, and NOBODY");
        expect(offline(comma(count()), "DRILL,N1").message).toInclude("Not connected, and N1");
        expect(work.picked(DRILL)).toBe(2);
    });

    test("a count", () => {
        const work = comma(count([{ id: 1, product: DRILL, uom: 1, lot: 3, lot_name: "S1", package: false, owner: false, location: A, expected: 1, base: 0, picked: false }]));
        const result = scan(work, "DRILL,S1,N1,N2");
        expect(result.ask).toEqual(["N1 is new for Drill.", "N2 is new for Drill."]);
        const done = result.answer();
        expect(done.ops.length).toBe(1);
        expect(work.counted(DRILL)).toBe(3);
        expect(scan(work, "DRILL,N3,N1").message).toInclude("N1 was already scanned.");
        work.undo();
        expect(work.counted(DRILL)).toBe(0);
        expect(work.linesOf(DRILL).length).toBe(1);
    });

    test("a count of what Odoo only has in a package: the screen says where it was counted", () => {
        const work = comma(count([{ id: 1, product: GLUE, uom: 1, lot: 1, lot_name: "L1", package: 1, owner: false, location: A, expected: 4, base: 0, picked: false }]));
        const { ok, message, ops } = scan(work, "GLUE,L1,L2");
        expect(ok).toBe(true);
        expect(ops[0].scans.map((one) => one.package)).toEqual([1, false]);
        expect(message).toInclude(`In ${work.records.name("packages", 1)}`);
        expect(message).not.toInclude("Not in a package");
    });

    test("a blind count: what Odoo had goes along sealed, and nothing tells it", () => {
        const work = comma(count([{ id: 1, product: DRILL, uom: 1, lot: 3, lot_name: "S1", package: false, owner: false, location: A, seen: "sealed", base: 0, picked: false }]));
        const { message, ops } = scan(work, "DRILL,S1,S1");
        expect([message, ops]).toEqual(["S1 was already scanned. Nothing of this barcode was counted.", undefined]);
        const { answer } = scan(work, "DRILL,S1,N1");
        const done = answer();
        expect(done.message).toBe("Drill: 2 Units");
        expect(done.ops[0].scans.map((op) => [op.lot_name, op.seen, op.expected])).toEqual([["S1", "sealed", undefined], ["N1", undefined, 0]]);
        expect(buildRows(work).map((row) => [row.showAsked, row.asked])).toEqual([[false, 0]]);
    });

    test("two hundred serial numbers on three hundred lines", () => {
        const work = comma(receipt([[DRILL, 200], ...Array.from({ length: 300 }, () => [NUT, 1])]));
        const start = performance.now();
        scan(work, ["DRILL", ...serials(0, 200)].join(","));
        buildRows(work);
        expect(performance.now() - start).toBeLessThan(1500);
        expect(work.picked(DRILL)).toBe(200);
    });

    test("a large one is sent by itself, small ones together", async () => {
        const sent = [];
        const kept = new Map();
        const storage = { get length() { return kept.size; }, key: (at) => [...kept.keys()][at], getItem: (key) => kept.get(key), setItem: (key, value) => kept.set(key, value), removeItem: (key) => kept.delete(key) };
        const send = async (_document, scans) => {
            sent.push(scans.map((op) => op.scans?.length || 1));
            return { results: scans.map(({ uid }) => ({ uid, ok: true })) };
        };
        const queue = new ScanQueue({ storage, prefix: "q-", user: 1, send });
        const many = (uid, size) => ({ uid, kind: "many", scans: Array.from({ length: size }, () => ({})) });
        await queue.push({ model: "m", id: 1, name: "x", company: 1 }, [{ uid: "1", kind: "add" }, many("2", 200), { uid: "3", kind: "add" }, many("4", 20)]);
        expect(sent).toEqual([[1], [200], [1, 20]]);
    });
});

describe("the box that was planned", () => {
    const [one, two] = [1, 2];
    const pickings = [{ id: one, name: "OUT/1" }, { id: two, name: "OUT/2" }];
    const boxes = [21, 22, 23].map((id) => ({ id, name: `BOX-${id}`, location: false, path: `${id}/` }));
    const batch = (more = {}) => {
        const own = (id, picking, qty, result) => line({ id, product: BOLT, qty, picking, location: STOCK, dest: 11, result });
        const lines = [own(1, one, 2, 21), own(2, two, 2, 22)];
        const work = delivery([[BOLT, 2, one], [BOLT, 2, two]], { pickings, model: "stock.picking.batch", stock: [quant(BOLT, STOCK, 99)], lines, ...more });
        work.records.add({ records: { packages: boxes } });
        return work;
    };
    const CODE = "4006381333931";
    // "Bolt Stock>Customers in BOX-21 2 Units"
    const inBox = (work) => picked(work).map((text) => text.split(" in ").at(-1).replace(" Units", ""));

    test("goes in it, and the message and the row say which", () => {
        const work = batch();
        expect(scan(work, CODE).message).toInclude("To BOX-21");
        scan(work, CODE);
        expect(scan(work, CODE).message).toInclude("To BOX-22");
        expect(inBox(work)).toEqual(["BOX-21 2", "BOX-22 1"]);
        const [row] = buildRows(work);
        expect(row.details.map(({ picking, result, colour, complete, qty }) => [picking, result, colour, complete, qty])).toEqual([
            ["OUT/2", "BOX-22", 2, false, 0],
            ["OUT/1", "BOX-21", 1, true, 2],
            ["OUT/2", "BOX-22", 2, false, 1],
        ]);
    });

    test("one scan for two transfers is over their boxes", () => {
        const work = batch();
        const { ops } = work.scan({ product: BOLT, uom: 1, qty: 3 });
        expect(ops.map((op) => [op.picking, op.box, op.result, op.qty])).toEqual([[one, 21, 21, 2], [two, 22, 22, 1]]);
        expect(scan(work, "BOX-21").ok).toBe(true);
        expect(scan(work, "BOX-22").ok).toBe(true);
        expect(inBox(work)).toEqual(["BOX-21 2", "BOX-22 1"]);
    });

    test("another box is scanned as ever: what is in hand goes in it", () => {
        const work = batch();
        scan(work, CODE, CODE);
        const result = scan(work, "BOX-23");
        expect(result.ok).toBe(true);
        expect(result.ops[0].of.length).toBe(2);
        expect(inBox(work)).toEqual(["BOX-23 2"]);
        // What is in it is not in hand any more: the next box gets only what comes after.
        const next = scan(work, CODE).ops[0].uid;
        expect(scan(work, "BOX-22").ops[0].of).toEqual([next]);
        expect(inBox(work)).toEqual(["BOX-23 2", "BOX-22 1"]);
    });

    test("after going on to the next box the last one is closed", () => {
        const work = batch();
        scan(work, CODE, CODE, CODE, "BOX-23");
        expect(inBox(work)).toEqual(["BOX-21 2", "BOX-23 1"]);
    });

    test("undo: it waits for its box again", () => {
        const work = batch();
        scan(work, CODE);
        work.undo();
        expect(picked(work)).toEqual([]);
        expect(work.lines.map((item) => [item.result, item.base])).toEqual([[21, 2], [22, 2]]);
    });

    test("typed", () => {
        const work = batch();
        const { ops } = work.setQuantity(work.target(BOLT), 3);
        expect(ops.map((op) => [op.kind, op.picking, op.box, op.qty, op.base])).toEqual([["set", one, 21, 2, 0], ["set", two, 22, 1, 0]]);
    });

    test("not in a package that was reserved as a whole, or that goes somewhere else", () => {
        const whole = batch({ lines: [line({ id: 1, product: BOLT, qty: 2, picking: one, location: STOCK, dest: 11, package: 21, result: 21 })] });
        scan(whole, CODE);
        expect(whole.lines.find((item) => item.picked).result).toBe(false);
        const taken = batch();
        taken.lines = taken.lines.map((item) => ({ ...item, result: 21 }));
        scan(taken, CODE, CODE, CODE);
        expect(taken.lines.filter((item) => item.picked).map((item) => [item.picking, item.result])).toEqual([[one, 21], [two, false]]);
    });
});

describe("reserved lots that are hidden", () => {
    const work = (lot) =>
        delivery([[GLUE, 5]], { type: { hide_lots: true, lot }, stock: [quant(GLUE, STOCK, 5, { lot: 1 }), quant(GLUE, STOCK, 5, { lot: 2 })] });

    test("no question about another one, and the keypad does not name one", () => {
        for (const lot of ["ask", "refuse"]) {
            const mine = work(lot);
            expect(mine.target(GLUE).lotName).toBe("");
            expect(scan(mine, "GLUE", "L2").ok).toBe(true);
            // One that was scanned is not one that was reserved.
            expect(scan(mine, "L1").ask).toBe(undefined);
            expect(mine.picked(GLUE)).toBe(2);
        }
    });
});
