import { _t } from "@web/core/l10n/translation";
import { refusedByHand } from "./hand";
import { Lines } from "./lines";
import { ok, wrong } from "./work";

const PLACES = 8; // as many as fit on a phone; a location that is scanned first gives the others

/**
 * Goods that are broken. The next product is not for the document: somebody says how many of it, from where, and
 * yes, because it cannot be undone. On an open document it is about goods that were not taken yet, on one that is
 * done about where they went. The server has the same rules.
 */
export class Scraps extends Lines {
    constructor(payload) {
        super(payload);
        this.scrapping = null; // {here, pack, byHand}: the location or package to scrap from
    }

    /** What the buttons say, and what to scan. */
    get scrapLabels() {
        return { button: _t("Scrap"), scan: _t("Scan the product to scrap") };
    }

    /** Whether there is something to scrap from once this is validated. */
    get scrapsAfter() {
        return this.isStock(this.document.dest);
    }

    get canScrap() {
        return this.document.open ? this.takesFromStock : this.document.state === "done" && this.scrapsAfter;
    }

    get scraps() {
        return Boolean(this.scrapping || this.waiting?.scrap);
    }

    startScrap() {
        if (!this.canScrap) {
            return wrong(this.document.open ? _t("Validate the transfer first") : _t("There is nothing to scrap"));
        }
        this.scrapping = {};
        this.waiting = null;
        this.touch();
        return ok(this.scrapLabels.scan, { hold: true });
    }

    stopScrap() {
        this.scrapping = null;
        if (this.waiting?.scrap) {
            this.waiting = null;
        }
    }

    undo() {
        if (this.scraps) {
            this.stopScrap();
            this.touch();
            return ok(_t("Undone"));
        }
        return super.undo();
    }

    /** A location or package, scanned before the product. */
    scrapFrom({ location, package: pack, typed, chosen }) {
        const byHand = Boolean(typed || chosen);
        const refused = byHand && refusedByHand(["source"], this.settings.type);
        if (refused) {
            return wrong(refused);
        }
        const inside = this.document.open ? this.document.location : this.document.dest;
        const place = pack ? this.records.packages.get(pack).location : location;
        const name = this.records.name(pack ? "packages" : "locations", pack || location);
        if (!this.records.within(place, inside)) {
            return wrong(_t("%(name)s is not in %(location)s.", { name, location: this.records.name("locations", inside) }));
        }
        const from = pack ? { pack, byHand } : { here: location, byHand };
        if (this.waiting?.scrap) {
            this.waiting.scrap = from;
        }
        this.scrapping = from;
        this.touch();
        return ok(`${_t("From %s", name)} · ${this.scrapLabels.scan}`, { hold: true });
    }

    checkScrap(product) {
        return this.isOnDocument(product.id) ? null : wrong(this.extraText(product));
    }

    scrapItem(scan) {
        // The lot in hand is of what was scanned, not of what is broken.
        this.lotName = "";
        const from = this.scrapping || this.waiting?.scrap || {};
        const item = this.complete(scan);
        if (item.hold) {
            this.waiting.scrap = from;
            return item;
        }
        if ("ok" in item) {
            return item;
        }
        const product = this.product(item.product);
        const refusal = this.checkScrap(product);
        if (refusal) {
            return refusal;
        }
        if (this.document.open && !from.here && !from.pack && this.needsPlace(item.product)) {
            return wrong(_t("Scan the location first"));
        }
        const places = this.scrapPlaces(item, from);
        const name = [product.name, item.lotName].filter(Boolean).join(" ");
        if (!places.length) {
            return wrong(_t("%s: there is nothing to scrap.", name));
        }
        if (places.length === 1) {
            return this.scrapTarget(item, places[0], from);
        }
        const choices = places.slice(0, PLACES).map((piece) => ({
            label: this.isHidden(piece) ? this.placeOf(piece) : `${this.placeOf(piece)}: ${this.scrapRoom(piece)} ${this.unit(product.uom)}`,
            answer: () => this.scrapTarget(item, piece, from),
        }));
        return { ok: false, message: _t("Where is %s?", name), choices };
    }

    /** Where there is some of it, the places on the document first. */
    scrapPlaces(item, { here = this.document.open && this.here, pack }) {
        const { product: id, lotName } = item;
        const product = this.product(id);
        const blank = { product: id, lot_name: lotName, package: false, owner: false };
        const inside = this.document.open ? this.document.location : this.document.dest;
        if (!product.storable) {
            return [{ ...blank, location: here || inside }];
        }
        const quants = pack ? this.records.contents(this.records.packages.get(pack)) : this.records.stock.get(id) || [];
        const pieces = new Map();
        for (const quant of quants) {
            const near = quant.product === id && this.records.within(quant.location, here || inside);
            if (near && (!lotName || this.records.name("lots", quant.lot) === lotName)) {
                const { location, package: box, owner } = quant;
                pieces.set(`${location}-${box}-${owner}`, { ...blank, location, package: box || false, owner: owner || false });
            }
        }
        const end = this.document.open ? "location" : "dest";
        const own = new Set(this.linesOf(id).map((line) => line[end]));
        const rank = (piece) => (own.has(piece.location) ? 0 : 1);
        return [...pieces.values()].filter((piece) => this.scrapRoom(piece) > 0).sort((one, two) => rank(one) - rank(two));
    }

    placeOf({ location, package: pack, owner }) {
        const names = [this.records.name("locations", location), this.records.name("packages", pack), this.records.name("owners", owner)];
        return names.filter(Boolean).join(", ");
    }

    /** What was scanned for an open document is not there any more. */
    scrapRoom(piece) {
        const { there, taken } = this.stockAt(piece);
        return Math.max(this.round(there - (this.document.open ? taken : 0)), 0);
    }

    /** A count does not tell how many there are: then this does not either. */
    isHidden(piece) {
        return this.quantsAt(piece).some((quant) => quant.hidden);
    }

    tooMany({ name, unit, place, piece }, qty) {
        if (this.isHidden(piece)) {
            return _t("%(name)s: not that many to scrap. %(place)s", { name, place });
        }
        return _t("%(name)s: only %(qty)s %(unit)s to scrap. %(place)s", { name, qty, unit, place });
    }

    scrapTarget(item, piece, from) {
        const product = this.product(item.product);
        const title = [product.name, item.lotName].filter(Boolean).join(" ");
        const place = _t("From %s", this.placeOf(piece));
        const here = from.pack ? piece.location : from.here || this.here;
        const source = from.here || from.pack ? (from.byHand ? ["source"] : []) : this.handOf([], piece);
        const target = { scrap: true, item, here, source, piece, title, name: _t("Scrap %s", title), place, unit: this.unit(product.uom), qty: item.base, asked: 0, product: item.product };
        this.stopScrap();
        this.waiting = null;
        this.current = item.product;
        this.touch();
        if (product.tracking === "serial" || this.settings.type.typing === false) {
            return this.scrap(target, product.tracking === "serial" ? 1 : item.base);
        }
        return ok(_t("How many to scrap?"), { hold: true, keypad: target });
    }

    /** It cannot be undone: so it is asked, each time. */
    scrap({ item, here, source, piece, title: name, place, unit }, qty) {
        const product = this.product(piece.product);
        if (!(qty > 0)) {
            return wrong(_t("A quantity of 0 was not booked."));
        }
        const room = this.scrapRoom(piece);
        if (product.storable && qty > room) {
            return wrong(this.tooMany({ name, unit, place, piece }, room));
        }
        const text = `${name}: ${qty} ${unit}`;
        const hand = [...item.hand, ...(qty === item.base ? [] : ["quantity"]), ...source];
        const answer = () => {
            const ops = this.commit([{ kind: "scrap", ...piece, qty, uom: product.uom, here, hand }]);
            return ok(_t("Scrapped: %s", text), { ops, product: product.id });
        };
        return { ok: false, message: _t("Scrap %s?", text), ask: [text], choices: [{ label: _t("Scrap"), answer }] };
    }

    apply(op, products) {
        if (op.kind !== "scrap") {
            return super.apply(op, products);
        }
        this.knows(op) && this.now.set(op.uid, []);
    }
}
