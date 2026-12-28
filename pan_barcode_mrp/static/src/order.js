import { _t } from "@web/core/l10n/translation";
import { Transfer } from "@pan_barcode/core/transfer";
import { works, wrong } from "@pan_barcode/core/work";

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

    get scrapLabels() {
        return { button: _t("Scrap a Component"), scan: _t("Scan the component to scrap") };
    }

    get canScrap() {
        return this.document.open;
    }

    get scrapsAfter() {
        return false;
    }

    checkScrap(product) {
        if (this.isMade(product.id)) {
            return wrong(_t("Validate first. Then scrap %s in Inventory.", product.name));
        }
        return super.checkScrap(product);
    }
}

works.add(ORDER, Order);
