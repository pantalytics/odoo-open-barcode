import { onMounted, onWillStart, onWillUnmount, toRaw, useState } from "@odoo/owl";
import { BarcodeParser } from "@barcodes/js/barcode_parser";
import { browser } from "@web/core/browser/browser";
import { _t } from "@web/core/l10n/translation";
import { ConnectionAbortedError, ConnectionLostError } from "@web/core/network/rpc";
import { useService } from "@web/core/utils/hooks";
import { COMMANDS, lookUp } from "../core/meaning";
import "../core/count";
import { packsOf, refusedByHand, sidesOf } from "../core/hand";
import { buildRows } from "../core/rows";
import { Transfer } from "../core/transfer";
import { works } from "../core/work";
import { callServer, countScreen } from "./barcode_service";
import { ByHand } from "./by_hand";
import { Camera } from "./camera";
import { Notes } from "./notes";
import { Numpad } from "./numpad";
import { Message, QueueStatus, TransferCard } from "./parts";
import { Row } from "./row";
import { WorkActions } from "./work_actions";

const LOOK = 5000; // how often to look what others did
const LONG = 120000; // validating three hundred lines takes a while
const LEFT = "left"; // a code that needs somebody, while nobody looks at its screen any more

const isLost = (error) => error instanceof ConnectionLostError || error instanceof ConnectionAbortedError;

/** One document: a transfer, a batch or a location that is counted. */
export class WorkScreen extends WorkActions {
    static template = "pan_barcode.WorkScreen";
    static components = { ByHand, Camera, Message, Notes, Numpad, QueueStatus, Row, TransferCard };
    static props = { model: String, id: Number, requested: { type: Boolean, optional: true }, rename: { type: Function, optional: true } };

    setup() {
        this.barcode = useService("pan_barcode");
        this.action = useService("action");
        this.dialog = useService("dialog");
        this.state = useState({
            ready: false,
            failed: "",
            message: { type: "", text: _t("Scan a product"), count: 0 },
            question: null,
            keypad: null,
            hand: null, // what is entered by hand now: {kind}
            menu: false,
            camera: false,
            busy: "",
            waiting: 0,
            finished: null,
            choose: null,
            version: 0,
        });
        this.rows = [];
        this.byKey = new Map();
        this.chain = Promise.resolve();
        this.last = { uids: [], at: 0 }; // what the big line is about
        this.codes = []; // scanned and not handled yet
        this.left = []; // those that wait for the next screen
        this.closed = false; // somebody went to another screen
        onWillStart(() => this.load());
        onMounted(() => {
            this.stop = [
                this.barcode.take((code) => this.onScan(code)),
                this.barcode.queue.listen(this.props.model, this.props.id, (answer) => this.onAnswer(answer), () => this.work?.sig),
            ];
            this.poll = browser.setInterval(() => this.lookAround(), LOOK);
            this.catchUp();
        });
        onWillUnmount(() => {
            this.closed = true;
            this.stop.forEach((stop) => stop());
            browser.clearInterval(this.poll);
            this.saveScreen();
            const { closing } = this.barcode;
            const [key, chain] = [`${this.props.model},${this.props.id}`, this.chain];
            closing.set(key, chain);
            chain.then(() => closing.get(key) === chain && closing.delete(key));
        });
    }

    get counting() {
        return this.props.model === "stock.location";
    }

    get work() {
        return this._work;
    }

    // -- the document --------------------------------------------------------------------------

    async load() {
        const { model, id } = this.props;
        this.state.failed = "";
        const { queue, closing } = this.barcode;
        await closing.get(`${model},${id}`);
        if (queue.of(model, id).length) {
            await Promise.race([queue.sent(model, id), new Promise((done) => browser.setTimeout(done, 3000))]);
        }
        let payload, waiting;
        try {
            // An answer from before a scan was booked knows less than we do: ask again.
            do {
                waiting = queue.of(model, id).length;
                payload = await callServer("open_document", [model, id, queue.of(model, id).map((entry) => entry.op)], LONG);
            } while (queue.of(model, id).length < waiting);
        } catch (error) {
            this.state.failed = isLost(error) ? _t("Not connected.") : error.data?.message || error.message;
            return;
        }
        if (payload.refused) {
            this.state.failed = payload.message;
            return;
        }
        this._work = new (works.get(model, Transfer))(payload);
        if (this.counting) {
            this.work.countWhole(!this.props.requested);
        }
        this.parser = new BarcodeParser({ nomenclature: payload.settings.nomenclature });
        this.work.open(payload, queue.of(model, id).map((entry) => entry.op));
        this.restoreScreen();
        this.state.ready = true;
        if (!payload.document.open) {
            this.say("", payload.document.state_name);
        }
        this.draw();
        this.scanAgain();
    }

    /** Codes that were scanned when the browser stopped, before they were handled. Not the commands: too late. */
    scanAgain() {
        const { model, id } = this.props;
        const left = this.barcode.memory.read("codes", model, id) || [];
        this.barcode.memory.forget("codes", model, id);
        if (this.work.document.open) {
            const known = left.map((scan) => (typeof scan === "string" ? { code: scan } : scan));
            known.filter(({ code }) => !COMMANDS[code]).forEach(({ code, typed }) => this.onScan(code, typed));
        }
    }

    /** What was scanned but has no place yet survives a reload, and the browser being killed. */
    saveScreen() {
        const { model, id } = this.props;
        if (!this.work || this.state.finished) {
            return this.barcode.memory.forget("work", model, id);
        }
        this.barcode.memory.write("work", model, id, this.work.remember());
    }

    restoreScreen() {
        const kept = this.barcode.memory.read("work", this.props.model, this.props.id);
        if (kept && this.work.document.open) {
            const { model, id } = this.props;
            const problems = this.barcode.queue.problems.filter((entry) => entry.model === model && entry.id === id);
            this.work.restore(
                kept,
                problems.map((entry) => entry.op)
            );
        }
    }

    draw() {
        this.rows = buildRows(this.work, this.byKey);
        this.byKey = new Map(this.rows.map((row) => [row.key, row]));
        this.state.version++;
    }

    /** Scans that were answered between opening the document and showing it: nobody heard that answer. */
    catchUp() {
        const { queue } = this.barcode;
        const { model, id } = this.props;
        const waits = new Set(queue.of(model, id).map((entry) => entry.op.uid));
        const heard = this.work?.pending.filter((op) => !waits.has(op.uid));
        if (heard?.length) {
            const refused = new Map(queue.problems.map(({ op, problem }) => [op.uid, problem]));
            this.onAnswer({ results: heard.map(({ uid }) => ({ uid, ok: !refused.has(uid), ...refused.get(uid) })) });
        }
    }

    onAnswer(answer) {
        if (!this.work) {
            return;
        }
        const refused = this.work.confirm(answer);
        if (!answer.part) {
            // What it booked is known, not what is on the document now.
            this.work.sig = null;
            this.lookAround();
        }
        if (refused.length) {
            // It is in a red bar of its own. The big line is for the scan that was made a moment ago, if that is another.
            const { uids, at } = this.last;
            if (Date.now() - at > 1000 || refused.some(({ op }) => uids.includes(op.uid))) {
                this.say("wrong", _t("Not booked: %s", refused[0].message));
            } else {
                this.barcode.sound.play("wrong");
            }
            this.saveScreen();
        }
        this.draw();
    }

    async lookAround() {
        const { queue } = this.barcode;
        if (!this.state.ready || this.state.busy || queue.entries.length || document.hidden || this.looking || !this.work.document.open) {
            return;
        }
        this.looking = true;
        const saves = queue.saves;
        try {
            const payload = await callServer("check", [this.props.model, this.props.id, this.work.sig]);
            // An answer from before our own scan says less than we know.
            if (!payload || saves !== queue.saves || queue.entries.length || this.state.busy || this.state.finished) {
                return;
            }
            if (payload.refused) {
                this.state.failed = payload.message;
                this.state.ready = false;
                return;
            }
            const wasOpen = this.work.document.open;
            this.work.load(payload);
            if (wasOpen && !payload.document.open) {
                this.say("wrong", _t("Somebody else finished this: %s", payload.document.state_name));
            }
            this.draw();
        } catch {
            // The next scan tells when there is no connection.
        } finally {
            this.looking = false;
        }
    }

    // -- scans ---------------------------------------------------------------------------------

    say(type, text, sound = type) {
        this.state.message = { type, text, count: this.state.message.count + 1 };
        if (sound) {
            this.barcode.sound.play(sound);
        }
    }

    /**
     * Scans and buttons are handled one after the other, in the order they were made: Validate, pressed
     * while a lot number is still looked up, comes after that lot.
     */
    enqueue(todo) {
        this.state.waiting++;
        this.chain = this.chain.then(async () => {
            try {
                await todo();
            } catch (error) {
                this.say("wrong", error.message);
                throw error;
            } finally {
                this.state.waiting--;
            }
        });
        const done = this.chain;
        // One that fails is reported, and does not hold up the next.
        this.chain = this.chain.catch(() => {});
        return done;
    }

    /**
     * On the device before anything else: handling it can take a question to the server. Somebody who leaves in
     * the meantime scanned it all the same; when it needs an answer, it waits for who opens this document next.
     * `typed`: by somebody, not by a scanner.
     */
    onScan(code, typed = false) {
        const scan = { code, typed };
        this.codes.push(scan);
        this.saveCodes();
        return this.enqueue(async () => {
            let left = false;
            try {
                left = (await this.handle(code, typed)) === LEFT;
            } finally {
                this.codes = this.codes.filter((other) => other !== scan);
                if (left) {
                    this.left.push(scan);
                }
                this.saveCodes();
            }
        });
    }

    saveCodes() {
        const { model, id } = this.props;
        const codes = [...this.left, ...this.codes].map((scan) => (scan.typed ? scan : scan.code));
        if (codes.length) {
            this.barcode.memory.write("codes", model, id, codes);
        } else {
            this.barcode.memory.forget("codes", model, id);
        }
    }

    press(name) {
        this.state.menu = false;
        return this.enqueue(() => this.closed || this.command(name));
    }

    async handle(code, typed) {
        const { state } = this;
        if (!state.ready) {
            return this.say("wrong", state.failed || _t("One moment"));
        }
        if (state.finished) {
            return this.scanAfter(code);
        }
        const scan = await lookUp(code, this.work.records, this.parser, this.work.waiting?.product, (codes) => this.find(codes));
        Object.assign(scan, { typed });
        if (this.closed) {
            return this.handleClosed(scan);
        }
        if (state.question || state.choose) {
            if (scan.command === "yes" && state.question) {
                return state.question.yes();
            }
            if (scan.command === "no") {
                return this.closeQuestion();
            }
            return this.say("wrong", _t("Not counted. Answer the question first."));
        }
        if (state.busy) {
            return this.say("wrong", _t("Not counted. One moment."));
        }
        if (state.keypad) {
            return this.say("wrong", _t("Not counted. Finish the quantity first."));
        }
        if (state.hand?.kind === "create") {
            return this.say("wrong", _t("Not counted. Finish the product first."));
        }
        state.menu = false;
        state.hand = null;
        if (scan.command) {
            return this.command(scan.command);
        }
        if (scan.offline && !scan.many) {
            // A lot number that nobody knows yet needs no server when the product waits for one.
            const lot = this.work.waiting && !this.counting && this.work.createsLots(this.work.waiting.product);
            if (!lot) {
                return this.say("wrong", _t("Not connected, and %s is not on this document. Scan it again later.", code));
            }
        }
        const result = this.work.scan(scan);
        this.show(result);
        if (result.unknown && this.canCreate(scan)) {
            this.state.message.create = { code, typed };
        }
    }

    /** Nobody sees this screen any more: a scan that is fine is booked, a button is too late. */
    handleClosed(scan) {
        if (scan.command) {
            return;
        }
        if (this.left.length || scan.offline || this.state.question || this.state.choose || this.state.keypad || this.state.busy) {
            return LEFT;
        }
        const result = this.work.scan(scan);
        if (!result.ok || result.ask || result.choices || result.choose || result.open) {
            return LEFT;
        }
        this.show(result);
    }

    async find(codes) {
        let answer;
        try {
            answer = await callServer("find", [this.props.model, this.props.id, codes], 8000);
        } catch (error) {
            await this.barcode.stay();
            throw error;
        }
        if (answer.refused) {
            throw new Error(answer.message);
        }
        this.work.records.add(answer);
    }

    /** Tell what a scan did, send it, or ask. */
    show(result) {
        if (result.choices) {
            const pick = (answer) => () => {
                this.state.question = null;
                this.show(answer());
            };
            const choices = result.choices.map(({ label, answer }) => ({ label, pick: pick(answer) }));
            this.state.question = { title: result.message, lines: [], choices, yes: () => choices[0].pick() };
            this.say("wrong", result.message, "ask");
        } else if (result.ask) {
            this.state.question = {
                lines: result.ask,
                yes: () => {
                    this.state.question = null;
                    this.show(result.answer());
                },
            };
            this.say("wrong", result.message, "ask");
        } else if (result.choose) {
            this.state.choose = result.choose;
            this.say("ok", result.message, "ask");
        } else if (!result.ok) {
            this.say("wrong", result.message);
        } else {
            // Amber while the lot is missing: green is for what was counted.
            this.say(result.hold ? "more" : "ok", result.message, result.complete ? "done" : result.hold ? "ask" : "ok");
            const dropped = this.work.takeDropped();
            this.state.message.dropped = dropped ? this.work.product(dropped).name : "";
        }
        this.last = { uids: (result.ops || []).map((op) => op.uid), at: Date.now() };
        if (result.ops?.length) {
            const { name, company } = this.work.document;
            this.barcode.queue.push({ ...this.props, name, company }, result.ops);
        }
        if (result.keypad) {
            this.state.keypad = result.keypad;
        }
        this.saveScreen();
        this.endScrap();
        if (result.open) {
            const { id, requested } = result.open;
            this.barcode.open(countScreen(id, requested), { stackPosition: "replaceCurrentAction" });
        }
        this.draw();
    }

    closeQuestion() {
        this.state.question = null;
        this.state.choose = null;
        this.say("", _t("Nothing changed"));
        this.endScrap();
    }

    command(name) {
        switch (name) {
            case "validate":
                return this.validate();
            case "pack":
                return this.counting ? this.say("wrong", _t("Not for a count")) : this.show(this.work.pack());
            case "undo":
                return this.show(this.work.undo());
            case "print":
                return this.print();
            case "slip":
                return this.printSlip();
            case "scrap":
                return this.scrapNow();
            case "sign":
                return this.sign();
            case "cancel":
                return this.counting ? this.say("wrong", _t("Not for a count")) : this.askCancel();
            case "next":
            case "previous":
                return this.move(name === "next" ? 1 : -1);
            case "close":
            case "home":
                return this.back();
            case "yes":
            case "no":
                return this.say("wrong", _t("There is no question"));
            case "return":
                return this.say("wrong", _t("Validate the transfer first"));
        }
    }

    async scanAfter(code) {
        const actions = {
            OBTPRIN: () => this.print(),
            OBTSLIP: () => this.printSlip(),
            OBTSCRA: () => this.scrapNow(),
            OBTSIGN: () => this.sign(),
            OBTRETU: () => this.makeReturn(),
            OBTHOME: () => this.back(),
            OCDDISC: () => this.back(),
        };
        if (actions[code]) {
            return actions[code]();
        }
        const found = await callServer("scan", [[code]]).catch(() => null);
        if (found?.kind === "document") {
            this.barcode.sound.play("ok");
            return this.barcode.open(`${found.model}-${found.id}`);
        }
        return this.say("wrong", this.work.labels.again);
    }

    // -- by hand -------------------------------------------------------------------------------

    get current() {
        const { work } = this;
        const row = this.rows.find((other) => other.product === work.current);
        if (!row) {
            return null;
        }
        const rows = this.rows.filter((other) => other.product === work.current);
        const sum = (name) => work.round(rows.reduce((total, other) => total + other[name], 0));
        return {
            ...row,
            done: sum("done"),
            asked: sum("asked"),
            waiting: work.waiting?.product === work.current ? work.waiting : null,
            lot: work.lotName,
            image: work.product(work.current).image ? `/web/image/product.product/${work.current}/image_128` : "",
        };
    }

    get place() {
        const { work } = this;
        const name = (id) => work.records.name("locations", id);
        if (this.counting) {
            return work.inPackage ? _t("In %s", work.records.name("packages", work.inPackage)) : "";
        }
        if (work.scraps) {
            const { here, pack } = work.scrapping || work.waiting.scrap;
            const from = here ? name(here) : work.records.name("packages", pack);
            return [_t("Scrap"), from && _t("From %s", from)].filter(Boolean).join(" · ");
        }
        return [work.here && _t("From %s", name(work.here)), work.there && _t("To %s", name(work.there))].filter(Boolean).join(" · ");
    }

    get progress() {
        const planned = this.rows.filter((row) => row.asked);
        return { done: planned.filter((row) => row.done >= row.asked).length, all: planned.length };
    }

    move(by) {
        const products = [...new Set(this.rows.map((row) => row.product))];
        const at = products.indexOf(this.work.current);
        const next = products[(at + by + products.length) % products.length];
        if (next) {
            this.select(next, false, false);
        }
    }

    select(product, place, keypad = true) {
        if (this.work.scraps && keypad) {
            this.work.current = product;
            return this.scrapCurrent();
        }
        if (!this.work.document.open || this.state.busy || this.state.question) {
            return;
        }
        this.work.choose(product);
        this.draw();
        if (keypad) {
            this.openKeypad(product, place);
        }
    }

    openKeypad(id, place) {
        const { settings } = this.work;
        const product = this.work.product(id);
        if (settings.type.typing === false) {
            return this.say("", product.name);
        }
        const target = this.work.target(id, place);
        if (this.work.isTracked(product) && !target.lotName) {
            this.work.waiting = { product: id, qty: 1, uom: product.uom, tapped: true, hand: target.hand };
            this.draw();
            return this.say("", _t("Scan the lot or serial number of %s", product.name));
        }
        const refusal = refusedByHand(target.hand || [], settings.type);
        if (refusal) {
            return this.say("wrong", refusal);
        }
        this.state.keypad = { ...target, name: [product.name, target.lotName].filter(Boolean).join(" ") };
    }

    typed(qty) {
        const target = toRaw(this.state.keypad);
        this.state.keypad = null;
        if (target.adds) {
            return qty ? this.enter({ product: target.product, qty, hand: ["product", "quantity"] }) : undefined;
        }
        this.show(this.work.setQuantity(target, qty));
    }

    /** What can be entered by hand on this document now. */
    get byHand() {
        const { work } = this;
        const can = (name) => work.document.open && !refusedByHand([name], work.settings.type);
        return { product: can("product"), lot: can("lot") && Boolean(work.waiting), location: work.document.open && sidesOf(work).length > 0 };
    }

    openHand(kind, more = {}) {
        const { state } = this;
        if (!state.busy && !state.question && !state.choose && !state.keypad) {
            state.menu = false;
            state.hand = { kind, ...more };
        }
    }

    /** Something that was chosen, as if it was scanned. */
    enter(scan) {
        this.state.hand = null;
        return this.enqueue(() => {
            const { question, choose, keypad, busy, finished } = this.state;
            if (this.closed || finished) {
                return;
            }
            // A scan just before it can have asked something.
            if (question || choose || keypad || busy) {
                return this.say("wrong", busy ? _t("Not counted. One moment.") : _t("Not counted. Answer the question first."));
            }
            this.show(this.work.scan(scan));
        });
    }

    /** A product from the list: how many, and then it counts as a scan of it. */
    addProduct(id) {
        const { work } = this;
        const product = work.product(id);
        const isSerial = product.tracking === "serial" && work.isTracked(product);
        if (isSerial || work.scraps || work.settings.type.typing === false) {
            return this.enter({ product: id, hand: ["product"] });
        }
        this.state.hand = null;
        this.state.keypad = { adds: true, product: id, name: product.name, place: this.place, unit: work.unit(product.uom), qty: 1, asked: 0 };
    }

    get packs() {
        return packsOf(this.work, this.state.keypad.product);
    }

    /** An unknown code that can be a new product: a plain one, not a label with a lot or a weight in it. */
    canCreate(scan) {
        const { creates, type } = this.work.settings;
        const isPlain = scan.code && scan.unknown?.length === 1 && !scan.hint && !scan.message && !scan.missing;
        return Boolean(creates && isPlain && !(scan.typed && refusedByHand(["product"], type)));
    }

    choosePackage(type) {
        this.state.choose = null;
        this.show(this.work.pack({ type }));
    }

    back() {
        return this.barcode.open("home", { clearBreadcrumbs: true });
    }

    // -- the end -------------------------------------------------------------------------------

    /** Everything scanned is booked first; without a connection nothing is validated. */
    async booked() {
        const { queue } = this.barcode;
        const { model, id } = this.props;
        if (!(await queue.sent(model, id))) {
            const error = queue.errors.get(`${model},${id}`)?.message;
            this.say("wrong", error || _t("Not connected. Your scans are safe; validate when there is a connection."));
            return false;
        }
        if (queue.problems.some((entry) => entry.model === model && entry.id === id)) {
            this.say("wrong", _t("Some scans were not booked. Read them first."));
            return false;
        }
        return true;
    }

    async validate(answers = {}) {
        if (this.state.busy || !this.state.ready || this.state.finished) {
            return;
        }
        if (!this.work.document.open) {
            return this.say("wrong", _t("%s is already done or cancelled.", this.work.document.name));
        }
        if (this.work.waiting) {
            return this.say("wrong", _t("Scan the lot or serial number first"));
        }
        this.state.busy = _t("Validating…");
        let answer;
        try {
            if (!(await this.booked())) {
                return;
            }
            const { model, id } = this.props;
            const call = this.counting ? ["apply_count", [id, answers, !this.work.whole]] : ["validate", [model, id, answers]];
            answer = await callServer(...call, LONG);
        } catch (error) {
            const text = isLost(error) ? _t("No answer. Press again: it is never done twice.") : error.data?.message || error.message;
            return this.say("wrong", text);
        } finally {
            this.state.busy = "";
        }
        if (answer.ask) {
            return this.askAnswer(answer, answers);
        }
        if (answer.refused) {
            return this.say("wrong", answer.message);
        }
        if (answer.again) {
            this.say("", _t("Count these again"));
            return this.reload();
        }
        if (answer.action) {
            // Another question of Odoo itself, or its labels to print.
            await this.action.doAction(answer.action, { onClose: () => this.reload() });
        }
        if (answer.done) {
            this.finish(answer);
        } else if (!answer.action) {
            await this.reload();
        }
    }

    finish(answer) {
        this.state.finished = { next: answer.next || [], count: answer.count };
        this.say("ok", answer.closed ? _t("%s was already done", this.work.document.name) : _t("%s is done", this.work.document.name), "done");
        this.saveScreen();
    }

    askAnswer(answer, answers) {
        const ask = (title, lines, choices) => {
            this.state.question = { title, lines, choices, yes: () => choices[0].pick() };
            this.say("wrong", title, "ask");
        };
        const choice = (label, more) => ({
            label,
            pick: () => {
                this.state.question = null;
                return this.validate({ ...answers, ...more, sig: answer.sig });
            },
        });
        switch (answer.ask) {
            case "all":
                return ask(_t("Nothing was scanned. Take everything as asked?"), [], [choice(_t("Take Everything"), { all: true })]);
            case "backorder":
                return ask(
                    _t("Not everything was scanned"),
                    answer.missing.map((item) => `${item.name}: ${item.qty} ${item.uom}`),
                    [choice(_t("Create Backorder"), { backorder: true }), choice(_t("No Backorder"), { backorder: false })]
                );
            case "rest":
                return ask(_t("These were not counted"), answer.names, [
                    choice(_t("Leave as they are"), { rest: "keep" }),
                    choice(_t("Set to 0"), { rest: "zero" }),
                ]);
            case "moved":
                return ask(_t("These moved after they were counted"), answer.names, [
                    choice(_t("Count Again"), { moved: "again" }),
                    choice(_t("Keep my Count"), { moved: "keep" }),
                ]);
            default: {
                const { title, lines, choices } = this.work.question(answer);
                return ask(title, lines, choices.map(([label, more]) => choice(label, more)));
            }
        }
    }

    async reload() {
        try {
            const payload = await callServer("open_document", [this.props.model, this.props.id], LONG);
            if (payload.refused) {
                return this.say("wrong", payload.message);
            }
            this.work.load(payload);
            this.draw();
            if (!payload.document.open && !this.state.finished) {
                this.finish({});
            }
            return true;
        } catch {
            this.say("wrong", _t("Not connected. Try again."));
        }
    }

    askCancel() {
        this.state.menu = false;
        this.state.question = {
            title: _t("Cancel %s?", this.work.document.name),
            lines: [],
            choices: [{ label: this.work.labels.cancel, pick: () => this.cancel() }],
            yes: () => this.cancel(),
        };
        this.say("wrong", _t("Cancel %s?", this.work.document.name), "ask");
    }

    async cancel() {
        this.state.question = null;
        await this.call("cancel", [this.props.model, this.props.id], () => this.back());
    }

    /** The entire location, or only what was requested. A reload keeps it: it is in the address. */
    toggleWhole() {
        this.state.menu = false;
        this.work.countWhole(!this.work.whole);
        this.props.rename?.(countScreen(this.props.id, !this.work.whole));
        this.draw();
    }

    async clearCount(sure = false) {
        this.state.menu = false;
        this.state.question = null;
        if (!(await this.booked())) {
            return;
        }
        await this.call("clear_count", [this.props.id, sure], (answer) => {
            if (answer.ask) {
                const title = _t("Others counted here too");
                const choices = [{ label: _t("Start Again"), pick: () => this.clearCount(true) }];
                this.state.question = { title, lines: answer.names, choices, yes: () => this.clearCount(true) };
                return this.say("wrong", title, "ask");
            }
            Object.assign(this.work, { undoable: [], current: null, lotName: "", waiting: null });
            this.work.load(answer);
            this.saveScreen();
            this.draw();
            this.say("ok", _t("Start counting"));
        });
    }

    async print() {
        this.state.menu = false;
        if (this.counting) {
            return this.say("wrong", _t("Not for a count"));
        }
        if (this.state.finished || (await this.booked())) {
            await this.call("print_document", [this.props.model, this.props.id], (action) => this.action.doAction(action));
        }
    }

    async makeReturn() {
        this.state.menu = false;
        await this.call("make_return", [this.props.id], ({ model, id }) => this.barcode.open(`${model}-${id}`));
    }

    async call(method, args, then) {
        if (this.state.busy) {
            return;
        }
        this.state.busy = _t("One moment");
        try {
            const answer = await callServer(method, args, LONG);
            this.state.busy = "";
            return answer?.refused ? this.say("wrong", answer.message) : await then(answer);
        } catch (error) {
            this.say("wrong", isLost(error) ? _t("Not connected. Try again.") : error.data?.message || error.message);
        } finally {
            this.state.busy = "";
        }
    }

    openTransfer({ model, id }) {
        return this.barcode.open(`${model}-${id}`);
    }

    openForm() {
        const { model, id } = this.props;
        this.barcode.stopWaiting();
        return this.action.doAction({ type: "ir.actions.act_window", res_model: model, res_id: id, views: [[false, "form"]] });
    }
}
