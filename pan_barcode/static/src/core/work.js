import { _t } from "@web/core/l10n/translation";
import { Records } from "./records";

let last = 0;
/** A number for every scan, also where the browser has no crypto.randomUUID (no https). */
export function newUid() {
    const random = crypto.getRandomValues(new Uint32Array(3));
    last = Math.max(last + 1, Date.now());
    return [last, ...random].map((part) => part.toString(36)).join("-");
}

export const ok = (message, more = {}) => ({ ok: true, message, ...more });
export const wrong = (message, more = {}) => ({ ok: false, message, ...more });

/**
 * A document that is scanned: what transfers and counts share. Holds what the server said (`lines`) with the
 * scans on top that the server did not confirm yet (`pending`), so the screen never waits for the network.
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
        this.allowed = new Set(); // questions answered with yes: asked once
        this.current = null; // the product that was scanned last
        this.lotName = ""; // its lot
        this.waiting = null; // {product, qty, uom}: scanned, its lot is not yet
        this.undoable = [];
        this.settings = {};
        this.version = 0;
        this.load(payload);
    }

    load(payload) {
        this.document = payload.document;
        this.sig = payload.sig;
        if (payload.settings) {
            this.settings = payload.settings;
            this.records.add({ uoms: payload.settings.uoms });
        }
        this.records.add(payload);
        const only = payload.only ? new Set(payload.only) : null;
        const keep = (line) => only && !only.has(line.product);
        this.lines = [...this.lines.filter(keep), ...payload.lines];
        this.moves = [...this.moves.filter(keep), ...payload.moves];
        for (const op of this.pending) {
            if (!only || this.productsOf(op).some((product) => only.has(product))) {
                this.apply(op, only);
            }
        }
        this.touch(only);
    }

    /** The server answered: these scans are in what it sent, or were refused. */
    confirm({ results, part }) {
        const uids = new Set(results.map((result) => result.uid));
        const refused = results.filter((result) => !result.ok);
        const known = new Set(this.pending.map((op) => op.uid));
        const back = this.pending.filter((op) => uids.has(op.uid) && refused.some((r) => r.uid === op.uid));
        this.pending = this.pending.filter((op) => !uids.has(op.uid));
        this.undoable = this.undoable.filter((entry) => !refused.some((r) => entry.uids.includes(r.uid)));
        if (part) {
            this.load(part);
        }
        return refused
            .filter((result) => known.has(result.uid))
            .map((result) => ({ ...result, op: back.find((op) => op.uid === result.uid) }));
    }

    productsOf(op) {
        return op.items ? op.items.map((item) => item.product) : [op.product];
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
        this.touch(new Set(ops.flatMap((op) => this.productsOf(op))));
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

    ask(reasons, answer) {
        const open = reasons.filter((reason) => !this.allowed.has(reason.key));
        if (!open.length) {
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
     * Complete a scan of a product or a lot: {product, uom, qty, base, lotName}, a refusal, or {hold: true} when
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
            const isNew = now && elsewhere && this.settings.type.create_lots && this.isTracked(this.product(now));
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
        if (!this.isTracked(product)) {
            lotName = "";
        } else if (!lotName) {
            if (!isSerial && this.current === id && this.lotName && !waiting) {
                lotName = this.lotName;
            } else {
                this.current = id;
                this.lotName = "";
                this.waiting = { product: id, qty, uom };
                this.touch();
                const text = isSerial ? _t("Now scan the serial number") : _t("Now scan the lot number");
                return ok(text, { hold: true, product: id });
            }
        } else {
            const exists = this.records.lotsNamed(lotName).some((lot) => lot.product === id);
            if (!exists && !this.settings.type.create_lots) {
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
        return { product: id, uom, qty, base, lotName };
    }
}
