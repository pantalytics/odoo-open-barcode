import { EventBus } from "@odoo/owl";
import { browser } from "@web/core/browser/browser";
import { _t } from "@web/core/l10n/translation";
import { ConnectionAbortedError, rpc } from "@web/core/network/rpc";
import { registry } from "@web/core/registry";
import { user } from "@web/core/user";
import { session } from "@web/session";
import { ScanQueue } from "../core/queue";
import { Sound } from "../core/sound";

// A warehouse has dead spots where a request neither arrives nor fails.
const PATIENCE = 20000;

/** One call to the server, given up when no answer comes. */
export function callServer(method, args, patience = PATIENCE) {
    const url = `/web/dataset/call_kw/pan.barcode/${method}`;
    const params = { model: "pan.barcode", method, args, kwargs: { context: user.context } };
    const request = rpc(url, params, { silent: true });
    let timer;
    const late = new Promise((resolve, reject) => {
        timer = browser.setTimeout(() => {
            reject(new ConnectionAbortedError("timeout"));
            request.abort(false);
        }, patience);
    });
    return Promise.race([request, late]).finally(() => browser.clearTimeout(timer));
}

/**
 * Lives as long as the browser tab: scans that wait are sent from any screen of Odoo, and a scan made
 * while the next screen opens is kept for that screen.
 */
export const panBarcodeService = {
    dependencies: ["barcode", "action"],
    start(env, { barcode, action }) {
        const bus = new EventBus();
        const queue = new ScanQueue({
            storage: browser.localStorage,
            prefix: `pan_barcode.${session.db}.${user.userId}.`,
            send: (model, id, scans, sig) => callServer("save", [model, id, scans, sig]),
            onChange: () => bus.trigger("queue"),
        });
        let handler = null;
        let opening = false;
        let early = [];
        barcode.bus.addEventListener("barcode_scanned", (ev) => {
            if (handler) {
                handler(ev.detail.barcode);
            } else if (opening) {
                early.push(ev.detail.barcode);
            }
        });
        browser.addEventListener("online", () => queue.entries.length && queue.flush());
        if (queue.entries.length) {
            queue.flush();
        }
        return {
            bus,
            queue,
            sound: new Sound(browser.localStorage),
            /** The screen that takes scans now. Gives a function to stop. */
            take(callback) {
                handler = callback;
                opening = false;
                const waiting = early;
                early = [];
                waiting.forEach((code) => handler(code));
                return () => {
                    if (handler === callback) {
                        handler = null;
                    }
                };
            },
            /** A screen is coming: keep what is scanned until it is there. */
            wait() {
                handler = null;
                opening = true;
            },
            stopWaiting() {
                opening = false;
                early = [];
            },
            /** `screen`: "home", "type-5", "stock.picking-12" or "code-..." */
            open(screen, options = {}) {
                this.wait();
                const request = { type: "ir.actions.client", tag: "pan_barcode.app", name: _t("Barcode"), params: { screen } };
                return action.doAction(request, options);
            },
        };
    },
};

registry.category("services").add("pan_barcode", panBarcodeService);
