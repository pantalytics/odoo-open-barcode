import { _t } from "@web/core/l10n/translation";
import { Transfer } from "@pan_barcode/core/transfer";
import { ok, works, wrong } from "@pan_barcode/core/work";

export const ORDER = "mrp.production";

/** A manufacturing order while it is scanned: components go in, the finished product and by-products come out. */
export class Order extends Transfer {
    get labels() {
        return {
            form: _t("Open in Manufacturing"),
            cancel: _t("Cancel the Order"),
            next: _t("Next Manufacturing Orders"),
            again: _t("This is done. Scan the next order."),
        };
    }

    // -- the two sides --------------------------------------------------------------------------

    isMade(product) {
        return this.document.made.includes(product);
    }

    takes(product) {
        return !this.isMade(product);
    }

    canPut(product) {
        return this.isMade(product);
    }

    startOf(product) {
        return this.isMade(product) ? this.document.production : this.document.location;
    }

    endOf(product) {
        return this.isMade(product) ? this.document.dest : this.document.production;
    }

    get parts() {
        return [_t("Components"), _t("Finished Product"), _t("By-Products")];
    }

    partOf(product) {
        return this.parts[!this.isMade(product) ? 0 : product === this.document.product ? 1 : 2];
    }

    /** A location after a component is where the next one comes from. */
    get inHand() {
        return this.isMade(this.current);
    }

    /** A package of components is used up. */
    get staysWhole() {
        return false;
    }

    // -- lots -----------------------------------------------------------------------------------

    createsLots(product) {
        return this.isMade(product) ? super.createsLots(product) : this.settings.type.create_component_lots;
    }

    /** An order makes one lot: the one that was scanned, or that the office gave it. */
    knownLot(product) {
        if (product !== this.document.product || this.product(product).tracking !== "lot") {
            return "";
        }
        return this.linesOf(product).find((line) => line.picked && line.lot_name)?.lot_name || this.document.lots[0] || "";
    }

    checkLot(item, product) {
        const own = this.knownLot(item.product);
        if (own && item.lotName !== own) {
            return wrong(_t("%(order)s makes lot %(lot)s.", { order: this.document.name, lot: own }));
        }
        return super.checkLot(item, product);
    }

    /** The product that a new number is for now: the one that waits for it, or the next piece with a serial number. */
    get numbered() {
        const product = this.document.open && this.product(this.current);
        if (!product || !this.isMade(product.id) || !this.isTracked(product) || !this.createsLots(product.id)) {
            return false;
        }
        return this.waiting || product.tracking === "serial" ? product.id : false;
    }

    // -- what is refused or asked ----------------------------------------------------------------

    rule(name, product) {
        const blocked = this.document.consumption === "strict" && !this.isMade(product);
        return blocked && name !== "lot" ? "refuse" : super.rule(name, product);
    }

    extraText(product) {
        return _t("%(product)s is not on %(order)s.", { product: product.name, order: this.document.name });
    }

    checkAsked(item, product) {
        if (this.isMade(item.product) && this.document.used.includes(item.product)) {
            return wrong(_t("%s goes in and comes out. Do this one in Manufacturing.", product.name));
        }
        return super.checkAsked(item, product);
    }

    question({ ask, missing, nothing, strict }) {
        const lines = missing.map((item) => (ask === "more" ? `${item.name}: ${item.qty} / ${item.expected} ${item.uom}` : `${item.name}: ${item.qty} ${item.uom}`));
        if (ask === "make") {
            const title = nothing ? _t("Nothing was scanned. Take everything as planned?") : _t("The finished product was not scanned");
            return { title, lines, choices: [[nothing ? _t("Take Everything") : _t("All Made"), { all: true }]] };
        }
        if (ask === "more") {
            return { title: _t("More used than the bill of materials says"), lines, choices: [[_t("Validate Anyway"), { more: true }]] };
        }
        const choices = [[_t("As Planned"), { components: true }]];
        if (!strict) {
            choices.push([_t("Only What Was Scanned"), { components: false }]);
        }
        return { title: _t("Not everything was scanned"), lines, choices };
    }

    // -- packages ---------------------------------------------------------------------------------

    /** With finished goods in it already it is their box. */
    askWhich(pack, contents, byHand) {
        return contents.some((quant) => this.isMade(quant.product)) ? this.pack({ pack }) : super.askWhich(pack, contents, byHand);
    }

    takePackage(pack, contents, byHand) {
        if (contents.some((quant) => this.isMade(quant.product))) {
            return wrong(_t("%s is not a component.", pack.name));
        }
        return super.takePackage(pack, contents, byHand);
    }

    // -- scrap ------------------------------------------------------------------------------------

    /** The next component is not for the product: it is broken. */
    startScrap() {
        this.scrapping = true;
        this.waiting = null;
        return ok(_t("Scan the component to scrap"), { hold: true });
    }

    get scraps() {
        return Boolean(this.scrapping || this.waiting?.scrap);
    }

    stopScrap() {
        this.scrapping = false;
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

    scanMany(scan) {
        return this.scraps ? wrong(_t("Scan the component to scrap")) : super.scanMany(scan);
    }

    item(scan) {
        return this.scraps ? this.scrapItem(scan) : super.item(scan);
    }

    scrapItem(scan) {
        // The lot in hand is of what was scanned, not of what is broken.
        this.lotName = "";
        const item = this.complete(scan);
        if (item.hold) {
            this.waiting.scrap = true;
            return item;
        }
        if ("ok" in item) {
            return item;
        }
        const product = this.product(item.product);
        if (this.isMade(item.product)) {
            return wrong(_t("Validate first. Then scrap %s in Inventory.", product.name));
        }
        if (!this.isOnDocument(item.product)) {
            return wrong(this.extraText(product));
        }
        if (this.needsPlace(item.product)) {
            return wrong(_t("Scan the location first"));
        }
        const piece = this.piece(item, this.picking);
        const name = [product.name, item.lotName].filter(Boolean).join(" ");
        const target = { scrap: true, item, piece, title: name, name: _t("Scrap %s", name), place: "", unit: this.unit(product.uom), qty: item.base, asked: 0, product: item.product };
        const { location, package: pack } = piece;
        target.place = _t("From %s", [this.records.name("locations", location), this.records.name("packages", pack)].filter(Boolean).join(", "));
        this.stopScrap();
        this.waiting = null;
        this.current = item.product;
        this.touch();
        const message = _t("How many to scrap?");
        const typing = this.settings.type.typing && product.tracking !== "serial";
        return !typing ? this.scrap(target, item.base) : ok(message, { hold: true, keypad: target });
    }

    setQuantity(target, qty) {
        return target.scrap ? this.scrap(target, qty) : super.setQuantity(target, qty);
    }

    /** It cannot be undone: so it is asked, each time. */
    scrap({ item, piece, title: name, place, unit }, qty) {
        const product = this.product(item.product);
        if (!(qty > 0)) {
            return wrong(_t("A quantity of 0 was not booked."));
        }
        const { there, taken } = this.stockAt(piece);
        if (product.storable && qty > this.round(there - taken)) {
            return wrong(_t("%(name)s: only %(qty)s %(unit)s to scrap. %(place)s", { name, qty: Math.max(this.round(there - taken), 0), unit, place }));
        }
        const text = `${name}: ${qty} ${unit}`;
        const hand = this.handOf(qty === item.base ? item.hand : [...item.hand, "quantity"], piece);
        const answer = () => {
            const { owner, location, package: pack } = piece;
            const ops = this.commit([{ kind: "scrap", product: item.product, lot_name: item.lotName, qty, uom: product.uom, location, package: pack, owner, here: this.here, hand }]);
            return ok(_t("Scrapped: %s", text), { ops, product: item.product });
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

works.add(ORDER, Order);
