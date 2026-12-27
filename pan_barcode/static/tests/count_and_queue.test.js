import { beforeEach, describe, expect, test } from "@odoo/hoot";
import { allowTranslations } from "@web/../tests/web_test_helpers";
import { ConnectionLostError } from "@web/core/network/rpc";
import { buildRows } from "@pan_barcode/core/rows";
import { ScanQueue } from "@pan_barcode/core/queue";
import { newUid } from "@pan_barcode/core/work";
import { A, count, GLUE, NUT, scan } from "./kit";

describe.current.tags("headless");
beforeEach(allowTranslations);
const expected = (product, qty, more = {}) => ({ id: product, product, uom: 1, expected: qty, base: 0, picked: false, lot_name: "", package: false, owner: false, location: A, user: "", ...more });

describe("counting", () => {
    test("from nothing, and what Odoo does not have there", () => {
        const work = count([expected(NUT, 5)]);
        scan(work, "NUT", "NUT", "4006381333931");
        expect([work.counted(NUT), work.counted(1)]).toEqual([2, 1]);
        expect(buildRows(work).map((row) => [row.name, row.done, row.asked, row.status])).toEqual([
            ["Nut", 2, 5, "over"],
            ["Bolt", 1, 0, "over"],
        ]);
    });

    test("a lot nobody knows is asked about", () => {
        const work = count([expected(GLUE, 5, { lot_name: "L1" })]);
        expect(scan(work, "GLUE", "L1").ok).toBe(true);
        expect(scan(work, "GLUE", "TYPO").ask).toEqual(["TYPO is new for Glue."]);
        expect(work.counted(GLUE)).toBe(2);
    });

    test("the keypad names the package that is counted, also when Odoo has nothing in it", () => {
        const work = count([expected(NUT, 5)]);
        work.inPackage = 1;
        const target = work.target(NUT);
        expect(target).toMatchObject({ qty: 0, basis: { expected: 0 }, place: `In ${work.records.name("packages", 1)}` });
        expect(work.setQuantity(target, 3).ops[0]).toMatchObject({ package: 1, qty: 3 });
    });

    test("a serial number is counted where Odoo has it on this location, and says so", () => {
        const work = count([expected(7, 1, { lot_name: "S1" })]);
        work.product(7) || work.records.products.set(7, { ...work.product(NUT), id: 7, name: "Radio", tracking: "serial" });
        work.inPackage = 1;
        const last = work.item({ product: 7, lotName: "S1" });
        expect(last.ops[0]).toMatchObject({ package: false, qty: 1 });
        expect(last.message).toBe("Radio S1: 1 Units · Not in a package");
        expect(work.item({ product: 7, lotName: "S1" }).ok).toBe(false);
    });

    test("blind: expected quantities are not shown", () => {
        const work = count([expected(NUT, 5)], { blind: true });
        scan(work, "NUT");
        expect(buildRows(work)[0]).toMatchObject({ showAsked: false, status: "done" });
        expect(work.target(NUT).asked).toBe(0);
    });
});

describe("what was requested", () => {
    const requested = (product, qty, more = {}) => expected(product, qty, { requested: true, ...more });

    test("only that is on the screen, and what is scanned besides", () => {
        const work = count([requested(NUT, 5), expected(1, 8), expected(GLUE, 3, { lot_name: "L1" })]);
        work.countWhole(false);
        const names = () => buildRows(work).map((row) => `${row.name} ${row.done} ${row.status}`);
        expect(names()).toEqual(["Nut 0 open"]);
        // Nobody asked for it, but it is stock that was seen: against what Odoo has there.
        expect(scan(work, "4006381333931").ops[0]).toMatchObject({ product: 1, expected: 8 });
        expect(names()).toEqual(["Nut 0 open", "Bolt 1 over"]);
        work.undo();
        expect(names()).toEqual(["Nut 0 open"]);
        work.countWhole(true);
        expect(names()).toHaveLength(3);
    });

    test("the keypad is for the line that was requested", () => {
        const work = count([expected(NUT, 2, { id: 90, package: 1 }), requested(NUT, 5, { id: 91, package: 5 })]);
        work.countWhole(false);
        expect(work.target(NUT)).toMatchObject({ asked: 5, piece: { package: 5 } });
    });

    test("another location is opened in the same way", () => {
        const work = count([]);
        expect(scan(work, "LOC-B").open).toMatchObject({ requested: false });
        work.countWhole(false);
        expect(scan(work, "LOC-B").open).toMatchObject({ requested: true });
    });

    test("without the expected quantity: sent back sealed, not shown, and still to count", () => {
        const { expected: _none, ...line } = requested(NUT, 5);
        const work = count([{ ...line, seen: "sealed" }, expected(1, 8)]);
        expect(buildRows(work).find((row) => row.product === NUT)).toMatchObject({ showAsked: false, asked: 0, status: "open" });
        expect(buildRows(work).find((row) => row.product === 1)).toMatchObject({ showAsked: true, asked: 8 });
        expect(work.target(NUT).asked).toBe(0);
        const [op] = scan(work, "NUT").ops;
        expect([op.seen, "expected" in op]).toEqual(["sealed", false]);
        expect(buildRows(work).find((row) => row.product === NUT).status).toBe("done");
        work.undo();
        expect(work.lines.some((other) => other.product === NUT)).toBe(true);
        expect(work.setQuantity(work.target(NUT), 0).ops[0]).toMatchObject({ kind: "set", seen: "sealed" });
    });
});

describe("a count and the server", () => {
    test("says what was expected when it was counted, and undo names the scan", () => {
        const work = count([expected(NUT, 5)]);
        const [op] = scan(work, "NUT").ops;
        expect(op).toMatchObject({ kind: "add", qty: 1, expected: 5 });
        expect(work.undo().ops[0]).toMatchObject({ kind: "undo", of: [op.uid] });
        // Taken back is not a count of 0.
        expect(work.lines[0]).toMatchObject({ picked: false, base: 0 });
        expect(work.setQuantity(work.target(NUT), 0).ops[0]).toMatchObject({ kind: "set", qty: 0, base: 0, expected: 5 });
        expect(work.lines[0].picked).toBe(true);
    });

    test("a serial number that is somewhere else is asked first", () => {
        const work = count([]);
        work.records.serials[3] = "S1 is in B.";
        const asks = scan(work, "S1");
        expect(asks.ask).toEqual(["S1 is in B."]);
        expect(asks.answer().ops[0].yes).toEqual(["serial"]);
    });
});

describe("the queue", () => {
    class Memory {
        data = new Map();
        get length() {
            return this.data.size;
        }
        key = (at) => [...this.data.keys()][at];
        getItem = (key) => this.data.get(key) ?? null;
        setItem = (key, value) => this.data.set(key, value);
        removeItem = (key) => this.data.delete(key);
    }
    const doc = (id, name, company = 1) => ({ model: "stock.picking", id, name, company });
    const ops = (...names) => names.map((name) => ({ uid: newUid(), name }));
    const ok = (scans) => ({ results: scans.map((op) => ({ uid: op.uid, ok: true })) });

    test("in order, and gone from the device when the server answered", async () => {
        const [storage, sent] = [new Memory(), []];
        const send = async ({ id }, scans) => {
            sent.push([id, ...scans.map((op) => op.name)]);
            return ok(scans);
        };
        const queue = new ScanQueue({ storage, prefix: "q.", user: 5, userName: "Ann", send });
        queue.push(doc(1, "one"), ops("a", "b"));
        queue.push(doc(2, "two"), ops("c"));
        await queue.push(doc(1, "one"), ops("d"));
        expect(sent.flatMap(([, ...names]) => names)).toEqual(["a", "b", "c", "d"]);
        expect(sent.every(([id, ...names]) => names.every((name) => (name === "c" ? 2 : 1) === id))).toBe(true);
        expect(storage.length).toBe(0);
    });

    test("without a connection everything stays, also for the next time the browser opens", async () => {
        const storage = new Memory();
        const lost = () => Promise.reject(new ConnectionLostError("/"));
        const queue = new ScanQueue({ storage, prefix: "q.", user: 5, userName: "Ann", send: lost });
        const scans = ops("a", "b", "c");
        expect(await queue.push(doc(1, "one"), scans)).toBe(false);
        clearTimeout(queue.timer);
        expect([queue.offline, storage.length]).toEqual([true, 3]);
        const sent = [];
        const later = new ScanQueue({
            storage,
            prefix: "q.",
            user: 5,
            send: async (doc, all) => {
                sent.push(...all.map((op) => op.uid));
                return ok(all);
            },
        });
        expect(await later.flush()).toBe(true);
        expect(sent).toEqual(scans.map((op) => op.uid));
        expect(new ScanQueue({ storage, prefix: "other.", user: 5, send: lost }).entries).toEqual([]);
    });

    test("after a reload the numbers go on, also when the clock was set back", async () => {
        const storage = new Memory();
        const lost = () => Promise.reject(new ConnectionLostError("/"));
        const later = `${(Date.now() + 3600000).toString(36)}-a-b-c`;
        const entry = { ...doc(1, "one"), user: 5, op: { uid: later, name: "add" } };
        storage.setItem(`q.${later}`, JSON.stringify(entry));
        const queue = new ScanQueue({ storage, prefix: "q.", user: 5, send: lost });
        await queue.push(doc(1, "one"), ops("undo"));
        clearTimeout(queue.timer);
        const again = new ScanQueue({ storage, prefix: "q.", user: 5, send: lost });
        expect(again.entries.map(({ op }) => op.name)).toEqual(["add", "undo"]);
    });

    test("a refused scan stays until somebody read it", async () => {
        const storage = new Memory();
        const send = async ({ id }, scans) => ({ results: scans.map((op) => ({ uid: op.uid, ok: false, message: "No" })) });
        const queue = new ScanQueue({ storage, prefix: "q.", user: 5, userName: "Ann", send });
        await queue.push(doc(1, "one"), ops("a"));
        const again = new ScanQueue({ storage, prefix: "q.", user: 5, userName: "Ann", send });
        expect([again.entries.length, again.problems.map((entry) => entry.problem.message)]).toEqual([0, ["No"]]);
        again.dismiss(again.problems[0].op.uid);
        expect([storage.length, again.problems.length]).toEqual([0, 0]);
    });

    test("a document that fails does not hold up another, and each is sent in its company", async () => {
        const sent = [];
        const send = async ({ id, company }, scans) => {
            if (id === 1) {
                throw new Error("No access");
            }
            sent.push([id, company, scans.length]);
            return ok(scans);
        };
        const queue = new ScanQueue({ storage: new Memory(), prefix: "q.", user: 5, send });
        queue.push(doc(1, "one"), ops("a"));
        expect(await queue.push(doc(2, "two", 8), ops("b", "c"))).toBe(false);
        clearTimeout(queue.timer);
        expect(sent).toEqual([[2, 8, 2]]);
        expect([...queue.errors.values()].map(({ name, message }) => [name, message])).toEqual([["one", "No access"]]);
        expect(await queue.sent("stock.picking", 2)).toBe(true);
        expect(await queue.sent("stock.picking", 1)).toBe(false);
        clearTimeout(queue.timer);
    });

    test("scans of who was logged in before are named, not sent", async () => {
        const storage = new Memory();
        const lost = () => Promise.reject(new ConnectionLostError("/"));
        const queue = new ScanQueue({ storage, prefix: "q.", user: 5, userName: "Ann", send: lost });
        await queue.push(doc(1, "one"), ops("a", "b"));
        clearTimeout(queue.timer);
        const next = new ScanQueue({ storage, prefix: "q.", user: 6, userName: "Bob", send: lost });
        expect([next.entries.length, next.others]).toEqual([0, [{ name: "Ann", count: 2 }]]);
    });

    test("a device without room says so, and the scan still goes out", async () => {
        const storage = new Memory();
        let full = true;
        const set = storage.setItem;
        storage.setItem = (key, value) => {
            if (full) {
                throw new Error("QuotaExceededError");
            }
            set(key, value);
        };
        let answer;
        const send = (document, scans) => new Promise((resolve) => (answer = () => resolve(ok(scans))));
        const queue = new ScanQueue({ storage, prefix: "q.", user: 5, send });
        const all = queue.push(doc(1, "one"), ops("a"));
        expect(queue.unsafe).toBe(true);
        queue.push(doc(1, "one"), ops("b"));
        full = false;
        answer();
        await new Promise((resolve) => setTimeout(resolve));
        // There is room again: the one that waits is on the device now.
        expect([queue.unsafe, storage.length]).toEqual([false, 1]);
        answer();
        expect(await all).toBe(true);
    });

    test("a scan of the version before says where it was: that was checked on the screen only", () => {
        const storage = new Memory();
        const old = { uid: "a", kind: "add", product: NUT, location: A };
        const typed = { uid: "b", kind: "add", product: NUT, location: A, hand: [] };
        [old, typed].forEach((op) => storage.setItem(`q.${op.uid}`, JSON.stringify({ ...doc(1, "one"), user: 5, op })));
        const queue = new ScanQueue({ storage, prefix: "q.", user: 5, send: () => {} });
        expect(Object.fromEntries(queue.entries.map(({ op }) => [op.uid, op.here]))).toEqual({ a: A, b: undefined });
    });
});
