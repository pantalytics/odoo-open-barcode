import { Component, useState } from "@odoo/owl";

/** Typing a quantity with big keys. Not an input: a scan would end up in it. */
export class Numpad extends Component {
    static template = "pan_barcode.Numpad";
    static props = {
        name: String,
        place: String,
        unit: String,
        qty: Number,
        asked: Number,
        packs: { type: Array, optional: true },
        adds: { type: Boolean, optional: true }, // `qty` is a proposal, not what was counted
        onDone: Function,
        close: Function,
    };
    keys = ["7", "8", "9", "4", "5", "6", "1", "2", "3", ".", "0", "⌫"];

    setup() {
        this.state = useState({ text: String(this.props.qty), fresh: true });
    }

    press(key) {
        let text = this.state.fresh && key !== "⌫" ? "" : this.state.text;
        if (key === "⌫") {
            text = text.slice(0, -1);
        } else if (key !== "." || !text.includes(".")) {
            text = (key === "." && !text ? "0" : text === "0" && key !== "." ? "" : text) + key;
        }
        this.state.text = text.slice(0, 9);
        this.state.fresh = false;
    }

    step(by) {
        this.state.text = String(Math.max(0, Number((this.value + by).toFixed(6))));
        this.state.fresh = false;
    }

    /** A box: on top of what was counted or typed. */
    addPack(qty) {
        const now = this.props.adds && this.state.fresh ? 0 : this.value;
        this.state.text = String(Number((now + qty).toFixed(6)));
        this.state.fresh = false;
    }

    fill() {
        this.state.text = String(this.props.asked);
        this.state.fresh = false;
    }

    get value() {
        return Number(this.state.text) || 0;
    }

    done() {
        this.props.onDone(this.value);
    }
}
