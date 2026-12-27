import { EventBus } from "@odoo/owl";
import { browser } from "@web/core/browser/browser";
import { _t } from "@web/core/l10n/translation";
import { ConnectionAbortedError, rpc } from "@web/core/network/rpc";
import { registry } from "@web/core/registry";
import { user } from "@web/core/user";
import { session } from "@web/session";
import { Memory } from "../core/memory";
import { ScanQueue } from "../core/queue";
import { Sound } from "../core/sound";

// A warehouse has dead spots where a request neither arrives nor fails.
const PATIENCE = 20000;

/** The user's context, in the company of a document: it can be another one than the screen is in now. */
function contextOf(company) {
    const { allowed_company_ids: allowed = [], ...context } = user.context;
    const companies = company ? [company, ...allowed.filter((id) => id !== company)] : allowed;
    return { ...context, allowed_company_ids: companies };
}

/** The name of a count: of the entire location, or of what was requested there. */
export const countScreen = (id, requested) => `stock.location-${id}${requested ? "-requested" : ""}`;

/** One call to the server, given up when no answer comes. */
export function callServer(method, args, patience = PATIENCE, company = false) {
    const url = `/web/dataset/call_kw/pan.barcode/${method}`;
    const params = { model: "pan.barcode", method, args, kwargs: { context: contextOf(company) } };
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
            prefix: `pan_barcode.scan|${session.db}|`,
            user: user.userId,
            userName: user.name,
            send: ({ model, id, company }, scans, sig) => callServer("save", [model, id, scans, sig, user.userId], PATIENCE, company),
            onChange: () => bus.trigger("queue"),
        });
        const memory = new Memory(browser.localStorage, `pan_barcode.screen|${session.db}|${user.userId}|`);
        memory.clean();
        let leaving = null;
        browser.addEventListener("beforeunload", (ev) => {
            // A page that goes away sees its questions to the server fail. That is no answer: 3 seconds later
            // it is gone, or somebody chose to stay.
            leaving = new Promise((done) => browser.setTimeout(done, 3000)).then(() => (leaving = null));
            queue.unsafe && ev.preventDefault();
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
        const closing = new Map(); // per document: what a closed screen still has to handle
        const sound = new Sound(browser.localStorage);
        return {
            closing,
            /** Waits while the page goes away. */
            stay: () => leaving,
            bus,
            queue,
            memory,
            sound,
            /** The screen that takes scans now. Gives a function to stop. */
            take(callback) {
                handler = callback;
                opening = false;
                sound.prepare();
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
            /** `screen`: "home", "type-5", "stock.picking-12", "stock.location-3-requested" or "code-..." */
            open(screen, options = {}) {
                this.wait();
                const request = { type: "ir.actions.client", tag: "pan_barcode.app", name: _t("Barcode"), params: { screen } };
                return action.doAction(request, options);
            },
        };
    },
};

registry.category("services").add("pan_barcode", panBarcodeService);
