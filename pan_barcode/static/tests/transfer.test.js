import { beforeEach, describe, expect, test } from "@odoo/hoot";
import { allowTranslations } from "@web/../tests/web_test_helpers";
import { buildRows } from "@pan_barcode/core/rows";
import { A, B, BOLT, confirm, CUSTOMER, delivery, DRILL, ELSEWHERE, GLUE, gs1, line, move, NUT, payload, picked, quant, receipt, refuse, scan, SPICE, STOCK, UNIT, VENDOR, waiting } from "./kit";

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

    test("products, a package, then the location: the location is for all of it", () => {
        const work = receipt([[NUT, 5]]);
        const uids = [...scan(work, "NUT").ops, ...scan(work, "NUT", "PACK-9", "LOC-A").ops];
        expect(picked(work)).toEqual(["Nut Vendors>A in PACK-9 2 Units"]);
        expect(work.pending.at(-1)).toMatchObject({ kind: "place", dest: A });
        expect(work.pending.at(-1).of[0]).toBe(uids[0].uid);
        expect(work.pending.at(-1).of).toHaveLength(2);
        // And the next location is for what comes.
        scan(work, "LOC-B", "NUT");
        expect(picked(work).at(-1)).toBe("Nut Vendors>B 1 Units");
    });

    test("a location that was refused: the products still wait for one", () => {
        const work = receipt([[NUT, 5]]);
        const [op] = scan(work, "NUT", "LOC-A").ops;
        refuse(work, op);
        expect(scan(work, "LOC-B").ops[0]).toMatchObject({ kind: "place", dest: B, of: op.of });
    });

    test("products for different locations do not go in one package", () => {
        const work = receipt([[NUT, 5]]);
        scan(work, "NUT", "LOC-A", "NUT", "LOC-B");
        expect(work.pack().message).toBe("These go to different locations. Put them in packages per location.");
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

    test("a subcontractor's goods come from where their move does", () => {
        const work = receipt([[BOLT, 5], [NUT, 5]]);
        work.moves[0].location = ELSEWHERE;
        scan(work, BOLT_CODE, "NUT");
        expect(picked(work)).toEqual(["Bolt Elsewhere>Stock 1 Units", "Nut Vendors>Stock 1 Units"]);
    });

    test("a package is for what was scanned since the last one", () => {
        const work = receipt([
            [BOLT, 5],
            [NUT, 5],
        ]);
        scan(work, BOLT_CODE, BOLT_CODE, "PACK-9", "NUT");
        expect(picked(work)).toEqual(["Bolt Vendors>Stock in PACK-9 2 Units", "Nut Vendors>Stock 1 Units"]);
        const nut = work.recent.at(-1).uid;
        expect(work.pack().ops[0].of).toEqual([nut]);
        expect(work.pack().ok).toBe(false);
    });

    test("undo takes back the last scan, and what waited waits again", () => {
        const work = receipt([[NUT, 3]]);
        const [last] = scan(work, "NUT", "NUT").ops;
        expect(work.undo().ops[0]).toMatchObject({ kind: "undo", of: [last.uid] });
        expect([work.picked(NUT), waiting(work, NUT)]).toEqual([1, 2]);
        work.undo();
        expect(work.undo().ok).toBe(false);
    });

    test("typing a quantity: with what was there, to see a colleague's change", () => {
        const work = receipt([[NUT, 300]]);
        scan(work, "NUT");
        const target = work.target(NUT);
        expect(target).toMatchObject({ qty: 1, unit: "Units", asked: 300, place: "" });
        expect(work.setQuantity(target, 250).ops[0]).toMatchObject({ kind: "set", qty: 250, base: 1 });
        expect([work.picked(NUT), waiting(work, NUT)]).toEqual([250, 50]);
        expect(work.setQuantity(work.target(NUT), 301).ask).toHaveLength(1);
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

    test("another product while one waits for its lot: that one is not counted, and named", () => {
        const work = receipt([[GLUE, 9], [NUT, 1]]);
        scan(work, "GLUE", "GLUE", "L1", "NUT");
        expect(work.takeDropped()).toBe(null);
        scan(work, "GLUE", "NUT");
        scan(work, "DRILL"); // a question first: more NUT than asked was not answered yet
        expect(work.takeDropped()).toBe(GLUE);
        expect(work.takeDropped()).toBe(null);
        expect(work.picked(GLUE)).toBe(1);
    });

    test("a package or a shelf of somebody else is not a new lot", () => {
        const work = receipt([[GLUE, 9]]);
        expect(scan(work, "GLUE", "PACK-9").message).toBe("Scan the lot or serial number first");
        work.records.add({ no_lots: { "FAR-SHELF": "FAR-SHELF is the barcode of a location, not a lot number." } });
        expect(scan(work, "FAR-SHELF").message).toBe("FAR-SHELF is the barcode of a location, not a lot number.");
        expect(scan(work, "NEW-1", "FAR-SHELF").ok).toBe(false);
        expect(work.picked(GLUE)).toBe(1);
        expect(scan(work, "PACK-9").message).toBe("Packed in PACK-9");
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
        expect(work.setQuantity(work.target(4), 5).ok).toBe(false);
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

describe("undo and the lot in hand", () => {
    const asked = [
        [GLUE, 9],
        [NUT, 3],
    ];

    test("the next scan does not get the lot of another product", () => {
        const work = receipt([[5, 3], ...asked], { type: {} });
        scan(work, "GLUE", "L1", "DRILL", "S9");
        work.undo();
        expect([work.current, work.lotName]).toEqual([4, ""]);
        expect(scan(work, "DRILL").hold).toBe(true);
    });

    test("back to the lot before, of the same product", () => {
        const work = receipt(asked);
        scan(work, "GLUE", "L1", "L2");
        work.undo();
        expect(work.lotName).toBe("L1");
        work.undo();
        expect(work.lotName).toBe("");
    });

    test("a refused lot is not the lot in hand any more", () => {
        const work = receipt(asked);
        const [op] = scan(work, "GLUE", "NEW").ops;
        refuse(work, op);
        expect(scan(work, "GLUE").hold).toBe(true);
    });

    test("undo of a refused scan is not possible, of the one before it is", () => {
        const work = receipt(asked);
        const [first] = scan(work, "NUT").ops;
        const [second] = scan(work, "NUT").ops;
        refuse(work, second);
        expect(work.undo().ops[0].of).toEqual([first.uid]);
        expect(work.undo().ok).toBe(false);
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

    test("asked per place, owner and package: not what lies next to it", () => {
        const stock = [quant(NUT, A, 1), quant(NUT, A, 5, { package: 1 }), quant(NUT, A, 5, { owner: 9 })];
        const work = delivery([[NUT, 20]], { stock, lines: [] });
        scan(work, "LOC-A", "NUT");
        for (let at = 0; at < 5; at++) {
            expect(scan(work, "NUT").ok).toBe(true);
        }
        expect(work.lines.filter((item) => item.package).map((item) => item.qty)).toEqual([5]);
        const last = scan(work, "NUT");
        expect(last.ask).toEqual(["Nut in A is of Owner."]);
        expect(last.answer().ops[0]).toMatchObject({ owner: 9, yes: ["owner"] });
    });

    test("one more than there is in a package did not come out of that package", () => {
        const stock = [quant(NUT, A, 1), quant(NUT, A, 5, { package: 1 })];
        const work = delivery([[NUT, 20]], { stock, lines: [] });
        scan(work, "PACK1", "NUT");
        const last = scan(work, "NUT");
        expect(last.ask).toEqual(["Odoo has 1 of Nut in A."]);
        expect(last.answer().ops[0]).toMatchObject({ package: false, location: A, yes: ["stock"] });
    });

    test("typed: for the row that was tapped, or the location that was scanned", () => {
        const stock = [quant(NUT, A, 9), quant(NUT, B, 9)];
        const lines = [line({ id: 1, product: NUT, qty: 4, location: A, dest: 11 }), line({ id: 2, product: NUT, qty: 4, location: B, dest: 11 })];
        const work = delivery([[NUT, 8]], { lines, stock });
        const target = work.target(NUT, B);
        expect(target).toMatchObject({ qty: 0, asked: 4, place: "From B" });
        expect(work.setQuantity(target, 3).ops[0]).toMatchObject({ location: B, qty: 3, base: 0 });
        expect(picked(work)).toEqual(["Nut B>Customers 3 Units"]);
        scan(work, "LOC-A");
        expect(work.target(NUT).place).toBe("From A");
        expect(work.target(NUT, B).qty).toBe(3);
        expect(buildRows(work).map((row) => [row.location, row.place, row.done])).toEqual([
            ["A", A, 0],
            ["B", B, 3],
        ]);
    });

    test("typed over what is in a package that the server did not name yet", () => {
        const work = receipt([[NUT, 8]]);
        const [first] = scan(work, "NUT").ops;
        work.pack();
        const target = work.target(NUT);
        expect(target).toMatchObject({ qty: 1, place: "To a new package" });
        expect(work.setQuantity(target, 5).ops[0]).toMatchObject({ qty: 5, base: 1, like: first.uid });
    });

    test("the server names the package while the quantity is typed, or just after", () => {
        for (const early of [true, false]) {
            const work = receipt([[NUT, 8]]);
            const [add] = scan(work, "NUT").ops;
            const [pack] = work.pack().ops;
            const target = work.target(NUT);
            const piece = { ...work.piecesOf([add.uid])[0], result: 55 };
            const lines = [line({ id: 5, product: NUT, qty: 1, picked: true, location: VENDOR, dest: STOCK, result: 55 })];
            const part = { ...payload("receipt", [[NUT, 8]], { lines }), only: [NUT], sig: "2" };
            const results = [{ uid: add.uid, ok: true, booked: [piece] }, { uid: pack.uid, ok: true, booked: [] }];
            const answer = () => work.confirm({ results, part });
            early && answer();
            work.setQuantity(target, 0);
            early || answer();
            expect(work.picked(NUT)).toBe(0);
        }
    });

    test("typed on a receipt with the location scanned first", () => {
        const work = receipt([[NUT, 8]]);
        scan(work, "LOC-B");
        expect(work.setQuantity(work.target(NUT), 8).ops[0]).toMatchObject({ dest: B, placed: true });
        expect(picked(work)).toEqual(["Nut Vendors>B 8 Units"]);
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

describe("packages", () => {
    const stock = [quant(NUT, A, 4, { package: 6 }), quant(BOLT, A, 1, { package: 7 }), quant(NUT, A, 50)];
    const asked = [
        [NUT, 4],
        [BOLT, 1],
    ];

    test("a pallet: everything on it, once", () => {
        const work = delivery(asked, { stock });
        const [op] = scan(work, "PALLET").ops;
        expect(op).toMatchObject({ kind: "take", package: 5, seen: { [NUT]: 4, [BOLT]: 1 }, yes: [] });
        expect([work.picked(NUT), work.picked(BOLT)]).toEqual([4, 1]);
        expect(scan(work, "PACK6").message).toBe("PACK6 was already scanned.");
        work.undo();
        expect([work.picked(NUT), work.picked(BOLT)]).toEqual([0, 0]);
    });

    test("a box of it first: the pallet is not taken a second time", () => {
        const work = delivery(asked, { stock });
        scan(work, "PACK6");
        expect(scan(work, "PALLET").message).toBe("PALLET was already scanned.");
        expect([work.picked(NUT), work.picked(BOLT)]).toEqual([4, 0]);
    });

    test("another quantity of a package that went whole: only 0, and that takes all of it off", () => {
        const work = delivery(asked, { stock });
        scan(work, "PALLET");
        expect(work.setQuantity(work.target(NUT), 1).message).toBe("PACK6 goes as a whole. Type 0 to take it off.");
        expect([work.picked(NUT), work.picked(BOLT)]).toEqual([4, 1]);
        const [take] = work.pending;
        expect(work.setQuantity(work.target(NUT), 0).ops[0]).toMatchObject({ kind: "undo", of: [take.uid] });
        expect([work.picked(NUT), work.picked(BOLT)]).toEqual([0, 0]);
    });

    test("a package with a product in it that the screen does not have: asked, not taken in part", () => {
        const work = delivery(asked, { stock });
        work.records.add({ records: { packages: [{ id: 5, name: "PALLET", location: A, path: "5/", more: [12345] }] } });
        expect(work.records.package("PALLET")).toBe(undefined);
        expect(work.records.package("PACK6").id).toBe(6);
    });

    test("a serial number on another location than the one scanned: said where, no yes", () => {
        const work = move([], { stock: [quant(DRILL, A, 1, { lot: 3 })] });
        work.records.serials = {};
        scan(work, "LOC-B", "DRILL");
        const last = scan(work, "S1");
        expect([last.message, last.ask]).toEqual(["S1 is in A.", undefined]);
        scan(work, "LOC-A", "DRILL");
        expect(scan(work, "S1").ok).toBe(true);
    });

    test("a box taken off a pallet: what is put on the pallet stays where the pallet is", () => {
        const work = move([], { stock });
        const putIn = (name) => {
            const asks = scan(work, "4006381333931");
            asks.ask && asks.answer();
            const both = scan(work, name);
            both.choices && both.choices[0].answer();
        };
        scan(work, "PACK6");
        putIn("PALLET");
        expect(work.pending.at(-1)).toMatchObject({ kind: "pack", package: 5, home: A });
        putIn("PACK6");
        expect(work.pending.at(-1)).toMatchObject({ kind: "pack", package: 6, home: STOCK });
    });

    test("more in it than asked: only that yes goes along", () => {
        const work = delivery([[NUT, 2], [BOLT, 1]], { stock });
        const asks = scan(work, "PALLET");
        expect(asks.ask).toEqual(["Nut: only 2 Units asked."]);
        expect(asks.answer().ops[0].yes).toEqual(["over"]);
    });

    test("products in hand and a package with something in it: put in, or take", () => {
        const work = move([], { stock });
        const both = scan(work, "NUT", "PACK6");
        expect(both.choices.map((choice) => choice.label)).toEqual(["Put in PACK6", "Take PACK6"]);
        both.choices[0].answer();
        expect(picked(work)).toEqual(["Nut A>A in PACK6 1 Units"]);
        const other = move([], { stock });
        scan(other, "NUT", "PACK6").choices[1].answer();
        expect(other.picked(NUT)).toBe(5);
    });

    test("a package that something was put in does not go along any more", () => {
        const work = move([], { stock });
        scan(work, "NUT", "PACK6").choices[0].answer();
        for (const code of ["PACK6", "PALLET"]) {
            const last = scan(work, code);
            expect([last.ok, last.message, last.choices]).toEqual([false, `Products were put in ${code}. Undo that to move it.`, undefined]);
        }
        expect(scan(work, "PACK7").ok).toBe(true);
        expect(work.picked(NUT)).toBe(1);
    });

    test("a package that stands somewhere: what goes in it goes there", () => {
        const work = receipt([[NUT, 5]]);
        scan(work, "NUT", "PACK6");
        expect(picked(work)).toEqual(["Nut Vendors>A in PACK6 1 Units"]);
        scan(work, "NUT", "LOC-B");
        expect(scan(work, "PACK6").message).toBe("PACK6 is in A.");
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

    test("typed over what the screen showed when the number pad was opened, per transfer", () => {
        const work = batch();
        scan(work, BOLT_CODE, BOLT_CODE, BOLT_CODE);
        const [opened, again] = [work.target(BOLT), work.target(BOLT)];
        scan(work, BOLT_CODE); // or a colleague's, meanwhile
        const bases = work.setQuantity(opened, 6).ops.map((op) => [op.picking, op.qty, op.base]);
        expect(bases).toEqual([[2, 4, 1]]);
        expect(work.setQuantity(again, 3).ops).toEqual([]);
    });

    const boxed = (qty, one, two) => {
        const stock = [quant(BOLT, STOCK, qty, { package: 1 })];
        return delivery([[BOLT, one, 1], [BOLT, two, 2]], { pickings, model: "stock.picking.batch", stock });
    };

    test("a package that is for two transfers goes to neither", () => {
        const work = boxed(10, 5, 5);
        expect(scan(work, "PACK1")).toEqual({ ok: false, message: "PACK1 does not fit one transfer. Scan what is in it." });
        expect(work.picked(BOLT)).toBe(0);
    });

    test("a package goes to the transfer it fits, and says which", () => {
        const work = boxed(10, 5, 10);
        const last = scan(work, "PACK1");
        expect([last.message, last.ops[0].picking]).toEqual(["OUT/2 · PACK1: everything in it", 2]);
        expect(work.undo().message).toBe("Undone: PACK1");
    });

    test("all of it, typed", () => {
        const work = batch();
        const target = work.target(BOLT);
        expect(target.asked).toBe(22);
        const { ok, ops } = work.setQuantity(target, 22);
        expect([ok, ops.map((op) => [op.picking, op.qty, op.base])]).toEqual([true, [[1, 2, 0], [2, 20, 0]]]);
        expect(work.setQuantity(work.target(BOLT), 5).ops.map((op) => [op.picking, op.qty, op.base])).toEqual([[2, 3, 20]]);
        expect(work.picked(BOLT)).toBe(5);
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
        expect(work.confirm({ results: [{ uid: first.uid, ok: true, booked: [] }], part })).toEqual([]);
        expect([work.picked(NUT), waiting(work, NUT), work.pending.length, work.sig]).toEqual([2, 7, 1, "2"]);
    });

    test("what the server booked counts, not what the screen thought", () => {
        const work = receipt([[NUT, 9]]);
        const [op] = scan(work, "NUT").ops;
        const real = { product: NUT, lot_name: "", package: false, owner: false, location: VENDOR, result: false, dest: A, picking: 7, uom: 1, qty: 1 };
        confirm(work, { [op.uid]: [real] });
        expect(work.piecesOf([op.uid])).toEqual([real]);
        // A location that moved more than the scan it was for.
        scan(work, "LOC-B");
        const moved = { [op.uid]: [{ ...real, dest: B }] };
        work.confirm({ results: [{ uid: work.pending[0].uid, ok: true, booked: [], moved }] });
        expect(work.piecesOf([op.uid])[0].dest).toBe(B);
    });

    test("a waiting scan of a product that is gone does not stop the screen", () => {
        const work = receipt([[NUT, 9]]);
        work.pending = [{ kind: "add", uid: "x-1", product: 12345, uom: 1, qty: 1 }];
        work.load(payload("receipt", [[NUT, 9]]));
        expect([work.picked(NUT), work.piecesOf(["x-1"])]).toEqual([0, []]);
    });

    test("after a crash: go on where it was, without what was refused", () => {
        const work = receipt([[NUT, 9]]);
        const [first] = scan(work, "NUT").ops;
        const [second] = scan(work, "NUT").ops;
        const kept = JSON.parse(JSON.stringify(work.remember()));
        const piece = { ...work.now.get(first.uid)[0] };
        const again = receipt([[NUT, 9]], {});
        again.load({ ...payload("receipt", [[NUT, 9]]), booked: { [first.uid]: [piece] } });
        again.restore(kept);
        expect(again.recent.map((entry) => entry.uid)).toEqual([first.uid]);
        expect(again.undoable.flatMap((entry) => entry.uids)).toEqual([first.uid]);
        expect(second.uid === first.uid).toBe(false);
        expect(scan(again, "LOC-A").ops[0]).toMatchObject({ kind: "place", dest: A, of: [first.uid] });
    });

    test("refused just before a reload: what it was about still has to go somewhere", () => {
        const work = move([], { stock: [quant(NUT, A, 9)] });
        const [first] = scan(work, "NUT").ops;
        const [typed] = work.setQuantity(work.target(NUT), 4).ops;
        const kept = JSON.parse(JSON.stringify(work.remember()));
        const again = move([], { stock: [quant(NUT, A, 9)] });
        again.load({ ...payload("move", []), booked: { [first.uid]: [work.booked.get(first.uid)?.[0] || { ...first }] } });
        again.restore(kept, [typed]);
        expect(scan(again, "LOC-B").ops[0]).toMatchObject({ kind: "place", dest: B, of: [first.uid] });
    });

    test("in a package that has no location yet: the location that is scanned next is for all of it", () => {
        const work = receipt([[NUT, 9]]);
        work.records.add({ records: { packages: [{ id: 8, name: "PACK8", location: false, path: "8/" }] } });
        const one = scan(work, "NUT", "PACK8").ops;
        const two = scan(work, "NUT", "PACK8").ops;
        expect(two[0]).toMatchObject({ kind: "pack", settled: false });
        expect(one).toHaveLength(1);
        expect(scan(work, "LOC-A").message).toBe("2 scans put in A");
    });

    test("scans that wait, on lines that come and go: every line has its own number", () => {
        const work = delivery([[DRILL, 3]], {
            lines: ["S1", "S2", "S3"].map((lot_name, at) => line({ id: at + 1, product: DRILL, qty: 1, location: A, dest: CUSTOMER, lot_name })),
            stock: [quant(DRILL, A, 1, { lot: 3 })],
        });
        const add = (uid, lot_name) => ({ kind: "add", uid, product: DRILL, uom: 1, qty: 1, lot_name, location: A, dest: CUSTOMER, picking: 7 });
        work.pending = [add("x-1", "S1"), add("x-2", "S2"), add("x-3", "S3")];
        work.load({ ...payload("delivery", [[DRILL, 3]]), lines: work.lines.filter((one) => !one.picked) });
        const ids = work.lines.map((one) => one.id);
        expect(ids).toHaveLength(3);
        expect(new Set(ids).size).toBe(3);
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

describe("scrap", () => {
    const stock = [quant(BOLT, A, 5), quant(BOLT, B, 5), quant(GLUE, A, 3, { lot: 1 })];

    test("from a delivery: where, how many, and yes; it is not for the customer", () => {
        const work = delivery([[BOLT, 4]], { stock });
        scan(work, "LOC-A", BOLT_CODE);
        work.startScrap();
        // A was scanned to take from: it is broken there.
        const { keypad } = scan(work, BOLT_CODE);
        expect([keypad.name, keypad.place]).toEqual(["Scrap Bolt", "From A"]);
        expect(work.setQuantity(keypad, 5).message).toBe("Bolt: only 4 Units to scrap. From A");
        const [op] = work.setQuantity(keypad, 2).choices[0].answer().ops;
        expect(op).toMatchObject({ kind: "scrap", product: BOLT, qty: 2, uom: UNIT, location: A, package: false, owner: false });
        expect(work.picked(BOLT)).toBe(1);
        // The next scan is for the customer again.
        scan(work, BOLT_CODE);
        expect(work.picked(BOLT)).toBe(2);
    });

    test("in several places somebody says where, or scans it first", () => {
        const work = delivery([[BOLT, 4]], { stock });
        work.startScrap();
        const asked = scan(work, BOLT_CODE);
        expect(asked.choices.map((choice) => choice.label)).toEqual(["A: 5 Units", "B: 5 Units"]);
        expect(asked.choices[1].answer().keypad.place).toBe("From B");
        expect(work.scraps).toBe(false);
        work.startScrap();
        expect(scan(work, "LOC-Elsewhere").ok).toBe(false);
        expect(scan(work, "LOC-B", BOLT_CODE).keypad.place).toBe("From B");
        // Where the next piece for the customer is taken did not change.
        expect(work.here).toBe(null);
    });

    test("where it is from can be typed, unless it has to be scanned", () => {
        const work = delivery([[BOLT, 4]], { stock });
        work.startScrap();
        work.scan({ location: B, typed: true });
        const { keypad } = scan(work, BOLT_CODE);
        expect(work.setQuantity(keypad, 1).choices[0].answer().ops[0]).toMatchObject({ location: B, here: B, hand: ["source"] });
        const strict = delivery([[BOLT, 4]], { stock, type: { source: "required" } });
        strict.startScrap();
        expect(scan(strict, BOLT_CODE).message).toBe("Scan the location first");
        expect(strict.scan({ location: B, typed: true }).message).toBe("Locations cannot be entered by hand here.");
        expect(scan(strict, "LOC-B", BOLT_CODE).keypad.place).toBe("From B");
        expect(scan(strict, "BOLT,NUT").ok).toBe(false);
    });

    test("what a count hides is not told", () => {
        const hidden = stock.map((one) => ({ ...one, hidden: true }));
        const work = delivery([[BOLT, 4]], { stock: hidden });
        work.startScrap();
        const { choices } = scan(work, BOLT_CODE);
        expect(choices.map((choice) => choice.label)).toEqual(["A", "B"]);
        const { keypad } = choices[0].answer();
        expect(work.setQuantity(keypad, 6).message).toBe("Bolt: not that many to scrap. From A");
    });

    test("what a count hides is not told in a question either", () => {
        for (const [hidden, text] of [[false, "Odoo has 5 of Bolt in A."], [true, "Odoo has less of Bolt in A."]]) {
            const work = delivery([[BOLT, 40]], { stock: [quant(BOLT, A, 5, hidden ? { hidden } : {})] });
            scan(work, "LOC-A");
            const [first] = ["BOX-BOLT"].map((code) => scan(work, code));
            expect(first.ask).toEqual([text]);
        }
    });

    test("after Validate: where the goods went, and only with them here", () => {
        const done = { open: false, state: "done" };
        const work = move([[BOLT, 2]], { ...done, dest: B, stock: [quant(BOLT, B, 2)] });
        expect(scan(work, BOLT_CODE).message).toMatch("already done");
        work.startScrap();
        expect(scan(work, "LOC-A").ok).toBe(false);
        expect(scan(work, BOLT_CODE).keypad.place).toBe("From B");
        expect(work.scan({ product: BOLT }).ok).toBe(false);
        expect(delivery([[BOLT, 2]], done).startScrap().ok).toBe(false);
        expect(move([[BOLT, 2]], { ...done, state: "cancel" }).startScrap().ok).toBe(false);
        expect(receipt([[BOLT, 2]]).startScrap().message).toMatch("Validate");
    });

    test("not of another product, nor a lot that is not there; undo stops it", () => {
        const work = delivery([[BOLT, 4], [GLUE, 1]], { stock });
        work.startScrap();
        expect(scan(work, "NUT").message).toBe("Nut is not on this transfer.");
        expect(scan(work, "GLUE").hold).toBe(true);
        expect(scan(work, "L2").ok).toBe(false);
        expect(scan(work, "L1").keypad.name).toBe("Scrap Glue L1");
        work.startScrap();
        work.undo();
        expect([work.scraps, work.pending.length]).toEqual([false, 0]);
    });
});

test("what a move says more, and the date of a lot, are on the row", () => {
    const work = delivery([[GLUE, 2]], { stock: [quant(GLUE, A, 3, { lot: 1 })] });
    work.moves = [{ ...work.moves[0], text: "Keep cold" }];
    work.records.add({ records: { lots: [{ id: 1, name: "L1", product: GLUE, expires: "01/31/2020", expired: true }] } });
    scan(work, "GLUE", "L1");
    // One row for what waits, one for what was taken from A.
    const rows = buildRows(work);
    expect(rows.map((row) => row.text)).toEqual(["Keep cold", "Keep cold"]);
    const dates = rows.map((row) => [row.location, row.details.filter((line) => line.expired).map((line) => line.expires)]);
    expect(dates).toEqual([["Stock", []], ["A", ["01/31/2020"]]]);
});
