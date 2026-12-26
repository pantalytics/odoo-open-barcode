import { Component, onWillUnmount, useState } from "@odoo/owl";
import { useService } from "@web/core/utils/hooks";

export class TransferCard extends Component {
    static template = "pan_barcode.TransferCard";
    static props = { transfer: Object, onClick: Function };
}

/** The big line that says what the last scan did. */
export class Message extends Component {
    static template = "pan_barcode.Message";
    static props = { message: Object, waiting: { type: Number, optional: true } };
}

/** Scans that wait for the network, and scans that were refused. */
export class QueueStatus extends Component {
    static template = "pan_barcode.QueueStatus";
    static props = {};

    setup() {
        this.barcode = useService("pan_barcode");
        this.state = useState(this.read());
        const update = () => Object.assign(this.state, this.read());
        this.barcode.bus.addEventListener("queue", update);
        onWillUnmount(() => this.barcode.bus.removeEventListener("queue", update));
    }

    read() {
        const { offline, error, entries, problems } = this.barcode.queue;
        return { offline, error, waiting: entries.length, problems: [...problems] };
    }
}
