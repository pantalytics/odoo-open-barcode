import { ConnectionAbortedError, ConnectionLostError } from "@web/core/network/rpc";

const WAITS = [1000, 2000, 5000, 10000];
const ATONCE = 50;

/**
 * The scans that are not booked yet. Each is written on the device before anything else happens, is
 * sent in the order it was made, and goes away only when the server has answered for it. Because
 * the server takes a number once, sending again after a lost answer is safe.
 */
export class ScanQueue {
    /**
     * @param {Object} options
     * @param {Storage} options.storage
     * @param {string} options.prefix of the database and the user
     * @param {(model, id, scans, sig) => Promise} options.send
     * @param {() => void} options.onChange
     */
    constructor({ storage, prefix, send, onChange = () => {} }) {
        Object.assign(this, { storage, prefix, send, onChange });
        this.entries = [];
        this.problems = []; // refused, to be read by somebody
        this.offline = false;
        this.error = "";
        this.tries = 0;
        this.listeners = new Map();
        this.saves = 0;
        this.read();
    }

    read() {
        for (let index = 0; index < this.storage.length; index++) {
            const key = this.storage.key(index);
            if (!key?.startsWith(this.prefix)) {
                continue;
            }
            try {
                const entry = JSON.parse(this.storage.getItem(key));
                (entry.problem ? this.problems : this.entries).push(entry);
            } catch {
                this.storage.removeItem(key);
            }
        }
        const time = (entry) => parseInt(entry.op.uid.split("-")[0], 36);
        this.entries.sort((one, two) => time(one) - time(two));
        this.problems.sort((one, two) => time(one) - time(two));
    }

    keep(entry) {
        try {
            this.storage.setItem(this.prefix + entry.op.uid, JSON.stringify(entry));
            return true;
        } catch {
            // Full or not allowed: it still goes out from memory.
            this.unsafe = true;
            return false;
        }
    }

    drop(entry) {
        this.storage.removeItem(this.prefix + entry.op.uid);
    }

    listen(model, id, callback) {
        const key = `${model},${id}`;
        this.listeners.set(key, callback);
        return () => this.listeners.get(key) === callback && this.listeners.delete(key);
    }

    of(model, id) {
        return this.entries.filter((entry) => entry.model === model && entry.id === id);
    }

    push(model, id, name, ops, sig) {
        for (const op of ops) {
            const entry = { model, id, name, op };
            this.keep(entry);
            this.entries.push(entry);
        }
        this.sig = sig;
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

    async work() {
        while (this.entries.length) {
            const { model, id } = this.entries[0];
            const other = this.entries.findIndex((entry) => entry.model !== model || entry.id !== id);
            const batch = this.entries.slice(0, Math.min(other < 0 ? Infinity : other, ATONCE));
            const listener = this.listeners.get(`${model},${id}`);
            let answer;
            this.saves++;
            try {
                answer = await this.send(model, id, batch.map((entry) => entry.op), listener ? this.sig?.() : null);
            } catch (error) {
                const lost = error instanceof ConnectionLostError || error instanceof ConnectionAbortedError;
                this.offline = lost;
                this.error = lost ? "" : error.data?.message || error.message || String(error);
                this.retry();
                return false;
            }
            this.offline = false;
            this.error = "";
            this.tries = 0;
            this.settle(batch, answer, listener);
            this.onChange();
        }
        this.offline = false;
        this.error = "";
        return true;
    }

    settle(batch, answer, listener) {
        const results = new Map(answer.results.map((result) => [result.uid, result]));
        const done = batch.filter((entry) => results.has(entry.op.uid));
        this.entries = this.entries.filter((entry) => !done.includes(entry));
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
        listener?.(answer);
    }

    retry() {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.flush(), WAITS[Math.min(this.tries++, WAITS.length - 1)]);
        this.onChange();
    }

    /** Somebody read that this scan was refused. */
    dismiss(entry) {
        this.drop(entry);
        this.problems = this.problems.filter((other) => other !== entry);
        this.onChange();
    }
}
