import { _t } from "@web/core/l10n/translation";
import { ok, Work, wrong } from "./work";

// What makes two picked pieces the same line. The server has the same list.
const SAME = ["product", "lot_name", "package", "owner", "location", "uom", "result", "dest", "picking"];
const same = (one, two) => SAME.every((name) => (one[name] || false) === (two[name] || false));
const sum = (items, name) => items.reduce((total, item) => total + item[name], 0);

/** A receipt, delivery, internal transfer or batch while it is scanned. */
export class Transfer extends Work {
    constructor(payload) {
        super(payload);
        this.here = null; // the location scanned to take from
        this.there = null; // the location scanned to put in, before the products
        this.recent = []; // pieces scanned and not put in a location or package yet
    }

    get isIncoming() {
        return !this.takesFromStock;
    }

    get takesFromStock() {
        return this.isStock(this.document.location);
    }

    get putsInStock() {
        return this.isStock(this.document.dest);
    }

    isStock(id) {
        return ["internal", "transit", "view"].includes(this.records.locations.get(id)?.usage);
    }

    linesOf(product) {
        return this.lines.filter((line) => line.product === product);
    }

    demand(product, picking) {
        const moves = this.moves.filter((move) => move.product === product && (!picking || move.picking === picking));
        return this.round(sum(moves, "demand"));
    }

    picked(product, picking) {
        const lines = this.linesOf(product).filter((line) => line.picked && (!picking || line.picking === picking));
        return this.round(sum(lines, "base"));
    }

    // -- a scan --------------------------------------------------------------------------------

    scan(scan) {
        if (!this.document.open) {
            return wrong(_t("%s is already done or cancelled.", this.document.name));
        }
        if (scan.missing) {
            return wrong(_t("Unknown barcode: %s", scan.missing), { unknown: true });
        }
        if (scan.product || scan.lotName || scan.serialName) {
            return this.item(scan);
        }
        if (scan.dest) {
            return this.scanDestination(scan.dest);
        }
        if (scan.location) {
            return this.scanLocation(scan.location);
        }
        if (scan.package || scan.packageName) {
            return this.scanPackage(scan.package, scan.packageName);
        }
        const type = this.settings.type;
        const last = this.waiting || this.lotName ? this.product(this.current) : null;
        if (last && scan.code && !scan.message && this.isTracked(last) && scan.hint !== "location") {
            // A lot number that nobody knows yet: new goods.
            if (!type.create_lots) {
                return wrong(_t("%(lot)s is not a lot of %(product)s.", { lot: scan.code, product: last.name }));
            }
            return this.item({ lotName: scan.code });
        }
        if (scan.hint === "package" && scan.code) {
            return this.scanPackage(false, scan.code);
        }
        return wrong(scan.message || _t("Unknown barcode: %s", scan.code), { unknown: true });
    }

    item(scan) {
        const item = this.complete(scan);
        if ("ok" in item) {
            return item;
        }
        const product = this.product(item.product);
        const type = this.settings.type;
        if (this.takesFromStock && this.settings.locations && type.source === "required" && !this.here) {
            return wrong(_t("Scan the location first"));
        }
        const lines = this.linesOf(item.product);
        if (product.tracking === "serial" && item.lotName) {
            const lot = this.records.lotsNamed(item.lotName).find((other) => other.product === item.product);
            if (lines.some((line) => line.picked && line.lot_name === item.lotName)) {
                return wrong(_t("%s was already scanned.", item.lotName));
            }
            if (!this.takesFromStock && lot && this.records.serials[lot.id]) {
                return wrong(this.records.serials[lot.id]);
            }
        }
        const piece = this.piece(item, lines);
        if (scan.dest) {
            Object.assign(piece, { dest: scan.dest, placed: true });
        }
        const refusal = this.checkAsked(item, product) || this.checkLot(item, product, lines);
        if (refusal) {
            return refusal;
        }
        const question = this.ask(this.reasons(item, piece, product, lines), () => this.item(scan));
        if (question) {
            return question;
        }
        const over = this.allowed.has(`over-${item.product}`);
        const extra = this.allowed.has(`extra-${item.product}`);
        const ops = this.divide(item).map((part) => ({ kind: "add", ...piece, ...part, over, extra, expiry: scan.expiry }));
        this.commit(ops);
        this.waiting = null;
        this.current = item.product;
        this.lotName = item.lotName;
        const pieces = ops.map((op) => ({ ...Object.fromEntries(SAME.map((name) => [name, op[name]])), qty: op.qty }));
        this.remember(pieces, ops, { placed: piece.placed });
        const packed = scan.package || scan.packageName ? this.scanPackage(scan.package, scan.packageName, true) : null;
        if (packed?.ok) {
            ops.push(...packed.ops);
        }
        const now = this.picked(item.product);
        const asked = this.demand(item.product);
        const complete = this.document.planned && asked && now >= asked;
        const count = this.document.planned && asked ? `${now} / ${asked}` : `${now}`;
        const whom = this.forWhom(ops);
        const text = `${product.name}: ${count} ${this.unit(product.uom)}`;
        return ok(whom ? `${whom} · ${text}` : text, { ops, complete, product: item.product });
    }

    /** Where the pieces come from and go to: what was scanned, else what Odoo planned. */
    piece(item, lines) {
        const waiting = lines.filter((line) => !line.picked && (!this.here || line.location === this.here));
        const planned = waiting.find((line) => line.lot_name === item.lotName) || waiting.find((line) => !line.lot_name) || waiting[0];
        const before = lines.filter((line) => line.picked && (!this.here || line.location === this.here)).at(-1);
        const stock = (this.records.stock.get(item.product) || []).filter(
            (quant) =>
                (!this.here || quant.location === this.here) && (!item.lotName || this.records.name("lots", quant.lot) === item.lotName)
        );
        const fits = planned && (!planned.lot_name || !item.lotName || planned.lot_name === item.lotName);
        const from = (fits ? planned : null) || stock.find((quant) => !quant.owner) || stock[0] || before;
        // Where a colleague or an earlier scan put its pieces is not where these go.
        const line = planned || (before?.placed ? null : before);
        return {
            product: item.product,
            uom: item.uom,
            lot_name: item.lotName,
            location: this.takesFromStock ? this.here || from?.location || this.document.location : this.document.location,
            package: (this.takesFromStock && from?.package) || false,
            owner: from?.owner || false,
            result: false,
            dest: this.there || line?.dest || this.document.dest,
            placed: Boolean(this.there),
        };
    }

    /** Refusals: more than asked or not asked, when the operation type does not want that. */
    checkAsked(item, product) {
        const type = this.settings.type;
        if (!this.document.planned) {
            return null;
        }
        const asked = this.demand(item.product);
        if (!asked && this.document.pickings) {
            return wrong(_t("%s is not on this batch.", product.name));
        }
        if (!asked && type.extra === "refuse") {
            return wrong(_t("%s is not on this transfer.", product.name));
        }
        if (asked && type.over === "refuse" && this.round(this.picked(item.product) + item.base) > asked) {
            return wrong(this.overText(product, asked));
        }
        return null;
    }

    overText(product, asked) {
        return _t("%(product)s: only %(asked)s %(unit)s asked.", { product: product.name, asked, unit: this.unit(product.uom) });
    }

    /** The lots Odoo reserved and that were not scanned yet. */
    reservedLots(lines) {
        return [...new Set(lines.map((line) => line.lot_name).filter(Boolean))];
    }

    checkLot(item, product, lines) {
        const reserved = this.reservedLots(lines);
        const refuse = this.takesFromStock && this.settings.type.lot === "refuse";
        if (refuse && item.lotName && reserved.length && !reserved.includes(item.lotName)) {
            return wrong(_t("%(lot)s is not the lot that was reserved: %(reserved)s", { lot: item.lotName, reserved: reserved.join(", ") }));
        }
        return null;
    }

    /** What somebody has to say yes to before this counts, each once. */
    reasons(item, piece, product, lines) {
        const reasons = [];
        const id = item.product;
        const asked = this.demand(id);
        if (this.document.planned && !asked) {
            reasons.push({ key: `extra-${id}`, text: _t("%s is not on this transfer.", product.name) });
        } else if (this.document.planned && this.round(this.picked(id) + item.base) > asked) {
            reasons.push({ key: `over-${id}`, text: this.overText(product, asked) });
        }
        if (!this.takesFromStock) {
            return reasons;
        }
        const waiting = this.reservedLots(lines.filter((line) => !line.picked));
        const scanned = lines.some((line) => line.picked && line.lot_name === item.lotName);
        if (item.lotName && waiting.length && !waiting.includes(item.lotName) && !scanned) {
            const text = _t("%(lot)s is not the lot that was reserved: %(reserved)s", { lot: item.lotName, reserved: waiting.join(", ") });
            reasons.push({ key: `lot-${id}-${item.lotName}`, text });
        }
        if (product.storable) {
            const here = (quant) => this.records.within(quant.location, piece.location);
            const lot = (quant) => !item.lotName || this.records.name("lots", quant.lot) === item.lotName;
            const there = this.round(sum((this.records.stock.get(id) || []).filter((quant) => here(quant) && lot(quant)), "qty"));
            const taken = lines.filter((line) => line.picked && here(line) && (!item.lotName || line.lot_name === item.lotName));
            if (this.round(sum(taken, "base") + item.base) > there) {
                const place = this.records.name("locations", piece.location);
                const text = _t("Odoo has %(there)s of %(product)s in %(place)s.", {
                    there,
                    product: [product.name, item.lotName].filter(Boolean).join(" "),
                    place,
                });
                reasons.push({ key: `stock-${id}-${piece.location}-${item.lotName}`, text });
            }
        }
        return reasons;
    }

    /**
     * One scan over the transfers of a batch: to each what it still needs, the rest to the last. Pieces of a
     * box that is for two transfers are counted one by one. A single transfer takes everything.
     */
    divide(item) {
        const pickings = this.document.pickings;
        if (!pickings) {
            return [{ qty: item.qty, uom: item.uom, picking: this.document.id }];
        }
        const own = pickings.filter((picking) => this.moves.some((move) => move.product === item.product && move.picking === picking.id));
        const parts = [];
        let left = item.base;
        for (const { id } of own) {
            const room = this.round(this.demand(item.product, id) - this.picked(item.product, id));
            const part = id === own.at(-1).id ? left : Math.min(left, Math.max(room, 0));
            if (part > 0) {
                parts.push(part === item.base ? { qty: item.qty, uom: item.uom, picking: id } : { qty: part, uom: this.product(item.product).uom, picking: id });
                left = this.round(left - part);
            }
        }
        return parts;
    }

    /** For which transfer of the batch the last piece is. */
    forWhom(ops) {
        const names = ops.map((op) => this.document.pickings?.find((picking) => picking.id === op.picking)?.name);
        return [...new Set(names.filter(Boolean))].join(", ");
    }

    remember(pieces, ops, { placed = false, packed = false } = {}) {
        const uids = ops.map((op) => op.uid);
        this.undoable.push({ pieces, uids });
        for (const piece of pieces) {
            this.recent.push({ piece, placed, packed, uids });
        }
    }

    // -- locations -----------------------------------------------------------------------------

    scanLocation(id) {
        const location = this.records.locations.get(id);
        const canTake = this.takesFromStock && this.records.within(id, this.document.location);
        const canPut = this.putsInStock && this.records.within(id, this.document.dest);
        const open = this.recent.some((entry) => !entry.placed);
        if (canPut && (open || !canTake)) {
            return this.scanDestination(id);
        }
        if (canTake) {
            this.here = id;
            this.touch();
            return ok(_t("Take from %s", location.name), { location: id });
        }
        const parent = this.takesFromStock ? this.document.location : this.document.dest;
        return wrong(_t("%(location)s is not in %(parent)s.", { location: location.name, parent: this.records.name("locations", parent) }));
    }

    /** What was scanned since the last location goes here; when nothing was, what comes next. */
    scanDestination(id) {
        const name = this.records.name("locations", id);
        if (!this.records.within(id, this.document.dest)) {
            const parent = this.records.name("locations", this.document.dest);
            return wrong(_t("%(location)s is not in %(parent)s.", { location: name, parent }));
        }
        const open = this.recent.filter((entry) => !entry.placed);
        if (!open.length) {
            this.there = id;
            this.touch();
            return ok(_t("Put in %s", name), { location: id });
        }
        const items = open.map((entry) => ({ ...entry.piece }));
        const ops = this.commit([{ kind: "place", dest: id, items }]);
        for (const entry of open) {
            entry.piece.dest = id;
            entry.placed = true;
        }
        return ok(_t("%(count)s scans put in %(name)s", { count: open.length, name }), { ops });
    }

    // -- packages ------------------------------------------------------------------------------

    scanPackage(id, name, withItem = false) {
        const pack = id ? this.records.packages.get(id) : null;
        const contents = pack ? this.records.contents(pack) : [];
        if (this.takesFromStock && contents.length && !withItem) {
            const inside = contents.every((quant) => this.records.within(quant.location, this.document.location));
            if (inside) {
                return this.takePackage(pack, contents);
            }
        }
        const joins = this.putsInStock && this.records.within(pack?.location, this.document.dest);
        if (pack?.location && !joins) {
            return wrong(_t("%(name)s is in %(location)s.", { name: pack.name, location: this.records.name("locations", pack.location) }));
        }
        return this.pack({ package: pack?.id || false, name: pack ? pack.name : name });
    }

    takePackage(pack, contents) {
        const ids = new Set(contents.map((quant) => quant.package));
        if (this.lines.some((line) => line.picked && ids.has(line.package))) {
            return wrong(_t("%s was already scanned.", pack.name));
        }
        const totals = new Map();
        for (const quant of contents) {
            totals.set(quant.product, (totals.get(quant.product) || 0) + quant.qty);
        }
        const reasons = [];
        for (const [id, qty] of totals) {
            const product = this.product(id);
            const refusal = this.checkAsked({ product: id, base: qty }, product);
            if (refusal) {
                return refusal;
            }
            const asked = this.demand(id);
            if (this.document.planned && !asked) {
                reasons.push({ key: `extra-${id}`, text: _t("%s is not on this transfer.", product.name) });
            } else if (this.document.planned && this.round(this.picked(id) + qty) > asked) {
                reasons.push({ key: `over-${id}`, text: this.overText(product, asked) });
            }
        }
        const question = this.ask(reasons, () => this.takePackage(pack, contents));
        if (question) {
            return question;
        }
        const products = [...totals.keys()];
        const planned = this.lines.find((line) => !line.picked && ids.has(line.package));
        const dest = this.there || planned?.dest || this.document.dest;
        const quants = contents.map((quant) => ({ ...quant }));
        const picking = this.divide({ product: products[0], qty: 1, base: 1 })[0].picking;
        const ops = this.commit([
            { kind: "take", package: pack.id, name: pack.name, products, quants, dest, picking, over: true, extra: true },
        ]);
        this.waiting = null;
        this.current = products[0];
        const pieces = quants.map((quant) => ({ ...this.quantPiece(quant, dest, picking), qty: quant.qty }));
        this.remember(pieces, ops, { placed: Boolean(this.there), packed: true });
        return ok(_t("%s: everything in it", pack.name), { ops, complete: true, product: products[0] });
    }

    quantPiece(quant, dest, picking) {
        return {
            product: quant.product,
            uom: this.product(quant.product)?.uom,
            lot_name: this.records.name("lots", quant.lot),
            location: quant.location,
            package: quant.package,
            owner: quant.owner || false,
            result: quant.package,
            dest,
            picking,
        };
    }

    /** Put what was scanned since the last package in one; with nothing new, everything that is still loose. */
    pack({ package: id = false, name = "", type = false } = {}) {
        let items = this.recent.filter((entry) => !entry.packed && !entry.piece.result).map((entry) => ({ ...entry.piece }));
        if (!items.length) {
            const loose = this.lines.filter((line) => line.picked && !line.result);
            items = loose.map((line) => ({ ...Object.fromEntries(SAME.map((key) => [key, line[key]])), qty: line.qty }));
        }
        if (!items.length) {
            return wrong(_t("Scan the products first, then the package."));
        }
        if (!id && !name && !type && this.settings.package_types?.length) {
            return { ok: true, choose: this.settings.package_types, message: _t("Which package?") };
        }
        const ops = this.commit([{ kind: "pack", package: id, name, type, items }]);
        this.recent = this.recent.map((entry) => ({ ...entry, packed: true })).filter((entry) => !entry.placed);
        this.recent.forEach((entry) => (entry.piece.result = id || name || true));
        this.undoable = [];
        return ok(_t("Packed in %s", name || _t("a new package")), { ops, complete: true });
    }

    // -- by hand -------------------------------------------------------------------------------

    /** The line a typed quantity is for: the last one scanned, else the one that waits. */
    target(product) {
        const lines = this.linesOf(product);
        const lot = product === this.current ? this.lotName : "";
        const mine = lines.filter((line) => line.picked && (!lot || line.lot_name === lot));
        const loose = mine.filter((line) => !line.result);
        return loose.at(-1) || mine.at(-1) || lines.find((line) => !line.picked) || null;
    }

    /** What the number pad starts with. */
    typed(product) {
        const line = this.target(product);
        return {
            qty: line?.picked ? line.qty : 0,
            unit: this.unit(line?.uom || this.product(product).uom),
            asked: this.demand(product),
        };
    }

    setQuantity(id, qty) {
        const product = this.product(id);
        const line = this.target(id);
        if (!this.settings.type.typing) {
            return wrong(_t("Quantities cannot be typed here."));
        }
        const lotName = line?.lot_name || (id === this.current ? this.lotName : "");
        if (this.isTracked(product) && !lotName) {
            return wrong(_t("Scan the lot or serial number first"));
        }
        if (product.tracking === "serial" && this.isTracked(product) && qty > 1) {
            return wrong(_t("%s is a serial number: it is one piece.", lotName));
        }
        const before = line?.picked ? line.qty : 0;
        if (this.takesFromStock && this.settings.locations && this.settings.type.source === "required" && !this.here && !before) {
            return wrong(_t("Scan the location first"));
        }
        const uom = line?.uom || product.uom;
        const more = this.round(this.records.convert(qty - before, uom, product.uom) || 0);
        const item = { product: id, uom, qty: qty - before, base: more, lotName };
        const piece = line
            ? { ...Object.fromEntries(SAME.map((name) => [name, line[name]])), result: line.picked ? line.result : false }
            : { ...this.piece(item, []), ...this.divide(item)[0] };
        if (!piece.picking) {
            piece.picking = this.divide(item)[0].picking;
        }
        if (more > 0) {
            const refusal = this.checkAsked(item, product);
            const question =
                refusal || this.ask(this.reasons(item, piece, product, this.linesOf(id)), () => this.setQuantity(id, qty));
            if (question) {
                return question;
            }
        }
        const flags = { over: this.allowed.has(`over-${id}`), extra: this.allowed.has(`extra-${id}`) };
        const ops = this.commit([{ kind: "set", ...piece, ...flags, qty, base: before }]);
        this.current = id;
        this.lotName = lotName;
        this.waiting = null;
        this.recent = this.recent.filter((entry) => !same(entry.piece, piece));
        this.undoable = [];
        if (qty) {
            this.recent.push({ piece: { ...piece, qty }, placed: Boolean(line?.placed), packed: Boolean(piece.result), uids: [ops[0].uid] });
        }
        return ok(`${product.name}: ${this.picked(id)} ${this.unit(product.uom)}`, { ops, product: id });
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
        this.recent = this.recent.filter((other) => !entry.uids.some((uid) => other.uids.includes(uid)));
        this.current = entry.pieces[0].product;
        return ok(_t("Undone: %s", this.product(this.current).name), { ops, product: this.current });
    }

    confirm(answer) {
        const refused = super.confirm(answer);
        this.recent = this.recent.filter((entry) => !refused.some((result) => entry.uids.includes(result.uid)));
        return refused;
    }

    // -- the lines while the server has not answered -------------------------------------------

    apply(op, only) {
        const mine = (product) => !only || only.has(product);
        if (op.kind === "add" && mine(op.product)) {
            this.applyAdd(op, op.qty);
        } else if (op.kind === "set" && mine(op.product)) {
            this.applyAdd(op, op.qty - op.base);
        } else if (op.kind === "take") {
            for (const quant of op.quants.filter((item) => mine(item.product))) {
                this.applyAdd(this.quantPiece(quant, op.dest, op.picking), quant.qty);
            }
        } else if (op.kind === "place" || op.kind === "pack") {
            const change = op.kind === "place" ? { dest: op.dest, placed: true } : { result: op.package || op.name || true };
            for (const item of op.items.filter((other) => mine(other.product))) {
                this.applyAdd(item, -item.qty, false);
                this.applyAdd({ ...item, ...change }, item.qty, false);
            }
        }
    }

    applyAdd(piece, qty, frees = true) {
        const product = this.product(piece.product);
        const base = this.round(this.records.convert(qty, piece.uom, product.uom) ?? qty);
        if (frees) {
            this.free(piece, base);
        }
        const line = this.lines.find((other) => other.picked && same(other, piece));
        if (line) {
            const changed = { ...line, qty: this.round(line.qty + qty), base: this.round(line.base + base) };
            this.lines = this.lines.flatMap((other) => (other !== line ? [other] : changed.qty > 0 ? [changed] : []));
        } else if (qty > 0) {
            const fresh = Object.fromEntries(SAME.map((name) => [name, piece[name] || false]));
            const lot_name = piece.lot_name || "";
            this.lines = [...this.lines, { ...fresh, lot_name, id: `new-${this.version}-${this.lines.length}`, qty, base, picked: true, placed: Boolean(piece.placed) }];
        }
    }

    /** Take scanned pieces off what still waits, or put them back. The server does it exactly. */
    free(piece, base) {
        const fits = (line) =>
            Number(line.location === piece.location) * 2 + Number(!line.lot_name || line.lot_name === (piece.lot_name || ""));
        const waiting = this.lines
            .filter((line) => !line.picked && line.product === piece.product && (!piece.picking || line.picking === piece.picking))
            .sort((one, two) => fits(two) - fits(one));
        if (base < 0) {
            if (waiting.length && this.demand(piece.product) > this.picked(piece.product) + base) {
                this.swap(waiting[0], this.round(waiting[0].base - base));
            }
            return;
        }
        for (const line of waiting) {
            const part = Math.min(base, line.base);
            this.swap(line, this.round(line.base - part));
            base = this.round(base - part);
            if (base <= 0) {
                return;
            }
        }
    }

    swap(line, base) {
        const qty = this.round((line.qty * base) / line.base);
        this.lines = this.lines.flatMap((other) => (other !== line ? [other] : base > 0 ? [{ ...line, base, qty }] : []));
    }
}
