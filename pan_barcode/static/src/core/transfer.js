import { _t } from "@web/core/l10n/translation";
import { refusedByHand } from "./hand";
import { only, SAME, same, sum } from "./lines";
import { Scraps } from "./scrap";
import { ok, works, wrong } from "./work";

/** Not in a package, or in the one Odoo planned and nobody scanned. */
const isLoose = (piece) => !piece.result || piece.result === piece.box;

/** A receipt, delivery, internal transfer or batch while it is scanned. */
export class Transfer extends Scraps {
    constructor(payload) {
        super(payload);
        this.here = null; // the location scanned to take from
        this.there = null; // the location scanned to put in, before the products
        this.byHand = { source: false, dest: false }; // whether those were chosen or typed
        this.recent = []; // [{uid, placed, packed}]: scans not put in a location or package yet
    }

    /** The transfer that a piece is for, when the document is one. */
    get picking() {
        return this.document.model === "stock.picking" && this.document.id;
    }

    /** A question of the server that only this kind of document has: {title, lines, choices: [[label, answer]]}. */
    question(answer) {
        return null;
    }

    /** Whether a location or package that is scanned now is for what was scanned before it. */
    get inHand() {
        return true;
    }

    /** A package that is taken goes along as a package. */
    get staysWhole() {
        return true;
    }

    remember() {
        const { here, there, byHand, recent } = this;
        return { ...super.remember(), here, there, byHand, recent: recent.slice(-2000) };
    }

    forget(op) {
        super.forget(op);
        // A location or package that was refused: those scans still have to go somewhere.
        const back = op.before || [];
        const gone = new Set([op.uid, ...back.map((entry) => entry.uid)]);
        this.recent = [...back, ...this.recent.filter((entry) => !gone.has(entry.uid))];
    }

    undo() {
        const recent = this.recent;
        const result = super.undo();
        const [op] = result.ops || [];
        if (op) {
            op.before = recent.filter((entry) => op.of.includes(entry.uid));
            this.recent = recent.filter((entry) => !op.of.includes(entry.uid));
        }
        return result;
    }

    // -- a scan --------------------------------------------------------------------------------

    scan(scan) {
        if (!this.document.open && !this.scraps) {
            return wrong(_t("%s is already done or cancelled.", this.document.name));
        }
        if (scan.many) {
            return this.scraps ? wrong(this.scrapLabels.scan) : this.scanMany(scan);
        }
        if (scan.missing) {
            return wrong(_t("Unknown barcode: %s", scan.missing), { unknown: true });
        }
        if (scan.product || scan.lotName || scan.serialName) {
            return this.item(scan);
        }
        if (this.scraps && (scan.dest || scan.location || scan.package)) {
            return this.scrapFrom({ ...scan, location: scan.dest || scan.location });
        }
        if (scan.dest) {
            return this.scanDestination(scan.dest, scan.typed || scan.chosen);
        }
        if (scan.location) {
            return scan.chosen ? this.takeFrom(scan.location, true) : this.scanLocation(scan.location, scan.typed);
        }
        if (scan.package || scan.packageName) {
            return this.scanPackage(scan.package, scan.packageName, scan.typed);
        }
        const last = this.newLot(scan);
        if (last?.message) {
            return last;
        }
        if (last) {
            if (!this.createsLots(last.id)) {
                return wrong(_t("%(lot)s is not a lot of %(product)s.", { lot: scan.code, product: last.name }));
            }
            return this.item({ lotName: scan.code, typed: scan.typed });
        }
        if (scan.hint === "package" && scan.code) {
            return this.scanPackage(false, scan.code, scan.typed);
        }
        return wrong(scan.message || _t("Unknown barcode: %s", scan.code), { unknown: true });
    }

    item(scan) {
        if (this.scraps) {
            return this.scrapItem(scan);
        }
        const item = this.complete(scan);
        if ("ok" in item) {
            return item;
        }
        const product = this.product(item.product);
        const takes = this.takes(product.id);
        if (this.needsPlace(product.id)) {
            return wrong(_t("Scan the location first"));
        }
        if (product.tracking === "serial" && item.lotName) {
            const lot = this.records.lotsNamed(item.lotName).find((other) => other.product === item.product);
            if (this.linesOf(item.product).some((line) => line.picked && line.lot_name === item.lotName)) {
                return wrong(_t("%s was already scanned.", item.lotName));
            }
            const other = takes && lot && this.serialElsewhere(lot, item);
            if (other) {
                return other;
            }
            if (!takes && lot && this.records.serials[lot.id]) {
                return wrong(this.records.serials[lot.id]);
            }
        }
        const refusal = this.checkAsked(item, product) || this.checkLot(item, product);
        if (refusal) {
            return refusal;
        }
        const parts = this.divide(item);
        // They come from one place, also when they are for two transfers or boxes.
        const piece = this.piece(item, parts[0].picking);
        if (scan.dest && this.canPut(product.id)) {
            Object.assign(piece, { dest: scan.dest, placed: true });
        }
        const hand = this.handOf(item.hand, piece, scan.dest && scan.typed);
        const byHand = refusedByHand(hand, this.settings.type);
        if (byHand) {
            return wrong(byHand);
        }
        const reasons = this.reasons(item, piece, product);
        const question = this.ask(reasons, () => this.item(scan));
        if (question) {
            return question;
        }
        const yes = this.answered(reasons);
        const ops = parts.flatMap((part) => {
            const dest = piece.placed ? piece.dest : this.destOf(item, part.picking);
            return this.perBox(part, { ...piece, dest }).map((one) => (
                { kind: "add", ...piece, dest, ...one, yes, expiry: scan.expiry, here: this.here, hand }
            ));
        });
        this.commit(ops);
        this.scanned(ops, item.product, item.lotName, { placed: ops.every((op) => op.placed) });
        if (scan.package || scan.packageName) {
            const pack = scan.package ? this.records.packages.get(scan.package) : null;
            const packed = this.pack({ pack, name: scan.packageName, uids: ops.map((op) => op.uid) });
            if (!packed.ok) {
                return { ...packed, ops };
            }
            ops.push(...packed.ops);
        }
        const { text, complete } = this.progressOf(item.product, item.lotName);
        const message = [this.forWhom(ops), text, this.fromWhere(piece), this.boxesOf(ops)].filter(Boolean).join(" · ");
        return ok(message, { ops, complete, product: item.product });
    }

    progressOf(id, lotName = "") {
        const product = this.product(id);
        const now = this.picked(id);
        const asked = this.document.planned && this.demand(id);
        // No template in a template: Odoo's minifier takes the spaces out of the inner one.
        const name = [product.name, lotName].filter(Boolean).join(" ");
        return { text: `${name}: ${asked ? now + " / " + asked : now} ${this.unit(product.uom)}`, complete: asked && now >= asked };
    }

    /** Where it was taken, as far as nobody scanned that: the app chose it. */
    fromWhere({ product, location, package: pack, owner }) {
        if (!this.takes(product)) {
            return "";
        }
        const chosen = location !== this.here && location !== this.startOf(product);
        const names = [chosen && ["locations", location], pack && ["packages", pack], owner && ["owners", owner]];
        return names.filter(Boolean).map(([kind, id]) => this.records.name(kind, id)).join(", ");
    }

    scanned(ops, product, lotName, { placed = false, packed = false, name = "" } = {}) {
        const uids = ops.map((op) => op.uid);
        this.drop(product);
        this.waiting = null;
        this.current = product;
        this.lotName = lotName;
        this.undoable.push({ uids, product, lotName, name });
        const boxesOf = (uid) => [...new Set(this.piecesOf([uid]).map((piece) => piece.box).filter(Boolean))];
        const boxes = uids.flatMap(boxesOf);
        // On with another box: what went in the last one is in it.
        this.recent.filter((entry) => entry.boxes?.length && !entry.boxes.some((box) => boxes.includes(box))).forEach((entry) => (entry.packed = true));
        this.recent = this.recent.filter((entry) => !entry.packed || !entry.placed);
        this.canPut(product) && this.recent.push(...uids.map((uid) => ({ uid, placed: Boolean(placed), packed, boxes: boxesOf(uid) })));
    }

    // -- the box Odoo planned --------------------------------------------------------------------

    /**
     * What goes where: into the boxes that the lines have already, each what is asked there. Until a package is
     * scanned (`box` stays on the piece) another one can still be chosen.
     */
    perBox(part, piece) {
        const near = (line) => Number(line.lot_name === piece.lot_name) * 2 + Number(line.location === piece.location);
        const waiting = this.linesOf(piece.product, this.document.pickings && part.picking)
            .filter((line) => !line.picked && (!line.lot_name || !piece.lot_name || line.lot_name === piece.lot_name))
            .sort((one, two) => near(two) - near(one));
        const planned = waiting.map((line) => ({ box: line.result !== line.package && line.result, base: line.base }));
        if (!this.canPut(piece.product) || !planned.some(({ box }) => box)) {
            return [part];
        }
        const uom = this.product(piece.product).uom;
        const base = this.round(this.records.convert(part.qty, part.uom, uom));
        const boxes = new Map();
        let left = base;
        planned.forEach((line, at) => {
            const qty = at === planned.length - 1 ? left : Math.min(left, line.base);
            const into = this.intoBox(line.box, part, piece);
            if (qty > 0) {
                boxes.set(into.box, { ...into, qty: this.round((boxes.get(into.box)?.qty || 0) + qty) });
            }
            left = this.round(left - qty);
        });
        return boxes.size === 1 ? [{ ...part, ...[...boxes.values()][0], qty: part.qty }] : [...boxes.values()].map((one) => ({ ...part, ...one, uom }));
    }

    /** What putting it in this box says of a piece; nothing when the box is somewhere else or for another transfer. */
    intoBox(id, { picking }, piece) {
        const pack = id && this.records.packages.get(id);
        const inside = pack && this.goesWith(pack);
        const home = pack && this.homeOf(pack);
        const elsewhere = home && home !== piece.dest && (piece.placed || !this.records.within(home, this.document.dest));
        if (!pack || elsewhere || (inside && inside.picking !== picking)) {
            return { box: false };
        }
        const outer = inside?.outer || parseInt(pack.path) || pack.id;
        return { box: id, result: id, outer, dest: home || piece.dest, placed: piece.placed || Boolean(home && this.isSettled(pack)) };
    }

    boxesOf(ops) {
        const names = [...new Set(ops.map((op) => op.box && this.records.name("packages", op.box)))].filter(Boolean);
        return names.length ? _t("To %s", names.join(", ")) : "";
    }

    /** Odoo has this serial number, but not where it is taken now: it cannot be in both. */
    serialElsewhere(lot, item) {
        const quants = (this.records.stock.get(item.product) || []).filter((quant) => quant.lot === lot.id && quant.qty > 0);
        const { location, package: pack } = this.piece(item, this.document.pickings ? undefined : this.picking);
        const isIt = (quant) => quant.location === location && (quant.package || false) === (pack || false);
        if (!quants.length || quants.some(isIt)) {
            return null;
        }
        const [{ location: place, package: box }] = quants;
        const where = box ? this.records.name("packages", box) : this.records.name("locations", place);
        return wrong(_t("%(name)s is in %(location)s.", { name: item.lotName, location: where }));
    }

    /** `location`: where it is taken, when that is not the location that was scanned. */
    needsPlace(product, location) {
        const takes = product ? this.takes(product) : this.takesFromStock;
        const isScanned = this.here && (!location || this.records.within(location, this.here));
        return takes && this.settings.locations && this.settings.type.source === "required" && !isScanned;
    }

    /** What was not scanned of a piece, with the locations it comes from and goes to. */
    handOf(hand, piece, destByHand) {
        const source = this.byHand.source && this.here && this.takes(piece.product);
        const dest = destByHand || (this.byHand.dest && this.there && piece.placed && piece.dest === this.there);
        return [...hand, source && "source", dest && "dest"].filter(Boolean);
    }

    // -- which pieces ---------------------------------------------------------------------------

    /** Where the pieces come from and go to: what was scanned, else what Odoo planned, else where there are enough. */
    piece(item, picking, here = this.here) {
        const near = (line) => !here || this.records.within(line.location, here);
        const lines = this.linesOf(item.product, this.document.pickings && picking).filter(near);
        const takes = this.takes(item.product);
        const before = lines.filter((line) => line.picked).at(-1);
        let from = takes ? this.source(item, lines, near) || before : null;
        if (from?.package && this.room({ ...from, product: item.product, lot_name: item.lotName }) <= 0) {
            // Nothing is left in that package, or it goes as a whole: one more did not come out of it.
            from = { location: from.location };
        }
        return {
            product: item.product,
            uom: item.uom,
            lot_name: item.lotName,
            location: takes ? from?.location || here || this.document.location : this.startOf(item.product),
            package: from?.package || false,
            owner: (from || (takes ? null : lines.find((line) => !line.picked) || before))?.owner || false,
            result: false,
            dest: this.destOf(item, picking, lines),
            placed: Boolean(this.there && this.canPut(item.product)),
        };
    }

    destOf(item, picking, lines = this.linesOf(item.product, this.document.pickings && picking)) {
        if (!this.canPut(item.product)) {
            return this.endOf(item.product);
        }
        const waiting = lines.filter((line) => !line.picked);
        const planned = waiting.find((line) => line.lot_name === item.lotName) || waiting[0];
        const before = lines.filter((line) => line.picked).at(-1);
        // Where a colleague or an earlier scan put its pieces is not where these go.
        return this.there || (planned || (before?.placed ? null : before))?.dest || this.document.dest;
    }

    /** What was reserved, then goods that lie loose, then those in a package, then somebody else's. */
    source(item, lines, near) {
        const isLot = (name) => !item.lotName || !name || name === item.lotName;
        const waiting = lines.filter((line) => !line.picked && isLot(line.lot_name));
        waiting.sort((one, two) => Number(two.lot_name === item.lotName) - Number(one.lot_name === item.lotName));
        const quants = (this.records.stock.get(item.product) || []).filter((quant) => near(quant) && isLot(this.records.name("lots", quant.lot)));
        const order = (quant) => (quant.owner ? 4 : 0) + (quant.package ? 2 : 0) + (quant.location === this.here ? 0 : 1);
        quants.sort((one, two) => order(one) - order(two));
        const room = (place) => this.room({ ...place, product: item.product, lot_name: item.lotName });
        const enough = (place) => room(place) >= item.base;
        const some = (place) => room(place) > 0;
        return waiting.find(enough) || quants.find((quant) => !quant.owner && enough(quant)) || waiting.find(some) || quants.find(some) || waiting[0] || quants[0];
    }

    room(piece) {
        const { there, taken } = this.stockAt(piece);
        return this.round(there - taken);
    }

    /** How many Odoo has of exactly this: the place, the lot, the package, the owner. And what was scanned of it here. */
    stockAt(piece) {
        const taken = this.linesOf(piece.product).filter((line) => line.picked && this.isAt(piece, line, line.lot_name));
        return { there: this.round(sum(this.quantsAt(piece), "qty")), taken: this.round(sum(taken, "base")) };
    }

    quantsAt(piece) {
        return (this.records.stock.get(piece.product) || []).filter((quant) => this.isAt(piece, quant, this.records.name("lots", quant.lot)));
    }

    /** A count does not tell how many there are: then this does not either. */
    isHidden(piece) {
        return this.quantsAt(piece).some((quant) => quant.hidden);
    }

    isAt(piece, other, lotName) {
        const lot = !this.isTracked(this.product(piece.product)) || (lotName || "") === (piece.lot_name || "");
        return lot && same(other, piece, ["location", "package", "owner"]);
    }

    // -- what is refused or asked ---------------------------------------------------------------

    /** What the operation type says about something that was not planned. */
    rule(name, product) {
        return this.settings.type[name];
    }

    /** Refusals: more than asked or not asked, when the operation type does not want that. */
    checkAsked(item, product) {
        if (!this.document.planned) {
            return null;
        }
        const asked = this.demand(item.product);
        if (!asked && this.document.pickings) {
            return wrong(_t("%s is not on this batch.", product.name));
        }
        if (!asked && this.rule("extra", item.product) === "refuse") {
            return wrong(this.extraText(product));
        }
        if (asked && this.rule("over", item.product) === "refuse" && this.round(this.picked(item.product) + item.base) > asked) {
            return wrong(this.overText(product, asked));
        }
        return null;
    }

    extraText(product) {
        return _t("%s is not on this transfer.", product.name);
    }

    overText(product, asked) {
        return _t("%(product)s: only %(asked)s %(unit)s asked.", { product: product.name, asked, unit: this.unit(product.uom) });
    }

    lotText(name, reserved) {
        return _t("%(lot)s is not the lot that was reserved: %(reserved)s", { lot: name, reserved: reserved.join(", ") });
    }

    /** The lots Odoo reserved, or only those not scanned yet. */
    reservedLots(product, waiting = false) {
        const lines = this.linesOf(product).filter((line) => !waiting || !line.picked);
        return [...new Set(lines.map((line) => line.lot_name).filter(Boolean))];
    }

    checkLot(item, product) {
        const reserved = this.reservedLots(product.id);
        if (this.settings.type.hide_lots) {
            return null; // the screen does not know them: the server refuses
        }
        const refuse = this.document.planned && this.takes(item.product) && this.rule("lot", item.product) === "refuse";
        if (refuse && item.lotName && reserved.length && !reserved.includes(item.lotName)) {
            return wrong(this.lotText(item.lotName, reserved));
        }
        return null;
    }

    askedReasons(item, product) {
        const id = item.product;
        if (!this.document.planned) {
            return [];
        }
        const reasons = [];
        const asked = this.demand(id);
        if (!asked) {
            reasons.push({ kind: "extra", key: `extra-${id}`, text: this.extraText(product) });
        } else if (this.round(this.picked(id) + item.base) > asked) {
            reasons.push({ kind: "over", key: `over-${id}`, text: this.overText(product, asked) });
        }
        const waiting = this.settings.type.hide_lots ? [] : this.reservedLots(id, true);
        if (this.takes(id) && item.lotName && waiting.length && !this.reservedLots(id).includes(item.lotName)) {
            reasons.push({ kind: "lot", key: `lot-${id}-${item.lotName}`, text: this.lotText(item.lotName, waiting) });
        }
        return reasons;
    }

    /** What somebody has to say yes to before this counts, each once. */
    reasons(item, piece, product) {
        const reasons = this.askedReasons(item, product);
        const { location, owner } = piece;
        if (!this.takes(item.product) || !product.storable) {
            return reasons;
        }
        const place = piece.package ? this.records.name("packages", piece.package) : this.records.name("locations", location);
        const name = [product.name, item.lotName].filter(Boolean).join(" ");
        if (owner && !this.linesOf(item.product).some((line) => line.owner === owner)) {
            const text = _t("%(product)s in %(place)s is of %(owner)s.", { product: name, place, owner: this.records.name("owners", owner) });
            reasons.push({ kind: "owner", key: `owner-${item.product}-${owner}`, text });
        }
        const { there, taken } = this.stockAt(piece);
        if (this.round(taken + item.base) > there) {
            const key = ["stock", item.product, location, piece.package, owner, item.lotName].join("-");
            const text = this.isHidden(piece)
                ? _t("Odoo has less of %(product)s in %(place)s.", { product: name, place })
                : _t("Odoo has %(there)s of %(product)s in %(place)s.", { there, product: name, place });
            reasons.push({ kind: "stock", key, text });
        }
        return reasons;
    }

    // -- a batch --------------------------------------------------------------------------------

    /** The transfers of a batch that ask for a product; first those that wait for this lot. */
    transfersFor(product, lotName) {
        const own = this.document.pickings.filter(({ id }) => this.moves.some((move) => move.product === product && move.picking === id));
        const waits = ({ id }) => this.linesOf(product, id).some((line) => !line.picked && line.lot_name === lotName);
        return lotName ? [...own.filter(waits), ...own.filter((picking) => !waits(picking))] : own;
    }

    /**
     * One scan over the transfers of a batch: to each what it still needs, the rest to the last. Pieces of a
     * box that is for two transfers are counted one by one. A single transfer takes everything.
     */
    divide(item) {
        if (!this.document.pickings) {
            return [{ qty: item.qty, uom: item.uom, picking: this.picking }];
        }
        const own = this.transfersFor(item.product, item.lotName);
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

    // -- locations -----------------------------------------------------------------------------

    scanLocation(id, byHand = false) {
        const location = this.records.locations.get(id);
        const canTake = this.takesFromStock && this.records.within(id, this.document.location);
        const canPut = this.putsInStock && this.records.within(id, this.document.dest);
        const open = this.inHand && this.recent.some((entry) => !entry.placed && this.piecesOf([entry.uid]).length);
        if (canPut && (open || !canTake)) {
            return this.scanDestination(id, byHand);
        }
        if (canTake) {
            return this.takeFrom(id, byHand);
        }
        const parent = this.takesFromStock ? this.document.location : this.document.dest;
        return wrong(_t("%(location)s is not in %(parent)s.", { location: location.name, parent: this.records.name("locations", parent) }));
    }

    /** What comes next comes from here. */
    takeFrom(id, byHand = false) {
        const refusal = byHand && refusedByHand(["source"], this.settings.type);
        if (refusal) {
            return wrong(refusal);
        }
        this.here = id;
        this.byHand = { ...this.byHand, source: Boolean(byHand) };
        this.touch();
        return ok(_t("Take from %s", this.records.name("locations", id)), { location: id });
    }

    /** What was scanned since the last location goes here; when nothing was, what comes next. */
    scanDestination(id, byHand = false) {
        const refusal = byHand && refusedByHand(["dest"], this.settings.type);
        if (refusal) {
            return wrong(refusal);
        }
        const name = this.records.name("locations", id);
        if (!this.records.within(id, this.document.dest)) {
            const parent = this.records.name("locations", this.document.dest);
            return wrong(_t("%(location)s is not in %(parent)s.", { location: name, parent }));
        }
        const open = this.recent.filter((entry) => !entry.placed && this.piecesOf([entry.uid]).length);
        if (!open.length) {
            this.there = id;
            this.byHand = { ...this.byHand, dest: Boolean(byHand) };
            this.touch();
            return ok(_t("Put in %s", name), { location: id });
        }
        const before = open.map((entry) => ({ ...entry }));
        const ops = this.commit([{ kind: "place", dest: id, of: open.map((entry) => entry.uid), before, hand: byHand ? ["dest"] : [] }]);
        open.forEach((entry) => (entry.placed = true));
        this.recent = this.recent.filter((entry) => !entry.packed || !entry.placed);
        return ok(_t("%(count)s scans put in %(name)s", { count: open.length, name }), { ops });
    }

    // -- packages ------------------------------------------------------------------------------

    scanPackage(id, name, byHand) {
        const pack = id ? this.records.packages.get(id) : null;
        const contents = pack ? this.records.contents(pack) : [];
        if (this.takesFromStock && contents.length) {
            const inside = contents.every((quant) => this.records.within(quant.location, this.document.location));
            const loose = this.inHand && this.putsInStock && this.recent.some((entry) => !entry.packed);
            if (inside && loose && !this.taken(contents)) {
                return this.askWhich(pack, contents, byHand);
            }
            if (inside && !(loose && this.taken(contents))) {
                return this.takePackage(pack, contents, byHand);
            }
        }
        return this.pack({ pack, name });
    }

    /** Products in hand and a package that is not empty: it can be the goods or the box. */
    askWhich(pack, contents, byHand) {
        const message = _t("Put the products in %s?", pack.name);
        return {
            ok: false,
            message,
            ask: [message],
            choices: [
                { label: _t("Put in %s", pack.name), answer: () => this.pack({ pack }) },
                { label: _t("Take %s", pack.name), answer: () => this.takePackage(pack, contents, byHand) },
            ],
        };
    }

    taken(contents) {
        const packages = new Set(contents.map((quant) => quant.package));
        return this.lines.some((line) => line.picked && packages.has(line.package));
    }

    /** The transfer that a whole package is for: in a batch one that still needs everything in it. */
    transferFor(totals) {
        if (!this.document.pickings) {
            return this.picking;
        }
        const fits = ({ id }) => [...totals].every(([product, qty]) => qty <= this.round(this.demand(product, id) - this.picked(product, id)));
        return this.document.pickings.find(fits)?.id;
    }

    takePackage(pack, contents, byHand = false) {
        if (this.taken(contents)) {
            return wrong(_t("%s was already scanned.", pack.name));
        }
        // What was put in it stays where it stands: it cannot go along any more.
        if (this.staysWhole && this.isFilled(pack)) {
            return wrong(_t("Products were put in %s. Undo that to move it.", pack.name));
        }
        if (contents.some((quant) => this.needsPlace(null, quant.location))) {
            return wrong(_t("Scan the location first"));
        }
        const lots = contents.some((quant) => quant.lot);
        const typed = byHand ? ["product", ...(lots ? ["lot"] : [])] : [];
        const refused = refusedByHand(typed, this.settings.type);
        if (refused) {
            return wrong(refused);
        }
        const totals = new Map();
        for (const quant of contents) {
            totals.set(quant.product, this.round((totals.get(quant.product) || 0) + quant.qty));
        }
        const reasons = [];
        for (const [id, qty] of totals) {
            const product = this.product(id);
            const lots = new Set(contents.filter((quant) => quant.product === id).map((quant) => this.records.name("lots", quant.lot)));
            for (const lotName of lots) {
                const item = { product: id, base: qty, lotName: this.isTracked(product) ? lotName : "" };
                const refusal = this.checkAsked(item, product) || this.checkLot(item, product);
                if (refusal) {
                    return refusal;
                }
                reasons.push(...this.askedReasons(item, product));
            }
        }
        const picking = this.transferFor(totals);
        if (picking === undefined) {
            return wrong(_t("%s does not fit one transfer. Scan what is in it.", pack.name));
        }
        const once = reasons.filter((reason, at) => reasons.findIndex((other) => other.key === reason.key) === at);
        const question = this.ask(once, () => this.takePackage(pack, contents, byHand));
        if (question) {
            return question;
        }
        const products = [...totals.keys()];
        const planned = this.lines.find((line) => !line.picked && contents.some((quant) => quant.package === line.package));
        const dest = this.staysWhole ? this.there || planned?.dest || this.document.dest : this.endOf(contents[0].product);
        const placed = Boolean(this.staysWhole && this.there);
        const show = contents.map((quant) => this.quantPiece(quant, { dest, picking, placed, outer: this.staysWhole && pack.id }));
        const op = { kind: "take", package: pack.id, products, dest, placed, picking, seen: Object.fromEntries(totals), yes: this.answered(once), show, here: this.here, hand: this.handOf(typed, { product: products[0], dest, placed }) };
        const ops = this.commit([op]);
        this.scanned(ops, products[0], "", { placed, packed: true, name: pack.name });
        const whom = this.forWhom(ops);
        const text = _t("%s: everything in it", pack.name);
        return ok(whom ? `${whom} · ${text}` : text, { ops, complete: true, product: products[0] });
    }

    quantPiece(quant, more) {
        return {
            product: quant.product,
            uom: this.product(quant.product).uom,
            lot_name: this.records.name("lots", quant.lot),
            location: quant.location,
            package: quant.package,
            owner: quant.owner || false,
            result: this.staysWhole && quant.package,
            qty: quant.qty,
            ...more,
        };
    }

    /**
     * Put what was scanned since the last package in one (`uids`: only those); with nothing new, everything that
     * is still loose. What goes in a package that stands somewhere goes there.
     */
    pack({ pack = null, name = "", type = false, uids } = {}) {
        name = pack ? pack.name : name;
        // A box that was planned is not chosen yet; scanning it is only about what goes in it.
        const open = this.recent.filter((entry) => !entry.packed && (!uids || uids.includes(entry.uid)) && this.piecesOf([entry.uid]).some(isLoose));
        const isPlanned = open.some((entry) => entry.boxes?.includes(pack?.id));
        const of = open.filter((entry) => !isPlanned || !entry.boxes?.length || entry.boxes.includes(pack.id)).map((entry) => entry.uid);
        const pieces = of.length ? this.piecesOf(of).filter(isLoose) : this.lines.filter((line) => line.picked && !line.result && this.canPut(line.product));
        const home = pack && this.homeOf(pack);
        const settled = Boolean(pack && this.isSettled(pack));
        if (pack?.location && !(this.putsInStock && this.records.within(pack.location, this.document.dest))) {
            return this.isElsewhere(pack, pack.location);
        }
        if (!pieces.length) {
            return wrong(_t("Scan the products first, then the package."));
        }
        if (new Set(pieces.map((piece) => piece.dest)).size > 1) {
            return wrong(_t("These go to different locations. Put them in packages per location."));
        }
        if (home && pieces.some((piece) => piece.placed && piece.dest !== home)) {
            return this.isElsewhere(pack, home);
        }
        const pickings = new Set(pieces.map((piece) => piece.picking));
        if (name && pickings.size > 1) {
            return wrong(_t("These are for different transfers. Put each in a package of its own."));
        }
        if (!name && !type && this.settings.package_types?.length) {
            return { ok: true, choose: this.settings.package_types, message: _t("Which package?") };
        }
        const op = { kind: "pack", package: pack?.id || false, name, type, home, settled };
        if (of.length) {
            op.of = of;
            op.before = this.recent.filter((entry) => of.includes(entry.uid)).map((entry) => ({ ...entry }));
        } else {
            op.loose = {};
            for (const line of pieces) {
                op.loose[line.product] = this.round((op.loose[line.product] || 0) + line.base);
            }
            op.products = Object.keys(op.loose).map(Number);
        }
        const ops = this.commit([op]);
        for (const entry of this.recent) {
            if (!of.length || of.includes(entry.uid)) {
                entry.packed = true;
                entry.placed ||= settled;
            }
        }
        this.recent = this.recent.filter((entry) => !entry.packed || !entry.placed);
        this.undoable = [];
        const text = pickings.size > 1 ? _t("Packed, one package per transfer") : _t("Packed in %s", name || _t("a new package"));
        return ok(text, { ops, complete: true });
    }

    isElsewhere(pack, location) {
        return wrong(_t("%(name)s is in %(location)s.", { name: pack.name, location: this.records.name("locations", location) }));
    }

    // -- by hand -------------------------------------------------------------------------------

    /**
     * What the number pad is for: pieces of one product, place, lot and package, and what the screen showed of
     * them. `location` is that of the row that was tapped; otherwise the location that was scanned.
     */
    target(id, location) {
        const product = this.product(id);
        const lot = id === this.current ? this.lotName : "";
        const near = (line) => (location ? line.location === location : !this.here || this.records.within(line.location, this.here));
        const lines = this.linesOf(id).filter((line) => near(line) && (!lot || line.lot_name === lot));
        const mine = lines.filter((line) => line.picked && (!this.there || line.dest === this.there));
        const line = mine.filter((other) => !other.result).at(-1) || mine.at(-1);
        const waiting = lines.filter((other) => !other.picked);
        const lotName = lot || line?.lot_name || waiting[0]?.lot_name || "";
        const picking = this.document.pickings ? this.transfersFor(id, lotName)[0]?.id : this.picking;
        const item = { product: id, uom: product.uom, qty: 1, base: 1, lotName };
        const piece = line ? { ...only(line), placed: line.placed } : { ...this.piece(item, picking, location || this.here), picking };
        piece.lot_name = lotName;
        const qty = this.round(sum(this.alike(piece), "base"));
        const waits = sum(waiting.filter((other) => !lotName || !other.lot_name || other.lot_name === lotName), "base");
        const left = Math.max(this.round(this.demand(id) - this.picked(id)), 0);
        const more = location && this.takes(id) && waits ? Math.min(waits, left) : left;
        const name = (kind, at) => this.records.name(kind, at);
        const from = [name("locations", piece.location), name("packages", piece.package), name("owners", piece.owner)];
        const isKnown = !piece.result || Number.isInteger(piece.result);
        const result = isKnown ? name("packages", piece.result) : piece.result === true ? _t("a new package") : piece.result;
        // The server made or found the package; until it answered, a scan that is in it says which.
        const like = isKnown ? undefined : [...this.now].find(([, pieces]) => pieces.some((other) => same(other, piece)))?.[0];
        const to = [piece.dest !== this.endOf(id) && name("locations", piece.dest), result];
        const route = [this.takes(id) ? from : [], to].map((names) => names.filter(Boolean).join(", "));
        return {
            product: id,
            lotName,
            piece,
            like,
            qty,
            // Of what nobody counted yet: the row was tapped, and its lot is the one Odoo planned.
            hand: qty ? [] : [this.tapped === id && "product", lotName && !lot && "lot"].filter(Boolean),
            each: (this.document.pickings || []).map(({ id: one }) => [one, this.round(sum(this.alike(piece, one), "base"))]),
            unit: this.unit(product.uom),
            asked: this.document.planned ? this.round(qty + more) : 0,
            place: route.map((names, at) => names && (at ? _t("To %s", names) : _t("From %s", names))).filter(Boolean).join(" · "),
        };
    }

    /** The scanned lines of a piece; in a batch over its transfers. */
    alike(piece, picking) {
        const names = this.document.pickings ? SAME.filter((name) => name !== "picking") : SAME;
        return this.lines.filter((line) => line.picked && same(line, piece, names) && (!picking || line.picking === picking));
    }

    setQuantity(target, qty) {
        if (target.scrap) {
            return this.scrap(target, qty);
        }
        const { product: id, lotName } = target;
        const piece = { ...target.piece, ...this.whereIs(target.piece, target.like) };
        const product = this.product(id);
        if (!this.settings.type.typing) {
            return wrong(_t("Quantities cannot be typed here."));
        }
        if (this.isTracked(product) && !lotName) {
            return wrong(_t("Scan the lot or serial number first"));
        }
        if (product.tracking === "serial" && this.isTracked(product) && qty > 1) {
            return wrong(_t("%s is a serial number: it is one piece.", lotName));
        }
        if (!target.qty && this.needsPlace(id, piece.location)) {
            return wrong(_t("Scan the location first"));
        }
        const refused = refusedByHand(target.hand, this.settings.type);
        if (refused) {
            return wrong(refused);
        }
        const more = this.round(qty - target.qty);
        if (more && target.qty && piece.package && piece.result === piece.package) {
            return this.changeWhole(target, piece, qty);
        }
        const item = { product: id, uom: product.uom, qty: more, base: more, lotName };
        let yes = [];
        if (more > 0) {
            const refusal = this.checkAsked(item, product) || this.checkLot(item, product);
            const reasons = this.reasons(item, piece, product);
            const question = refusal || this.ask(reasons, () => this.setQuantity(target, qty));
            if (question) {
                return question;
            }
            yes = this.answered(reasons);
        }
        const typed = this.divideTyped({ ...target, piece }, qty).filter((part) => part.qty !== part.base);
        const fresh = !target.qty && !piece.result;
        const parts = !fresh ? typed : typed.flatMap((part) => this.perBox({ ...part, uom: product.uom }, piece));
        const before = this.recent.map((entry) => ({ ...entry }));
        const ops = this.commit(parts.map((part) => ({ kind: "set", ...piece, ...part, yes, like: target.like, here: this.here, hand: this.handOf(target.hand, piece) })));
        this.current = id;
        this.lotName = lotName;
        this.waiting = null;
        this.undoable = [];
        this.recent = this.recent.filter((entry) => this.piecesOf([entry.uid]).length);
        const left = new Set(this.recent.map((entry) => entry.uid));
        ops.forEach((op) => (op.before = before.filter((entry) => !left.has(entry.uid))));
        for (const op of ops.filter((other) => other.qty)) {
            this.canPut(id) && this.recent.push({ uid: op.uid, placed: Boolean(op.placed), packed: Boolean(piece.result), boxes: op.box ? [op.box] : [] });
        }
        const name = [product.name, lotName].filter(Boolean).join(" ");
        const text = `${name}: ${this.picked(id)} ${this.unit(product.uom)}`;
        return ok([text, target.place, this.boxesOf(ops)].filter(Boolean).join(" · "), { ops, product: id });
    }

    /** A package goes as a whole: other than that it can only be taken off, with everything in it. */
    changeWhole({ qty: base, lotName }, piece, qty) {
        const name = this.records.name("packages", piece.package);
        if (qty) {
            return wrong(_t("%s goes as a whole. Type 0 to take it off.", name));
        }
        const uids = [...this.now].filter(([, pieces]) => pieces.some((other) => same(other, piece))).map(([uid]) => uid);
        const mine = this.piecesOf(uids).filter((other) => same(other, piece));
        const own = sum(mine.map((other) => ({ base: this.records.convert(other.qty, other.uom, this.product(other.product).uom) })), "base");
        if (this.round(own) !== base) {
            return wrong(_t("%s was scanned by somebody else.", name));
        }
        this.waiting = null;
        this.undoable.push({ uids, product: piece.product, lotName, name });
        return this.undo();
    }

    /**
     * A typed total over the transfers of a batch: to each what it needs, the rest to the last. `base` is what
     * the screen showed when the number pad was opened: the server refuses when somebody changed it since.
     */
    divideTyped(target, qty) {
        const { product, lotName, piece } = target;
        if (!this.document.pickings) {
            return [{ picking: this.picking, qty, base: target.qty }];
        }
        if (qty === target.qty) {
            return [];
        }
        const own = this.transfersFor(product, lotName);
        const shown = new Map(target.each);
        let left = qty;
        return own.map(({ id }) => {
            const now = sum(this.alike(piece, id), "base");
            const room = this.round(this.demand(product, id) - this.picked(product, id) + now);
            const part = id === own.at(-1).id ? left : Math.min(left, Math.max(room, 0));
            left = this.round(left - part);
            return { picking: id, qty: part, base: shown.get(id) || 0 };
        });
    }
}

works.add("stock.picking", Transfer);
