import { Component, onMounted, onWillStart, onWillUnmount, useRef, useState } from "@odoo/owl";
import { barcodeService } from "@barcodes/barcode_service";
import { browser } from "@web/core/browser/browser";
import { _t } from "@web/core/l10n/translation";
import { ConnectionAbortedError, ConnectionLostError } from "@web/core/network/rpc";
import { knownLocations, knownLots, knownProducts, sidesOf } from "../core/hand";
import { Keys } from "../core/keys";
import { callServer } from "./barcode_service";

const CALM = 250; // somebody is still typing
const PATIENCE = 8000;
const isLost = (error) => error instanceof ConnectionLostError || error instanceof ConnectionAbortedError;

/**
 * A field to type in. Odoo gives no barcode for keys that go to a field, so a scan is recognized here: it is
 * taken out of the field and handed over, and what somebody typed stays.
 */
export class TextField extends Component {
    static template = "pan_barcode.TextField";
    static props = { label: String, onInput: { type: Function, optional: true }, onEnter: Function, onScan: Function };
    static defaultProps = { onInput: () => {} };

    setup() {
        this.input = useRef("input");
        this.keys = new Keys();
        this.value = "";
        onMounted(() => this.input.el.focus());
        onWillUnmount(() => browser.clearTimeout(this.timer));
    }

    onKeydown(ev) {
        if (ev.key === "Enter" || ev.key === "Tab") {
            const scan = this.keys.end(ev.timeStamp);
            if (scan) {
                ev.preventDefault();
                ev.stopPropagation();
                return this.handOver(scan);
            }
            if (ev.key === "Enter" && !ev.isComposing) {
                ev.preventDefault();
                this.props.onEnter(this.input.el.value);
            }
            return;
        }
        if (ev.repeat || ev.metaKey) {
            return this.keys.forget();
        }
        if (ev.key?.length === 1 || ["Control", "Alt"].includes(ev.key)) {
            this.add(ev.key, ev.timeStamp);
            this.isNamed = ev.key.length === 1;
        } else if (ev.key && !["Shift", "Unidentified", "Process"].includes(ev.key)) {
            this.keys.forget();
        }
    }

    /** On a phone the keys have no name: the text that came in says it. */
    onInput(ev) {
        if (!this.isNamed && ev.data) {
            this.add(ev.data, ev.timeStamp);
        }
        this.isNamed = false;
        this.value = this.input.el.value;
        this.props.onInput(this.value);
    }

    add(text, at) {
        this.keys.add(text, at, this.value);
        browser.clearTimeout(this.timer);
        // A scanner that sends no Enter.
        this.timer = browser.setTimeout(() => {
            const scan = this.keys.pause();
            scan && this.handOver(scan);
        }, barcodeService.maxTimeBetweenKeysInMs);
    }

    handOver({ code, before }) {
        browser.clearTimeout(this.timer);
        this.value = this.input.el.value = before;
        // The next scan can come before this field is gone: half of it would end up here.
        this.input.el.blur();
        this.props.onInput(before);
        this.props.onScan(barcodeService.cleanBarcode(code));
    }
}

/** A barcode that cannot be read: typed, and then the same as scanned. */
export class EnterCode extends Component {
    static template = "pan_barcode.EnterCode";
    static components = { TextField };
    static props = { onCode: Function, onScan: Function, close: Function };

    setup() {
        this.state = useState({ text: "" });
    }

    done() {
        const code = this.state.text.trim();
        code && this.props.onCode(code);
    }
}

/**
 * A list to search and choose from. `known(text)` is what the device has, at once and without a connection;
 * `search(text)` asks the server.
 */
export class Finder extends Component {
    static template = "pan_barcode.Finder";
    static components = { TextField };
    static props = {
        title: String,
        label: String,
        known: Function,
        search: Function,
        onPick: Function,
        onNew: { type: Function, optional: true },
        onScan: Function,
        close: Function,
        slots: { type: Object, optional: true },
    };

    setup() {
        this.state = useState({ text: "", items: [], busy: false, problem: "", shown: null });
        this.turn = 0;
        onWillStart(() => {
            this.look("");
        });
        onWillUnmount(() => {
            this.turn++;
            browser.clearTimeout(this.timer);
        });
    }

    onInput(text) {
        this.state.text = text;
        this.state.items = this.props.known(text.trim());
        browser.clearTimeout(this.timer);
        this.timer = browser.setTimeout(() => this.look(text.trim()), CALM);
    }

    async look(text) {
        const turn = ++this.turn;
        const { state } = this;
        state.items = this.props.known(text);
        Object.assign(state, { busy: true, problem: "" });
        let [items, problem] = [null, ""];
        try {
            items = await this.props.search(text);
        } catch (error) {
            problem = isLost(error) ? _t("Not connected.") : error.data?.message || error.message;
        }
        // An answer that comes late is about another text.
        if (turn === this.turn) {
            Object.assign(state, { busy: false, problem, shown: text, items: items || state.items });
        }
    }

    /** Enter takes the only one there is, when that is about what was typed. */
    enter(text) {
        const { state, props } = this;
        if (state.shown === text.trim() && state.items.length === 1 && text.trim()) {
            props.onPick(state.items[0]);
        }
    }

    get newName() {
        const text = this.state.text.trim();
        return this.props.onNew && text && !this.state.items.some((item) => item.name === text) ? text : "";
    }
}

/** A product for a barcode that nobody knows. */
export class CreateProduct extends Component {
    static template = "pan_barcode.CreateProduct";
    static components = { TextField };
    static props = { code: String, creates: Object, problem: String, create: Function, onScan: Function, close: Function };

    setup() {
        this.state = useState({ name: "", uom: this.props.creates.uom, storable: true, busy: false, problem: "" });
    }

    async done() {
        const { state, props } = this;
        const name = state.name.trim();
        if (!name || state.busy) {
            return;
        }
        Object.assign(state, { busy: true, problem: "" });
        try {
            state.problem = (await props.create({ name, barcode: props.code, uom: Number(state.uom), storable: state.storable })) || "";
        } catch (error) {
            state.problem = isLost(error) ? _t("Not connected. Try again.") : error.data?.message || error.message;
        } finally {
            state.busy = false;
        }
    }
}

/** What is entered by hand on a document. It ends as a scan of the same thing. */
export class ByHand extends Component {
    static template = "pan_barcode.ByHand";
    static components = { CreateProduct, EnterCode, Finder };
    static props = { hand: Object, work: Object, message: Object, onScan: Function, onEnter: Function, onProduct: Function, close: Function };

    setup() {
        const { hand, work } = this.props;
        this.sides = sidesOf(work);
        this.product = work.waiting?.product; // the one that needs a lot
        const open = work.inHand && work.recent?.some((entry) => !entry.placed);
        const side = this.sides.find(({ name }) => name === (open ? "dest" : "source")) || this.sides[0];
        this.state = useState({ side: side?.name });
        this.heard = hand.kind === "create" ? this.props.message.count : 0;
    }

    get side() {
        return this.sides.find(({ name }) => name === this.state.side);
    }

    /** An alarm that came while this is open: it would be behind it. */
    get problem() {
        const { type, text, count } = this.props.message;
        return type === "wrong" && count > this.heard ? text : "";
    }

    typed(code) {
        this.props.close();
        this.props.onScan(code, true);
    }

    async ask(method, ...args) {
        const { model, id } = this.props.work.document;
        const answer = await callServer(method, [model, id, ...args], PATIENCE);
        if (answer.refused) {
            throw new Error(answer.message);
        }
        if (answer.records) {
            this.props.work.records.add(answer);
        }
        return answer;
    }

    // -- products --------------------------------------------------------------------------------

    knownProducts(text) {
        return knownProducts(this.props.work, text).map((product) => this.productItem(product));
    }

    productItem({ id, name, code, barcode }) {
        return { id, name, detail: [code, barcode].filter(Boolean).join(" · ") };
    }

    async searchProducts(text) {
        const { products } = await this.ask("search_products", text);
        return products.map((product) => this.productItem(product));
    }

    /** With its lots, packages and stock, as after a scan. Without a connection only one that is known already. */
    async pickProduct({ id }) {
        const { work } = this.props;
        if (!work.product(id)) {
            await this.ask("product_records", id);
        }
        this.props.onProduct(id);
    }

    // -- locations -------------------------------------------------------------------------------

    locationItem(id) {
        const { name, barcode } = this.props.work.records.locations.get(id);
        return { id, name, detail: barcode && barcode !== name ? barcode : "" };
    }

    knownLocations(text) {
        return knownLocations(this.props.work, this.side.parent, text).map((place) => this.locationItem(place.id));
    }

    async searchLocations(text) {
        const { locations } = await this.ask("search_locations", this.side.name, text);
        return locations.map((id) => this.locationItem(id));
    }

    pickLocation({ id }) {
        this.props.onEnter({ [this.side.name === "source" ? "location" : "dest"]: id, chosen: true });
    }

    // -- lots ------------------------------------------------------------------------------------

    lotItems(lots) {
        const { work } = this.props;
        const unit = work.unit(work.product(this.product).uom);
        // What Odoo reserved comes first.
        const reserved = work.reservedLots?.(this.product, true) || [];
        const items = lots.map(({ id, name, qty }) => ({ id, name, detail: "", qty: qty ? `${qty} ${unit}` : "", first: reserved.includes(name) }));
        return items.sort((one, two) => Number(two.first) - Number(one.first));
    }

    knownLots(text) {
        return this.lotItems(knownLots(this.props.work, this.product, text));
    }

    async searchLots(text) {
        const { lots } = await this.ask("search_lots", this.product, this.props.work.here || false, text);
        return this.lotItems(lots);
    }

    get newLot() {
        return this.props.work.createsLots(this.product) ? (name) => this.typed(name) : undefined;
    }

    pickLot({ name }) {
        this.props.onEnter({ lotName: name, hand: ["lot"] });
    }

    // -- a new product ---------------------------------------------------------------------------

    /** What is wrong with it, or nothing: then the code is scanned once more, and it is known now. */
    async create(values) {
        const { hand } = this.props;
        try {
            await this.ask("create_product", values);
        } catch (error) {
            if (isLost(error)) {
                throw error;
            }
            return error.data?.message || error.message;
        }
        this.props.close();
        this.props.onScan(hand.code, hand.typed);
    }
}
