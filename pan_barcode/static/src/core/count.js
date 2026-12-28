import { _t } from "@web/core/l10n/translation";
import { ok, Work, works, wrong } from "./work";

const same = (one, two) =>
    one.product === two.product &&
    (one.lot_name || "") === (two.lot_name || "") &&
    (one.package || false) === (two.package || false) &&
    (one.owner || false) === (two.owner || false);

/** What Odoo had when it was counted. In a blind count the server says that sealed. */
const basis = (line) => (line?.seen ? { seen: line.seen } : { expected: line?.expected || 0 });

/** Whether something has to be counted here, also when nobody did. */
export const isThere = (line) => Boolean(line.seen || line.expected || line.requested);

/** A location that is counted. A line is a quant: what Odoo expects, and what was counted. */
export class Count extends Work {
    constructor(payload) {
        super(payload);
        this.whole = true; // the entire location, or only what was requested
        this.inPackage = false;
    }

    remember() {
        return { ...super.remember(), inPackage: this.inPackage };
    }

    countWhole(whole) {
        this.whole = whole;
        this.touch();
    }

    isShown(line) {
        return this.whole || line.requested || line.picked;
    }

    /** Those on the screen first. */
    linesOf(product) {
        const lines = this.lines.filter((line) => line.product === product);
        return [...lines.filter((line) => this.isShown(line)), ...lines.filter((line) => !this.isShown(line))];
    }

    counted(product) {
        const lines = this.linesOf(product).filter((line) => line.picked);
        return this.round(lines.reduce((total, line) => total + line.base, 0));
    }

    scan(scan) {
        if (scan.many) {
            return this.scanMany(scan);
        }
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
            return ok(this.records.name("locations", place), { open: { model: "stock.location", id: place, requested: !this.whole } });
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
        const last = this.newLot(scan);
        if (last?.message) {
            return last;
        }
        if (last) {
            const name = scan.code;
            const reason = { kind: "new", key: `new-${last.id}-${name}`, text: _t("%(lot)s is new for %(product)s.", { lot: name, product: last.name }) };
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
        const reasons = this.reasons(item);
        const question = this.ask(reasons, () => this.item(scan));
        if (question) {
            return question;
        }
        const op = { kind: "add", ...this.piece(item, line), qty: item.qty, ...basis(line), yes: this.answered(reasons) };
        const ops = this.commit([op]);
        this.scanned(ops, item.product, item.lotName);
        return ok(this.tell(product, op), { ops, product: item.product });
    }

    scanned(ops, product, lotName, { name = "" } = {}) {
        this.drop(product);
        this.waiting = null;
        this.current = product;
        this.lotName = lotName;
        this.undoable.push({ uids: ops.map((op) => op.uid), product, lotName, name });
    }

    progressOf(id) {
        const product = this.product(id);
        return { text: `${product.name}: ${this.counted(id)} ${this.unit(product.uom)}` };
    }

    /** Another place can have it: only the server knows. */
    takesNew(product) {
        return false;
    }

    /** What was counted; and in which package or of whom, when nobody scanned that. */
    tell(product, { lot_name, package: pack, owner }) {
        const name = [product.name, lot_name].filter(Boolean).join(" ");
        const other = pack ? this.records.name("packages", pack) : _t("Not in a package");
        const where = [(pack || false) !== this.inPackage && other, this.records.name("owners", owner)];
        const text = `${name}: ${this.counted(product.id)} ${this.unit(product.uom)}`;
        return [text, where.filter(Boolean).join(", ")].filter(Boolean).join(" · ");
    }

    /** The same for a barcode with several in it. */
    boxesOf(scans) {
        const other = [...new Set(scans.map((one) => one.package || false))].filter((pack) => pack !== this.inPackage);
        const packs = other.filter(Boolean).map((pack) => this.records.name("packages", pack));
        return [packs.length && _t("In %s", packs.join(", ")), other.includes(false) && _t("Not in a package")].filter(Boolean).join(" · ");
    }

    /** Odoo has this serial number on another location: it cannot be on both. */
    reasons(item) {
        const lot = this.records.lotsNamed(item.lotName).find((other) => other.product === item.product);
        const text = lot && this.product(item.product).tracking === "serial" && this.records.serials[lot.id];
        return text ? [{ kind: "serial", key: `serial-${lot.id}`, text }] : [];
    }

    lineFor(item) {
        const lines = this.linesOf(item.product).filter((line) => (line.lot_name || "") === (item.lotName || ""));
        if (this.product(item.product).tracking === "serial" && item.lotName && lines.length) {
            // One piece: it is counted where Odoo has it on this location.
            return lines.find((line) => line.picked && line.base) || lines[0];
        }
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

    /** What the number pad is for: the pieces, and what the screen showed of them. */
    target(id) {
        const product = this.product(id);
        const lines = this.linesOf(id).filter((line) => !this.inPackage || line.package === this.inPackage);
        const lot = id === this.current ? this.lotName : "";
        const line = lot ? this.lineFor({ product: id, lotName: lot }) : lines.find((other) => other.picked) || lines[0];
        const lotName = lot || line?.lot_name || "";
        const piece = this.piece({ product: id, uom: product.uom, lotName }, line);
        const place = [piece.package && _t("In %s", this.records.name("packages", piece.package)), this.records.name("owners", piece.owner)];
        return {
            product: id,
            lotName,
            piece,
            qty: line?.picked ? line.base : 0,
            basis: basis(line),
            unit: this.unit(product.uom),
            asked: this.settings.blind ? 0 : line?.expected || 0,
            place: place.filter(Boolean).join(" · "),
        };
    }

    setQuantity(target, qty) {
        const { product: id, lotName } = target;
        const product = this.product(id);
        if (this.isTracked(product) && !lotName) {
            return wrong(_t("Scan the lot or serial number first"));
        }
        if (product.tracking === "serial" && qty > 1) {
            return wrong(_t("%s is a serial number: it is one piece.", lotName));
        }
        const reasons = qty ? this.reasons(target) : [];
        const question = this.ask(reasons, () => this.setQuantity(target, qty));
        if (question) {
            return question;
        }
        const { piece, qty: base } = target;
        const ops = this.commit([{ kind: "set", ...piece, qty, base, ...target.basis, yes: this.answered(reasons) }]);
        this.current = id;
        this.lotName = lotName;
        this.waiting = null;
        this.undoable = [];
        return ok(this.tell(product, piece), { ops, product: id });
    }

    apply(op, only) {
        if (!this.knows(op)) {
            return;
        }
        if (op.kind === "undo") {
            for (const piece of this.piecesOf(op.of)) {
                this.applyCount(piece, -piece.qty, only);
            }
            op.of.forEach((uid) => this.now.set(uid, []));
            return;
        }
        const pieces = (op.scans || [op]).map((one) => {
            const qty = this.round(this.records.convert(one.qty, one.uom, this.product(one.product).uom) ?? one.qty);
            return { ...one, qty };
        });
        this.now.set(op.uid, op.kind === "set" ? [] : pieces);
        pieces.forEach((piece) => this.applyCount(piece, piece.qty, only, op.kind === "set"));
    }

    applyCount(piece, more, only, total = false) {
        if (only && !only.has(piece.product)) {
            return;
        }
        const line = this.lines.find((other) => same(other, piece));
        const base = total ? more : this.round((line?.picked ? line.base : 0) + more);
        // Taken back until nothing is left is not a count of 0.
        const picked = total || base > 0;
        if (line) {
            const changed = { ...line, base: picked ? base : 0, picked, user: "" };
            this.lines = this.lines.flatMap((other) => (other !== line ? [other] : picked || isThere(line) ? [changed] : []));
        } else if (picked) {
            const { package: pack, owner, lot_name } = piece;
            const fresh = { id: this.newId(), product: piece.product, uom: this.product(piece.product).uom, lot_name, package: pack, owner };
            this.lines = [...this.lines, { ...fresh, location: this.document.id, expected: 0, base, picked: true }];
        }
    }
}

works.add("stock.location", Count);
