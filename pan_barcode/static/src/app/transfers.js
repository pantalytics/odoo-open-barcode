import { onWillStart } from "@odoo/owl";
import { _t } from "@web/core/l10n/translation";
import { callServer } from "./barcode_service";
import { Home } from "./home";

/** What waits for one operation type. Scanning works as on the first screen. */
export class Transfers extends Home {
    static template = "pan_barcode.Transfers";
    static props = { typeId: Number };

    setup() {
        super.setup();
        Object.assign(this.state, { transfers: [], total: 0, name: "" });
        this.state.message.text = _t("Scan a transfer");
        onWillStart(() => this.more());
    }

    async more() {
        try {
            const { transfers, total, batches = [] } = await callServer("transfers", [this.props.typeId, this.state.transfers.filter((other) => !other.batch).length]);
            this.state.transfers.push(...batches.map((batch) => ({ ...batch, batch: true })), ...transfers);
            this.state.total = total + this.state.transfers.filter((other) => other.batch).length;
        } catch (error) {
            this.say("wrong", error.data?.message || _t("Not connected. Try again."));
        }
    }

    async load() {
        await super.load();
        const type = this.state.data?.types.find((other) => other.id === this.props.typeId);
        this.state.name = type ? type.name : "";
    }

    async create() {
        this.state.busy = true;
        try {
            await this.openWork(await callServer("new_transfer", [this.props.typeId]));
        } catch (error) {
            this.say("wrong", error.data?.message || _t("Not connected. Try again."));
        } finally {
            this.state.busy = false;
        }
    }

    back() {
        if (this.state.found) {
            this.state.found = null;
            return this.say("", _t("Scan a transfer"));
        }
        return this.barcode.open("home", { clearBreadcrumbs: true });
    }
}
