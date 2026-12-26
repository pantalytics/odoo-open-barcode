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

    test("blind: expected quantities are not shown", () => {
        const work = count([expected(NUT, 5)], { blind: true });
        scan(work, "NUT");
        expect(buildRows(work)[0]).toMatchObject({ showAsked: false, status: "done" });
        expect(work.typed(NUT).asked).toBe(0);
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
    const ops = (...names) => names.map((name) => ({ uid: newUid(), name }));
    const ok = (scans) => ({ results: scans.map((op) => ({ uid: op.uid, ok: true })) });

    test("in order, and gone from the device when the server answered", async () => {
        const [storage, sent] = [new Memory(), []];
        const send = async (model, id, scans) => {
            sent.push([id, ...scans.map((op) => op.name)]);
            return ok(scans);
        };
        const queue = new ScanQueue({ storage, prefix: "q.", send });
        queue.push("stock.picking", 1, "one", ops("a", "b"));
        queue.push("stock.picking", 2, "two", ops("c"));
        await queue.push("stock.picking", 1, "one", ops("d"));
        expect(sent.flatMap(([, ...names]) => names)).toEqual(["a", "b", "c", "d"]);
        expect(sent.every(([id, ...names]) => names.every((name) => (name === "c" ? 2 : 1) === id))).toBe(true);
        expect(storage.length).toBe(0);
    });

    test("without a connection everything stays, also for the next time the browser opens", async () => {
        const storage = new Memory();
        const lost = () => Promise.reject(new ConnectionLostError("/"));
        const queue = new ScanQueue({ storage, prefix: "q.", send: lost });
        const scans = ops("a", "b", "c");
        expect(await queue.push("stock.picking", 1, "one", scans)).toBe(false);
        clearTimeout(queue.timer);
        expect([queue.offline, storage.length]).toEqual([true, 3]);
        const sent = [];
        const later = new ScanQueue({
            storage,
            prefix: "q.",
            send: async (model, id, all) => {
                sent.push(...all.map((op) => op.uid));
                return ok(all);
            },
        });
        expect(await later.flush()).toBe(true);
        expect(sent).toEqual(scans.map((op) => op.uid));
        expect(new ScanQueue({ storage, prefix: "other.", send: lost }).entries).toEqual([]);
    });

    test("a refused scan stays until somebody read it", async () => {
        const storage = new Memory();
        const send = async (model, id, scans) => ({ results: scans.map((op) => ({ uid: op.uid, ok: false, message: "No" })) });
        const queue = new ScanQueue({ storage, prefix: "q.", send });
        await queue.push("stock.picking", 1, "one", ops("a"));
        const again = new ScanQueue({ storage, prefix: "q.", send });
        expect([again.entries.length, again.problems.map((entry) => entry.problem.message)]).toEqual([0, ["No"]]);
        again.dismiss(again.problems[0]);
        expect([storage.length, again.problems.length]).toEqual([0, 0]);
    });
});
