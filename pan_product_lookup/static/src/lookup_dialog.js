import { Component, markup, useState } from "@odoo/owl";
import { scanBarcode } from "@web/core/barcode/barcode_dialog";
import { isBarcodeScannerSupported } from "@web/core/barcode/barcode_video_scanner";
import { Dialog } from "@web/core/dialog/dialog";
import { useAutofocus, useService } from "@web/core/utils/hooks";
import { rowsOf, valuesOf } from "./rows";

/** Scan or type a barcode, see what was found, choose what to take. Writes nothing itself. */
export class LookupDialog extends Component {
    static template = "pan_product_lookup.LookupDialog";
    static components = { Dialog };
    static props = {
        close: Function,
        // The product as the form shows it, see rowsOf().
        now: Object,
        productId: { type: [Number, Boolean], optional: true },
        apply: Function,
    };

    setup() {
        this.orm = useService("orm");
        this.input = useAutofocus({ refName: "barcode", mobile: true });
        this.hasCamera = isBarcodeScannerSupported();
        this.state = useState({ barcode: this.props.now.barcode || "", busy: false, answer: null, rows: [] });
        if (this.state.barcode) {
            this.lookUp();
        }
    }

    async lookUp() {
        const barcode = this.state.barcode.trim();
        // A scan during a request would ask, and pay, twice.
        if (!barcode || this.state.busy) {
            return;
        }
        Object.assign(this.state, { busy: true, answer: null, rows: [] });
        try {
            const args = [barcode, this.props.productId || false];
            const answer = await this.orm.call("product.template", "pan_lookup_barcode", args);
            const html = answer.values?.description;
            if (html) {
                // Made by the server from text only.
                answer.values.description = markup(html);
            }
            this.state.answer = answer;
            this.state.rows = rowsOf(answer, this.props.now);
        } finally {
            this.state.busy = false;
        }
        // The next scan replaces this one.
        this.input.el?.select();
    }

    onKeydown(ev) {
        // A scanner ends with Enter or Tab.
        if (ev.key === "Enter" || (ev.key === "Tab" && !ev.shiftKey && !this.state.answer && this.state.barcode)) {
            ev.preventDefault();
            ev.stopPropagation();
            this.lookUp();
        }
    }

    async onCamera() {
        const barcode = await scanBarcode(this.env).catch(() => false);
        if (barcode) {
            this.state.barcode = barcode;
            await this.lookUp();
        }
    }

    get alert() {
        return this.state.answer.state === "none" || this.state.answer.state === "internal" ? "info" : "warning";
    }

    get productUrl() {
        return `/odoo/product.template/${this.state.answer.product.product_tmpl_id}`;
    }

    get canApply() {
        return !this.state.busy && this.state.rows.some((row) => row.take);
    }

    async onApply() {
        await this.props.apply(valuesOf(this.state.answer, this.state.rows));
        this.props.close();
    }
}
