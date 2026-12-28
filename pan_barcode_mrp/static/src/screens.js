import { _t } from "@web/core/l10n/translation";
import { patch } from "@web/core/utils/patch";
import { callServer } from "@pan_barcode/app/barcode_service";
import { Home } from "@pan_barcode/app/home";
import { Numpad } from "@pan_barcode/app/numpad";
import { Transfers } from "@pan_barcode/app/transfers";
import { WorkScreen } from "@pan_barcode/app/work_screen";
import { COMMANDS } from "@pan_barcode/core/meaning";
import { newUid } from "@pan_barcode/core/work";
import { ORDER } from "./order";

patch(WorkScreen.prototype, {
    get making() {
        return this.props.model === ORDER;
    },

    /** The next lot or serial number of Odoo, as if it was scanned. */
    newNumber() {
        return this.enqueue(async () => {
            const product = !this.closed && !this.state.question && !this.state.keypad && this.work.numbered;
            // With what was scanned before it: Odoo counts on from the last one it knows.
            if (!product || !(await this.booked())) {
                return;
            }
            await this.call("next_lot", [this.props.model, this.props.id, product], ({ name }) => {
                // The number is Odoo's own; the product can be one that somebody tapped.
                const { tapped, waiting } = this.work;
                const hand = tapped === product ? ["product"] : [];
                // A product that waits for its lot has its quantity already.
                this.show(this.work.scan(waiting?.product === product ? { lotName: name } : { product, lotName: name, hand }));
            });
        });
    },
});

Home.components = { ...Home.components, Numpad };
Transfers.components = { ...Transfers.components, Numpad };

patch(Home.prototype, {
    setup() {
        super.setup();
        this.state.make = null; // the product of a new order, while its quantity is asked
        this.state.choosing = false; // the operation type of a new order, while its product is scanned
    },

    get lists() {
        const { transfers } = this.state.found;
        const orders = transfers.filter((card) => card.model === ORDER);
        const others = super.lists.map((list) => ({ ...list, cards: list.cards.filter((card) => card.model !== ORDER) }));
        return [{ title: _t("Manufacturing Orders"), cards: orders }, ...others];
    },

    askHowMany(product) {
        this.state.choosing = false;
        // A number of its own: asked again after a lost answer it is the same order.
        this.state.make = { ...product, uid: newUid() };
        this.say("", _t("How many to make?"));
    },

    async onScan(code) {
        if (this.state.make) {
            return this.say("wrong", _t("Not counted. Finish the quantity first."));
        }
        if (!this.state.choosing || this.state.busy || COMMANDS[code.trim()]) {
            return super.onScan(code);
        }
        const type = this.state.choosing;
        this.state.busy = true;
        try {
            const product = await callServer("product_to_make", [this.codes(code.trim()), type]);
            return product.refused ? this.say("wrong", product.message) : this.askHowMany({ ...product, type });
        } catch (error) {
            this.say("wrong", error.data?.message || _t("Not connected. Scan again."));
        } finally {
            this.state.busy = false;
        }
    },

    openNew(type) {
        if (type.code !== "mrp_operation") {
            return super.openNew(type);
        }
        this.state.found = null;
        this.state.choosing = type.id;
        this.say("more", _t("Scan the product to make"));
    },

    reset() {
        this.state.choosing = false;
        return super.reset();
    },

    async makeOrder(qty) {
        const make = this.state.make;
        if (!make || this.state.busy) {
            return;
        }
        this.state.make = null;
        this.state.busy = true;
        try {
            const answer = await callServer("new_order", [make.id, qty, make.type || this.props.typeId || false, make.uid]);
            if (answer.refused) {
                return this.say("wrong", answer.message);
            }
            return this.openWork(answer);
        } catch (error) {
            // The order can be there: the number pad stays, with the same number.
            this.state.make = { ...make, qty };
            this.say("wrong", error.data?.message || _t("Not connected. Try again."));
        } finally {
            this.state.busy = false;
        }
    },
});

patch(Transfers.prototype, {
    get makes() {
        return this.state.data?.types.find((type) => type.id === this.props.typeId)?.code === "mrp_operation";
    },

    async load() {
        await super.load();
        if (this.makes) {
            this.state.message.text = _t("Scan a manufacturing order");
        }
    },

    async create() {
        if (!this.makes) {
            return super.create();
        }
        return this.openNew({ id: this.props.typeId, code: "mrp_operation" });
    },

    back() {
        if (this.state.choosing) {
            this.state.choosing = false;
            return this.say("", _t("Scan a manufacturing order"));
        }
        return super.back();
    },
});
