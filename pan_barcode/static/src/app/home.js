import { Component, onMounted, onWillStart, onWillUnmount, useState } from "@odoo/owl";
import { BarcodeParser } from "@barcodes/js/barcode_parser";
import { _t } from "@web/core/l10n/translation";
import { useService } from "@web/core/utils/hooks";
import { COMMANDS } from "../core/meaning";
import { callServer, countScreen } from "./barcode_service";
import { EnterCode } from "./by_hand";
import { Camera } from "./camera";
import { Message, QueueStatus, TransferCard } from "./parts";

/** What waits, and one place to scan anything. */
export class Home extends Component {
    static template = "pan_barcode.Home";
    static components = { Camera, EnterCode, Message, QueueStatus, TransferCard };
    static props = {};

    setup() {
        this.barcode = useService("pan_barcode");
        this.action = useService("action");
        this.state = useState({
            data: null,
            found: null,
            camera: false,
            typing: false, // a barcode is typed
            busy: false,
            muted: this.barcode.sound.muted,
            message: { type: "", text: _t("Scan a transfer, product, lot, package or location"), count: 0 },
        });
        onWillStart(() => this.load());
        onMounted(() => (this.release = this.barcode.take((code) => this.onScan(code))));
        onWillUnmount(() => this.release());
    }

    async load() {
        try {
            this.state.data = await callServer("home", []);
            this.parser = new BarcodeParser({ nomenclature: this.state.data.nomenclature });
        } catch (error) {
            this.say("wrong", error.data?.message || _t("Not connected. Try again."));
        }
    }

    say(type, text) {
        this.state.message = { type, text, count: this.state.message.count + 1 };
        if (type) {
            this.barcode.sound.play(type === "ok" ? "ok" : "wrong");
        }
    }

    /** The code, and what the nomenclature sees in it: a GS1 label has the product inside. */
    codes(code) {
        const codes = [code];
        try {
            const parsed = this.parser.parse_barcode(code);
            for (const part of Array.isArray(parsed) ? parsed : [parsed]) {
                for (const value of [part?.base_code, part?.code, part?.value]) {
                    if (typeof value === "string" && value) {
                        codes.push(value);
                    }
                }
            }
        } catch {
            // Not a code of the nomenclature.
        }
        return [...new Set(codes)];
    }

    /** A code that was typed, or scanned while the field was open: the same. */
    onCode(code) {
        this.state.typing = false;
        return this.onScan(code);
    }

    async onScan(code) {
        this.state.typing = false;
        code = code.trim();
        if (COMMANDS[code]) {
            return COMMANDS[code] === "home" || COMMANDS[code] === "close"
                ? this.reset()
                : this.say("wrong", _t("Open a transfer first"));
        }
        if (this.state.busy) {
            return this.say("wrong", _t("One moment, the last scan is still being looked up"));
        }
        this.state.busy = true;
        let found;
        try {
            found = await callServer("scan", [this.codes(code), this.props.typeId || false]);
        } catch (error) {
            return this.say("wrong", error.data?.message || _t("Not connected. Scan again."));
        } finally {
            this.state.busy = false;
        }
        switch (found.kind) {
            case "document":
                return this.openWork(found);
            case "type":
                this.barcode.sound.play("ok");
                return this.barcode.open(`type-${found.id}`);
            case "info":
            case "list":
                if (this.state.found?.requests?.some(({ id }) => id === found.count)) {
                    this.barcode.sound.play("ok");
                    return this.count(found.count, true);
                }
                this.state.found = found;
                return this.say("ok", found.name);
            case "company":
                return this.say("wrong", found.message);
            default:
                return this.say("wrong", _t("Unknown barcode: %s", code));
        }
    }

    reset() {
        this.state.found = null;
        this.say("", _t("Scan a transfer, product, lot, package or location"));
        return this.load();
    }

    openWork({ model, id }) {
        this.barcode.sound.play("ok");
        return this.barcode.open(`${model}-${id}`);
    }

    openType(id) {
        return this.barcode.open(`type-${id}`);
    }

    count(id, requested = false) {
        return this.barcode.open(countScreen(id, requested));
    }

    get toCount() {
        return this.state.data.requests.reduce((total, { count }) => total + count, 0);
    }

    /** Where counts were requested. Without locations there is one place, and no list to choose from. */
    openCounts() {
        const { requests, locations, stock_location: stock } = this.state.data;
        if (!locations && requests.every(({ id }) => id === stock)) {
            return this.count(stock, requests.length > 0);
        }
        this.state.found = { requests, transfers: [] };
        this.say("", _t("Scan a location"));
    }

    /** What waits for a code that was scanned: [{title, cards}]. */
    get lists() {
        return [{ title: _t("Transfers"), cards: this.state.found.transfers }];
    }

    get soundLabel() {
        return this.state.muted ? _t("Sound On") : _t("Sound Off");
    }

    toggleSound() {
        this.barcode.sound.toggle();
        this.state.muted = this.barcode.sound.muted;
        this.barcode.sound.play("ok");
    }

    exit() {
        this.barcode.stopWaiting();
        return this.action.doAction("stock.stock_picking_type_action", { clearBreadcrumbs: true });
    }
}
