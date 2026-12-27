import { Component, useState } from "@odoo/owl";

/** The instructions of a document: one line, and all of it when somebody taps it. */
export class Notes extends Component {
    static template = "pan_barcode.Notes";
    static props = { notes: Array };

    setup() {
        this.state = useState({ open: false });
    }
}
