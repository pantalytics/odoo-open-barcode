import { _t } from "@web/core/l10n/translation";
import { registry } from "@web/core/registry";
import { enteredByHand, refusedByHand } from "./hand";
import { Records } from "./records";

/** The class that scans a kind of document, by its model. */
export const works = registry.category("pan_barcode.works");

let last = 0;
/** A number for every scan, also where the browser has no crypto.randomUUID (no https). */
export function newUid() {
    const random = crypto.getRandomValues(new Uint32Array(3));
    last = Math.max(last + 1, Date.now());
    return [last, ...random].map((part) => part.toString(36)).join("-");
}

/** Numbers go up, also when the clock of the device was set back while scans waited. */
export function goOnFrom(uid) {
    last = Math.max(last, timeOf(uid));
}
export const timeOf = (uid) => parseInt(uid.split("-")[0], 36);

export const ok = (message, more = {}) => ({ ok: true, message, ...more });
export const wrong = (message, more = {}) => ({ ok: false, message, ...more });

/**
 * A document that is scanned: what transfers and counts share. Holds what the server said (`lines`) with the
 * scans on top that the server did not confirm yet (`pending`), so the screen never waits for the network.
 *
 * What comes later names the scan by its number: an undo, a location, a package. `booked` is what the server
 * said each number booked; `now` is that with the pending ones on top. Nothing here is sent back as a fact.
 *
 * `scan(meaning)` gives {ok, message}, with `ops` to send, or with `ask` (reasons) when somebody has to
 * decide first: `answer()` then does the scan after all.
 */
export class Work {
    constructor(payload) {
        this.records = new Records();
        this.pending = [];
        this.lines = [];
        this.moves = [];
        this.found = {}; // the lines and moves of a product, until there are others
        this.allowed = new Set(); // questions answered with yes: asked once
        this.current = null; // the product that was scanned last
        this.lotName = ""; // its lot
        this.waiting = null; // {product, qty, uom, hand}: scanned, its lot is not yet
        this.tapped = null; // a product that somebody chose on the screen and did not scan
        this.dropped = null; // a product of which the lot never came
        this.undoable = []; // [{uids, product, lotName}]
        this.refused = []; // numbers of refused scans that were taken off here
        this.booked = new Map();
        this.now = new Map();
        this.settings = {};
        this.version = 0;
        this.made = 0;
        this.asking = null; // the questions of several codes, asked in one go
        this.load(payload);
    }

    /** What this document is called on the buttons. */
    get labels() {
        return { form: _t("Open in Inventory"), cancel: _t("Cancel the Transfer"), next: _t("Next Transfers"), again: _t("This is done. Scan the next transfer.") };
    }

    load(payload) {
        this.document = payload.document;
        this.sig = payload.sig;
        if (payload.settings) {
            this.settings = payload.settings;
            this.records.add({ uoms: payload.settings.uoms, separator: payload.settings.separator });
        }
        this.records.add(payload);
        if (payload.booked) {
            this.booked = new Map(Object.entries(payload.booked));
        }
        const only = payload.only ? new Set(payload.only) : null;
        const keep = (line) => only && !only.has(line.product);
        this.lines = [...this.lines.filter(keep), ...payload.lines];
        this.moves = [...this.moves.filter(keep), ...payload.moves];
        this.now = new Map(this.booked);
        for (const op of this.pending) {
            this.apply(op, only);
        }
        this.touch();
    }

    /**
     * With the scans that wait on the device. Of some the server never got to say that it took them (`taken`): those
     * are in the lines already.
     */
    open(payload, ops) {
        const taken = new Set(payload.taken);
        this.pending = ops.filter((op) => !taken.has(op.uid));
        this.load(payload);
    }

    /** The server answered: what these scans booked, or why not. */
    confirm({ results, part }) {
        const byUid = new Map(results.map((result) => [result.uid, result]));
        const mine = this.pending.filter((op) => byUid.has(op.uid));
        this.pending = this.pending.filter((op) => !byUid.has(op.uid));
        for (const op of mine) {
            const result = byUid.get(op.uid);
            this.booked.set(op.uid, (result.ok && result.booked) || []);
            for (const [uid, pieces] of Object.entries((result.ok && result.moved) || {})) {
                this.booked.set(uid, pieces);
            }
        }
        const refused = mine.filter((op) => !byUid.get(op.uid).ok);
        if (part) {
            this.load(part);
        }
        for (const op of refused) {
            this.forget(op);
        }
        return refused.map((op) => ({ ...byUid.get(op.uid), op }));
    }

    /** A refused scan: nothing to undo or to put away, and its lot is not the one in hand. */
    forget(op) {
        this.refused.push(op.uid);
        this.undoable = this.undoable.filter((entry) => !entry.uids.includes(op.uid));
        if (op.product === this.current && op.lot_name && op.lot_name === this.lotName) {
            this.lotName = "";
        }
    }

    /** What survives a reload, a crash of the browser included. What was booked comes from the server. */
    remember() {
        const { current, lotName, waiting, tapped } = this;
        return { current, lotName, waiting, tapped, undoable: this.undoable.slice(-50), refused: this.refused.slice(-200), allowed: [...this.allowed] };
    }

    /**
     * After `pending` is back: a scan that was refused meanwhile is not there any more. `problems` are the refused
     * ones that wait to be read; one that this screen did not hear of is taken off now.
     */
    restore({ allowed, ...values }, problems = []) {
        const known = (id) => !id || this.product(id);
        if (!known(values.current) || !known(values.waiting?.product)) {
            return;
        }
        Object.assign(this, values);
        this.allowed = new Set(allowed);
        problems.filter((op) => !this.refused.includes(op.uid)).forEach((op) => this.forget(op));
        const there = ({ uids, uid }) => (uids || [uid]).some((one) => this.now.has(one));
        this.undoable = this.undoable.filter(there);
        if (this.recent) {
            this.recent = this.recent.filter(there);
        }
    }

    /** The pieces of scans, where they are now. */
    piecesOf(uids) {
        return uids.flatMap((uid) => this.now.get(uid) || []);
    }

    /** For a line that the server does not have yet: the screen cannot draw two with the same one. */
    newId() {
        return `new-${++this.made}`;
    }

    touch() {
        this.version++;
    }

    /** Do a scan here at once and hand it over to be sent. */
    commit(ops) {
        for (const op of ops) {
            op.uid = newUid();
            this.pending.push(op);
            this.apply(op);
        }
        this.touch();
        return ops;
    }

    round(qty) {
        const digits = this.settings.digits ?? 2;
        return Number(qty.toFixed(digits));
    }

    product(id) {
        return this.records.products.get(id);
    }

    unit(id) {
        return this.records.name("uoms", id);
    }

    isTracked(product) {
        const type = this.settings.type;
        return product.tracking !== "none" && (type.create_lots || type.existing_lots);
    }

    /** Whether a number that nobody knows can be a new lot of it. */
    createsLots(product) {
        return this.settings.type.create_lots;
    }

    /** The lot when there can be only one, without scanning it again. */
    knownLot(product) {
        return "";
    }

    /** The questions that apply and that somebody said yes to: only those go to the server as answered. */
    answered(reasons) {
        return [...new Set(reasons.filter((reason) => this.allowed.has(reason.key)).map((reason) => reason.kind))];
    }

    /** Somebody tapped a product: the lot in hand is of another one. */
    choose(product) {
        if (this.current !== product) {
            Object.assign(this, { current: product, lotName: "", waiting: null, tapped: product });
        }
    }

    /** What was not scanned of a product that is not named in this scan. */
    handBefore(scan, product) {
        if (this.waiting?.product === product) {
            return this.waiting.hand || [];
        }
        return this.tapped === product || (scan.typed && this.current !== product) ? ["product"] : [];
    }

    /** Another product was scanned while this one waited for its lot: it is not counted, and somebody has to know. */
    drop(product) {
        if (this.waiting && !this.waiting.tapped && this.waiting.product !== product) {
            this.dropped = this.waiting.product;
        }
    }

    takeDropped() {
        const { dropped } = this;
        this.dropped = null;
        return dropped;
    }

    undo() {
        if (this.waiting) {
            this.waiting = null;
            this.touch();
            return ok(_t("Undone"));
        }
        let entry = this.undoable.pop();
        // What a colleague typed over is not of these scans any more.
        while (entry && !this.piecesOf(entry.uids).length) {
            entry = this.undoable.pop();
        }
        if (!entry) {
            return wrong(_t("Nothing to undo. Change the quantity on the line."));
        }
        const ops = this.commit([{ kind: "undo", of: entry.uids }]);
        // The next scan of this product goes on with the lot of the scan before, if that was the same product.
        const before = this.undoable.at(-1);
        this.current = entry.product;
        this.lotName = before?.product === entry.product ? before.lotName : "";
        const name = entry.name || [this.product(entry.product).name, entry.lotName].filter(Boolean).join(" ");
        return ok(_t("Undone: %s", name), { ops, product: entry.product });
    }

    ask(reasons, answer) {
        const open = reasons.filter((reason) => !this.allowed.has(reason.key));
        if (this.asking) {
            this.asking.push(...open);
        }
        if (!open.length || this.asking) {
            return null;
        }
        return {
            ok: false,
            ask: open.map((reason) => reason.text),
            message: open[0].text,
            answer: () => {
                open.forEach((reason) => this.allowed.add(reason.key));
                return answer();
            },
        };
    }

    /** A code nobody knows, scanned while a lot is expected or after one: a new lot, unless it is something else. */
    newLot(scan) {
        const last = this.waiting || this.lotName ? this.product(this.current) : null;
        if (!last || !scan.code || scan.message || !this.isTracked(last) || scan.hint === "location") {
            return null;
        }
        if (this.records.noLots[scan.code]) {
            return wrong(this.records.noLots[scan.code]);
        }
        if (scan.hint === "package") {
            return this.waiting ? wrong(_t("Scan the lot or serial number first")) : null;
        }
        return last;
    }

    /** A scan that waits, of a product that is gone meanwhile: the server refuses it, the screen leaves it out. */
    knows(op) {
        const ids = [op.product, ...(op.show || op.scans || []).map((piece) => piece.product)].filter(Boolean);
        const known = ids.every((id) => this.product(id));
        known || this.now.set(op.uid, []);
        return known;
    }

    // -- several codes in one ------------------------------------------------------------------

    /**
     * A barcode with several in it. Without a product in front it can also be one new number with that character
     * in it: of a lot that is what it is, of serial numbers somebody has to say.
     */
    scanMany(scan) {
        const { many } = scan;
        const whole = { ...scan.whole, typed: scan.typed };
        const last = this.waiting || this.lotName ? this.product(this.current) : null;
        const isNew = last && this.isTracked(last) && this.createsLots(last.id);
        const all = many.every((part) => part.sure);
        if (many[0].product || many[0].missing || many.every((part) => part.gs1)) {
            return this.takeMany(scan);
        }
        if (!isNew) {
            return many.some((part) => part.sure) ? this.takeMany(scan) : this.scan({ ...whole, unknown: [] });
        }
        const key = `several-${last.id}`;
        if (last.tracking !== "serial" && !all) {
            return this.scan(whole);
        }
        if (this.allowed.has(key)) {
            return this.takeMany(scan);
        }
        const message = _t("%s: one number or several?", last.name);
        const each = () => {
            this.allowed.add(key);
            return this.takeMany(scan);
        };
        return {
            ok: false,
            message,
            ask: [message],
            choices: [
                { label: _t("%s numbers", many.length), answer: each },
                { label: _t("One: %s", scan.code), answer: () => this.scan(whole) },
            ],
        };
    }

    /**
     * All of them or none: each is tried on what the screen has, then everything is put back and they are done as one
     * scan. So it is booked once, asked about once and undone at once.
     */
    takeMany(scan) {
        const before = { ...this, pending: [...this.pending], undoable: [...this.undoable], now: new Map(this.now), recent: this.recent && this.recent.map((entry) => ({ ...entry })) };
        const [ops, wrongs, asked] = [[], [], []];
        let dropped = null;
        this.asking = asked;
        try {
            for (const [at, part] of scan.many.entries()) {
                if (part.product && !part.lotName && !part.serialName) {
                    this.lotName = ""; // its number comes next: not another one of the lot in hand
                }
                const result = this.takePart({ ...part, typed: scan.typed }, scan.offline);
                const gone = this.takeDropped();
                if (gone && at) {
                    wrongs.push(this.noLot(gone));
                } else if (gone) {
                    dropped = gone; // it waited before this code
                }
                if (!result.ok) {
                    wrongs.push(result.message);
                } else if (!result.hold && !result.ops?.every((op) => op.kind === "add")) {
                    wrongs.push(_t("%s is not a product or a lot.", part.code));
                }
                ops.push(...(result.ops || []));
            }
            if (this.waiting) {
                wrongs.push(this.noLot(this.waiting.product));
            }
        } finally {
            Object.assign(this, before, { version: this.version, made: this.made });
        }
        if (wrongs.length) {
            const told = [...new Set(wrongs)];
            const more = told.length > 3 ? [_t("And %s more.", told.length - 3)] : [];
            const lines = [...told.slice(0, 3), ...more].map((line) => (/[.?!]$/.test(line) ? line : `${line}.`));
            return wrong([...lines, _t("Nothing of this barcode was counted.")].join(" "));
        }
        const reasons = asked.filter((reason, at) => asked.findIndex((other) => other.key === reason.key) === at);
        const question = this.ask(reasons, () => this.takeMany(scan));
        if (question) {
            return question;
        }
        const scans = ops.map(({ uid, ...op }) => op);
        const { product, lot_name } = scans.at(-1);
        const done = this.commit([{ kind: "many", product, lot_name, scans }]);
        const products = [...new Set(scans.map((one) => one.product))];
        this.waiting = null;
        this.scanned(done, product, lot_name, { placed: scans.every((one) => one.placed), name: products.length > 1 ? _t("%s products", products.length) : _t("%(count)s × %(product)s", { count: scans.length, product: this.product(product).name }) });
        this.dropped = dropped;
        const told = products.length > 3 ? [_t("%s products", products.length)] : products.map((id) => this.progressOf(id).text);
        return ok([this.forWhom(scans), ...told, this.boxesOf(scans)].filter(Boolean).join(" · "), { ops: done, complete: products.every((id) => this.progressOf(id).complete), product });
    }

    takePart(part, offline) {
        if (part.package || part.packageName || part.dest) {
            return wrong(_t("%s is not a product or a lot.", part.code));
        }
        const name = part.lotName || part.serialName || part.code;
        const id = part.product || this.waiting?.product || this.current;
        if (offline && part.unknown?.length && !this.records.lotsNamed(name).length && !(id && this.takesNew(id))) {
            return wrong(_t("Not connected, and %s is not on this document. Scan it again later.", part.code));
        }
        return this.scan(part);
    }

    noLot(product) {
        return _t("%s: the lot or serial number is missing.", this.product(product).name);
    }

    /** Whether a number the server was not asked about can be taken as a new lot. */
    takesNew(product) {
        return this.isTracked(this.product(product)) && this.createsLots(product);
    }

    forWhom(ops) {
        return "";
    }

    boxesOf(ops) {
        return "";
    }

    // -- which product, which lot, how many ---------------------------------------------------

    /** The products a lot number can be for, when only the lot was scanned. */
    lotProducts(name) {
        const products = [...new Set(this.records.lotsNamed(name).map((lot) => lot.product))];
        const here = products.filter((product) => this.isOnDocument(product));
        return here.length ? here : products;
    }

    isOnDocument(product) {
        return [this.moves, this.lines].some((list) => list.some((item) => item.product === product));
    }

    /**
     * Complete a scan of a product or a lot: {product, uom, qty, base, lotName, hand}, a refusal, or {hold: true} when
     * the lot still has to be scanned.
     */
    complete(scan) {
        let { product: id, uom } = scan;
        let lotName = scan.lotName || scan.serialName || "";
        const waiting = this.waiting;
        if (!id && lotName) {
            const candidates = this.lotProducts(lotName);
            const now = waiting?.product || this.current;
            // Another product may use the same number: a new lot of the one in hand is more likely.
            const elsewhere = !candidates.some((product) => this.isOnDocument(product));
            const isNew = now && elsewhere && this.createsLots(now) && this.isTracked(this.product(now));
            if (waiting || candidates.includes(now) || (!candidates.length && now) || isNew) {
                id = now;
            } else if (candidates.length === 1) {
                id = candidates[0];
            } else if (candidates.length) {
                return wrong(_t("%s is a lot of several products. Scan the product first.", lotName));
            }
        }
        const product = this.product(id);
        if (!product) {
            return wrong(_t("Unknown barcode: %s", scan.code || lotName), { unknown: true });
        }
        const isSerial = product.tracking === "serial";
        if (scan.lotName && scan.serialName) {
            lotName = isSerial ? scan.serialName : scan.lotName;
        }
        let qty = scan.qty ?? 1;
        uom = uom || product.uom;
        if (scan.qty !== undefined && scan.qtyUom && !scan.unit) {
            qty = this.records.convert(scan.qty, scan.qtyUom, product.uom);
            uom = product.uom;
            if (qty === null) {
                return wrong(_t("%(product)s is not counted in %(unit)s.", { product: product.name, unit: this.unit(scan.qtyUom) }));
            }
            qty = this.round(qty);
        }
        if (waiting?.product === id && !scan.product && scan.qty === undefined) {
            ({ qty, uom } = waiting);
        }
        const isKnown = this.records.lotsNamed(lotName).some((lot) => lot.product === id);
        const hand = enteredByHand(scan, this.isTracked(product) && lotName, this.handBefore(scan, id), isKnown);
        const refusal = refusedByHand(hand, this.settings.type);
        if (refusal) {
            return wrong(refusal);
        }
        if (scan.product) {
            this.tapped = null;
        }
        if (!this.isTracked(product)) {
            lotName = "";
        } else if (!lotName) {
            if (!isSerial && this.current === id && this.lotName && !waiting) {
                lotName = this.lotName;
            } else if (!waiting && this.knownLot(id)) {
                lotName = this.knownLot(id);
            } else {
                this.drop(id);
                this.current = id;
                this.lotName = "";
                this.waiting = { product: id, qty, uom, hand };
                this.touch();
                const text = isSerial ? _t("Now scan the serial number") : _t("Now scan the lot number");
                return ok(text, { hold: true, product: id });
            }
        } else {
            if (!isKnown && !this.createsLots(id)) {
                return wrong(_t("%(lot)s is not a lot of %(product)s.", { lot: lotName, product: product.name }));
            }
        }
        if (isSerial && lotName) {
            [qty, uom] = [1, product.uom];
        }
        const base = this.round(this.records.convert(qty, uom, product.uom) ?? NaN);
        if (!(base > 0)) {
            return wrong(_t("%s: no quantity in this barcode.", product.name));
        }
        return { product: id, uom, qty, base, lotName, hand };
    }
}
