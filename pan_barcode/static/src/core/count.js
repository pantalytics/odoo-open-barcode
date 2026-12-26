import { _t } from "@web/core/l10n/translation";
import { ok, Work, wrong } from "./work";

const same = (one, two) =>
    one.product === two.product &&
    (one.lot_name || "") === (two.lot_name || "") &&
    (one.package || false) === (two.package || false) &&
    (one.owner || false) === (two.owner || false);

/** A location that is counted. A line is a quant: what Odoo expects, and what was counted. */
export class Count extends Work {
    constructor(payload) {
        super(payload);
        this.inPackage = false;
    }

    linesOf(product) {
        return this.lines.filter((line) => line.product === product);
    }

    counted(product) {
        const lines = this.linesOf(product).filter((line) => line.picked);
        return this.round(lines.reduce((total, line) => total + line.base, 0));
    }

    scan(scan) {
        if (scan.missing) {
            return wrong(_t("Unknown barcode: %s", scan.missing), { unknown: true });
        }
        if (scan.product || scan.lotName || scan.serialName) {
            return this.item(scan);
        }
        const place = scan.location || scan.dest;
        if (place === this.document.id) {
            this.inPackage = false;
            this.touch();
            return ok(this.document.name);
        }
        if (place) {
            return ok(this.records.name("locations", place), { open: { model: "stock.location", id: place } });
        }
        if (scan.package) {
            const pack = this.records.packages.get(scan.package);
            if (pack.location && pack.location !== this.document.id) {
                return wrong(_t("%(name)s is in %(location)s.", { name: pack.name, location: this.records.name("locations", pack.location) }));
            }
            this.inPackage = pack.id;
            this.touch();
            return ok(_t("Count in %s", pack.name));
        }
        const last = this.waiting || this.lotName ? this.product(this.current) : null;
        if (last && scan.code && !scan.message && this.isTracked(last)) {
            const name = scan.code;
            const reason = { key: `new-${last.id}-${name}`, text: _t("%(lot)s is new for %(product)s.", { lot: name, product: last.name }) };
            return this.ask([reason], () => this.item({ lotName: name })) || this.item({ lotName: name });
        }
        return wrong(scan.message || _t("Unknown barcode: %s", scan.code), { unknown: true });
    }

    item(scan) {
        const item = this.complete(scan);
        if ("ok" in item) {
            return item;
        }
        const product = this.product(item.product);
        if (!product.storable) {
            return wrong(_t("There is no stock kept of %s.", product.name));
        }
        const line = this.lineFor(item);
        if (product.tracking === "serial" && line?.picked && line.base >= 1) {
            return wrong(_t("%s was already scanned.", item.lotName));
        }
        const piece = this.piece(item, line);
        const ops = this.commit([{ kind: "add", ...piece, qty: item.qty }]);
        this.waiting = null;
        this.current = item.product;
        this.lotName = item.lotName;
        this.undoable.push({ pieces: [{ ...piece, qty: item.qty }], uids: [ops[0].uid] });
        return ok(`${product.name}: ${this.counted(item.product)} ${this.unit(product.uom)}`, { ops, product: item.product });
    }

    lineFor(item) {
        const lines = this.linesOf(item.product).filter((line) => (line.lot_name || "") === (item.lotName || ""));
        const here = lines.filter((line) => (line.package || false) === this.inPackage);
        return here.find((line) => !line.owner) || here[0] || (this.inPackage ? undefined : lines[0]);
    }

    piece(item, line) {
        return {
            product: item.product,
            uom: item.uom,
            lot_name: item.lotName,
            package: line ? line.package : this.inPackage,
            owner: line?.owner || false,
        };
    }

    target(product) {
        const lines = this.linesOf(product);
        const lot = product === this.current ? this.lotName : "";
        return lines.find((line) => line.lot_name === lot) || lines.find((line) => line.picked) || lines[0] || null;
    }

    typed(product) {
        const line = this.target(product);
        return {
            qty: line?.picked ? line.base : 0,
            unit: this.unit(this.product(product).uom),
            asked: this.settings.blind || !line ? 0 : line.expected,
        };
    }

    setQuantity(id, qty) {
        const product = this.product(id);
        const line = this.target(id);
        const lotName = (id === this.current && this.lotName) || line?.lot_name || "";
        if (this.isTracked(product) && !lotName) {
            return wrong(_t("Scan the lot or serial number first"));
        }
        if (product.tracking === "serial" && qty > 1) {
            return wrong(_t("%s is a serial number: it is one piece.", lotName));
        }
        const before = line?.picked ? line.base : 0;
        const piece = this.piece({ product: id, uom: product.uom, lotName }, line);
        const ops = this.commit([{ kind: "set", ...piece, qty, base: before }]);
        this.current = id;
        this.lotName = lotName;
        this.waiting = null;
        this.undoable = [];
        return ok(`${product.name}: ${this.counted(id)} ${this.unit(product.uom)}`, { ops, product: id });
    }

    undo() {
        if (this.waiting) {
            this.waiting = null;
            this.touch();
            return ok(_t("Undone"));
        }
        const entry = this.undoable.pop();
        if (!entry) {
            return wrong(_t("Nothing to undo. Change the quantity on the line."));
        }
        const ops = this.commit(entry.pieces.map((piece) => ({ kind: "add", ...piece, qty: -piece.qty })));
        this.current = entry.pieces[0].product;
        return ok(_t("Undone: %s", this.product(this.current).name), { ops, product: this.current });
    }

    apply(op, only) {
        if (only && !only.has(op.product)) {
            return;
        }
        const product = this.product(op.product);
        const more = this.round(this.records.convert(op.qty, op.uom, product.uom) ?? op.qty);
        const line = this.lines.find((other) => same(other, op));
        const now = line?.picked ? line.base : 0;
        const base = op.kind === "set" ? more : this.round(now + more);
        if (line) {
            this.lines = this.lines.map((other) => (other === line ? { ...line, base, picked: true, user: "" } : other));
        } else {
            const { package: pack, owner, lot_name } = op;
            const fresh = { id: `new-${this.version}`, product: op.product, uom: product.uom, lot_name, package: pack, owner };
            this.lines = [...this.lines, { ...fresh, location: this.document.id, expected: 0, base, picked: true }];
        }
    }
}
