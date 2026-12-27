import { ConnectionAbortedError, ConnectionLostError } from "@web/core/network/rpc";
import { goOnFrom, timeOf } from "./work";

const WAITS = [1000, 2000, 5000, 10000];
const ATONCE = 25;

/** The first that wait, one at least: a code with two hundred serial numbers in it goes by itself. */
function atOnce(entries) {
    let count = 0;
    const end = entries.findIndex(({ op }, at) => (count += op.scans?.length || 1) > ATONCE && at);
    return end < 0 ? entries : entries.slice(0, end);
}

const keyOf = ({ model, id }) => `${model},${id}`;
const time = (entry) => timeOf(entry.op.uid);

/**
 * The scans that are not booked yet. Each is written on the device before anything else happens and
 * goes away only when the server has answered for it. Every document has its own: they are sent in the
 * order they were made, and one that fails does not hold up another. Because the server takes a number
 * once, sending again after a lost answer is safe.
 */
export class ScanQueue {
    /**
     * @param {Object} options
     * @param {Storage} options.storage
     * @param {string} options.prefix of the database
     * @param {number} options.user
     * @param {string} [options.userName]
     * @param {(document, scans, sig) => Promise} options.send
     * @param {() => void} options.onChange
     */
    constructor({ storage, prefix, user, userName = "", send, onChange = () => {} }) {
        Object.assign(this, { storage, prefix, user, userName, send, onChange });
        this.entries = [];
        this.problems = []; // refused, to be read by somebody
        this.others = []; // [{name, count}]: scans of who was logged in before
        this.offline = false;
        this.errors = new Map(); // per document: {name, message, count}
        this.tries = 0;
        this.listeners = new Map();
        this.saves = 0;
        this.read();
    }

    read() {
        const others = new Map();
        for (const key of Array.from({ length: this.storage.length }, (_, at) => this.storage.key(at))) {
            if (!key?.startsWith(this.prefix)) {
                continue;
            }
            try {
                const entry = JSON.parse(this.storage.getItem(key));
                if (entry.user !== this.user) {
                    const name = entry.userName || "?";
                    others.set(name, (others.get(name) || 0) + (entry.problem ? 0 : 1));
                } else {
                    (entry.problem ? this.problems : this.entries).push(entry);
                    // Of a version that checked on the screen only that the location was scanned.
                    const { op } = entry;
                    if (op.location && !("hand" in op) && !("here" in op)) {
                        op.here = op.location;
                    }
                }
            } catch {
                this.storage.removeItem(key);
            }
        }
        this.entries.sort((one, two) => time(one) - time(two));
        this.entries.slice(-1).forEach((entry) => goOnFrom(entry.op.uid));
        this.problems.sort((one, two) => time(one) - time(two));
        this.others = [...others].map(([name, count]) => ({ name, count })).filter((other) => other.count);
    }

    /** Scans that are only in memory: the storage of the device is full, or not allowed. */
    get unsafe() {
        return this.entries.some((entry) => entry.unsafe);
    }

    keep(entry) {
        try {
            const { unsafe, ...kept } = entry;
            this.storage.setItem(this.prefix + entry.op.uid, JSON.stringify(kept));
            delete entry.unsafe;
        } catch {
            entry.unsafe = true;
        }
    }

    drop(entry) {
        this.storage.removeItem(this.prefix + entry.op.uid);
    }

    /**
     * The open screen of a document: `answer` gets what the server says, `sig` tells what it shows. It gets no
     * more than the `results` when the question was sent by another screen: the rest is not about what it shows.
     */
    listen(model, id, answer, sig = () => null) {
        const [key, listener] = [keyOf({ model, id }), { answer, sig }];
        this.listeners.set(key, listener);
        return () => this.listeners.get(key) === listener && this.listeners.delete(key);
    }

    of(model, id) {
        return this.entries.filter((entry) => entry.model === model && entry.id === id);
    }

    /** `document`: {model, id, name, company} */
    push({ model, id, name, company }, ops) {
        for (const op of ops) {
            const entry = { model, id, name, company, user: this.user, userName: this.userName, op };
            this.keep(entry);
            this.entries.push(entry);
        }
        this.onChange();
        return this.flush();
    }

    /** Send what waits. Resolves when it is all booked, or when that does not work now. */
    flush() {
        clearTimeout(this.timer);
        this.running ||= this.work().finally(() => {
            this.running = null;
            this.onChange();
        });
        return this.running;
    }

    /** Resolves when the scans of one document are booked, or when that does not work now. */
    async sent(model, id) {
        const key = keyOf({ model, id });
        while (this.of(model, id).length) {
            const all = this.flush();
            const one = new Promise((resolve) => (this.waiter = { key, resolve }));
            if ((await Promise.race([all.then(() => "all"), one])) !== "sent") {
                break;
            }
        }
        return !this.of(model, id).length;
    }

    /** The next document: the one on the screen first, those that failed before last. */
    next(done) {
        const rank = (entry) => (this.errors.get(keyOf(entry))?.count || 0) * 2 + (this.listeners.has(keyOf(entry)) ? 0 : 1);
        const open = this.entries.filter((entry) => !done.has(keyOf(entry)));
        return open.reduce((best, entry) => (!best || rank(entry) < rank(best) ? entry : best), null);
    }

    async work() {
        const failed = new Set();
        let first;
        while ((first = this.next(failed))) {
            const { model, id, name, company } = first;
            const key = keyOf(first);
            const batch = atOnce(this.of(model, id));
            const listener = this.listeners.get(key);
            // `show` and `before` are for the screen only.
            const scans = batch.map(({ op: { show, before, ...op } }) => op);
            let answer;
            this.saves++;
            try {
                answer = await this.send({ model, id, company }, scans, listener ? listener.sig() : null);
            } catch (error) {
                const late = error instanceof ConnectionAbortedError;
                this.offline = late || error instanceof ConnectionLostError;
                failed.add(key);
                const message = this.offline ? "" : error.data?.message || error.message || String(error);
                this.errors.set(key, { name, message, count: (this.errors.get(key)?.count || 0) + 1 });
                this.answered(key);
                this.onChange();
                if (this.offline) {
                    break;
                }
                continue;
            }
            this.offline = false;
            this.errors.delete(key);
            this.tries = 0;
            this.settle(batch, answer, listener);
            this.answered(key);
            this.onChange();
        }
        if (this.entries.length) {
            this.retry();
            return false;
        }
        this.offline = false;
        this.errors.clear();
        return true;
    }

    answered(key) {
        if (this.waiter?.key === key) {
            this.waiter.resolve(this.errors.has(key) ? "failed" : "sent");
        }
    }

    settle(batch, answer, listener) {
        const results = new Map(answer.results.map((result) => [result.uid, result]));
        const done = new Set(batch.filter((entry) => results.has(entry.op.uid)));
        this.entries = this.entries.filter((entry) => !done.has(entry));
        for (const entry of done) {
            const result = results.get(entry.op.uid);
            if (result.ok) {
                this.drop(entry);
            } else {
                entry.problem = { code: result.code, message: result.message };
                this.problems.push(entry);
                this.keep(entry);
            }
        }
        // There can be room again.
        this.entries.filter((entry) => entry.unsafe).forEach((entry) => this.keep(entry));
        const now = this.listeners.get(keyOf(batch[0]));
        now?.answer(now === listener ? answer : { results: answer.results });
    }

    retry() {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.flush(), WAITS[Math.min(this.tries++, WAITS.length - 1)]);
        this.onChange();
    }

    /** Somebody read that this scan was refused. */
    dismiss(uid) {
        this.problems.filter((entry) => entry.op.uid === uid).forEach((entry) => this.drop(entry));
        this.problems = this.problems.filter((entry) => entry.op.uid !== uid);
        this.onChange();
    }
}
