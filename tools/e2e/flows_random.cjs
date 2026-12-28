// Copyright 2026 Pantalytics
// License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
// Random work on random documents, by one or two people, with the network going away or slow, answers that get
// lost after the server booked, scans in a row, the page reloaded, and the document left and opened again.
// Counts by itself what was scanned: only from what a worker did and what the screen told them. In the end the
// stock has to be exactly that. N=number of documents, SEED=which ones.
const {BASE, RUN, check, open: browser, scan: raw, scanned, said} = require("./lib.cjs");
const {same} = require("./data.cjs");
const {Floor} = require("./floor.cjs");
const {Making, MAKER} = require("./making.cjs");
const SAVE = "**/pan.barcode/save";
const FIND = "**/pan.barcode/find";
const cut = (route) => route.abort("connectionreset");
// The server booked it, and nobody heard.
const lose = async (route) => {
    await route.fetch().catch(() => {});
    await cut(route).catch(() => {});
};
const slowly = async (route) => {
    await new Promise((done) => setTimeout(done, 300 + (Date.now() % 1700)));
    await route.continue().catch(() => {});
};
const OPS = "pan_barcode.scan|";

module.exports = async ({w}) => {
    let seed = Number(process.env.SEED || 7);
    const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const int = (low, high) => low + Math.floor(random() * (high - low + 1));
    const pick = (list) => list[Math.floor(random() * list.length)];
    const total = Number(process.env.N || 25);
    const a = w.admin;
    const tag = `${RUN}${process.env.SEED || 7}`;

    // -- two companies, two people, an owner
    const company = await a.create("res.company", {name: `Second ${tag}`});
    const [me] = await a.call("res.users", "search_read", [[["login", "=", "admin"]], ["company_id"]]);
    const home = me.company_id[0];
    await a.call("res.users", "write", [[me.id], {company_ids: [[4, company]]}]);
    a.context = {allowed_company_ids: [home, company]};
    const there = [["company_id", "=", company]];
    if (!(await a.count("stock.warehouse", there))) {
        await a.create("stock.warehouse", {name: `Second ${tag}`, code: `X${tag.slice(-4)}`, company_id: company});
    }
    const [other] = await a.call("stock.warehouse", "search_read", [there, ["lot_stock_id", "in_type_id"]], {limit: 1});
    const makes = (await a.count("ir.module.module", [["name", "=", "pan_barcode_mrp"], ["state", "=", "installed"]])) > 0;
    const m = makes && (await new Making(w).setup());
    const modes = (process.env.MODES && process.env.MODES.split(" ")) || ["in", "in", "out", "out", "int", "int", "batch", "count", "company", ...(makes ? ["mrp", "mrp"] : [])];
    const [groups, more] = [makes ? MAKER : ["stock.group_stock_user"], {company_id: home, company_ids: [[6, 0, [home, company]]]}];
    const owner = `Owner ${tag}`;
    const ownerId = await a.create("res.partner", {name: owner});

    const person = async (name) => {
        const {login, id} = await w.person(`${name}${process.env.SEED || 7}`, groups, more);
        const u = await browser(login, {phone: true});
        await u.context.addInitScript((prefix) => {
            window.pushed = [];
            window.known = []; // refused before what is scanned next
            window.told = [];
            let last;
            // Everything the big line said: news about an earlier scan can come right after this one.
            new MutationObserver(() => {
                const line = document.querySelector(".o_pan_message");
                if (line && last !== line.dataset.count) {
                    last = line.dataset.count;
                    const wrong = line.classList.contains("text-bg-danger") ? "wrong: " : "";
                    window.told.push({text: wrong + line.querySelector("[data-text]").innerText.trim()});
                }
            }).observe(document, {subtree: true, childList: true, characterData: true, attributes: true});
            const set = Storage.prototype.setItem;
            Storage.prototype.setItem = function (key, value) {
                const entry = key.startsWith(prefix) && JSON.parse(value);
                if (entry && entry.problem && !window.pushed.length) {
                    window.known.push(entry.op.uid);
                }
                if (entry && !entry.problem && !window.pushed.some((op) => op.uid === entry.op.uid)) {
                    window.pushed.push(entry.op);
                }
                return set.call(this, key, value);
            };
        }, OPS);
        return {name, id, u, page: u.page};
    };
    const people = [await person("ann"), await person("bob")];
    let shelves = w.shelves;

    // -- one document
    async function makeProducts(mode, n) {
        const products = [];
        for (let i = 0; i < int(1, 3); i++) {
            const kind = pick(["plain", "plain", "box", "lot", "serial", "dozen"]);
            const tracking = ["lot", "serial"].includes(kind) ? kind : "none";
            const p = {...(await w.product(`${kind}${n}x${i}`, {tracking})), kind, lots: []};
            p.box = ["box", "dozen"].includes(kind) && (await w.box(p, w.dozen));
            const names = {lot: ["LA", "LB"], serial: ["SA", "SB", "SC", "SD", "SE", "SF"]}[kind] || [];
            p.lots = names.map((name) => `${name}${n}x${i}${tag}`);
            products.push(p);
        }
        return products;
    }

    async function fill(floor, products, n) {
        const quants = [];
        const lots = products.flatMap((p) => p.lots.map((name) => ({product_id: p.id, name})));
        const ids = lots.length ? await a.call("stock.lot", "create", [lots]) : [];
        const lotId = (p, name) => (name ? ids[lots.findIndex((lot) => lot.product_id === p.id && lot.name === name)] : false);
        const put = async (p, lot, qty, at, {pack = "", packId = false, own = false} = {}) => {
            quants.push({product_id: p.id, location_id: shelves[at].id, inventory_quantity: qty, lot_id: lotId(p, lot), package_id: packId, owner_id: own && ownerId});
            floor.put(p, lot, qty, `Shelf ${at}`, pack, own ? owner : "");
        };
        for (const p of products) {
            for (const lot of p.lots.length ? p.lots : [""]) {
                if (p.kind === "serial") {
                    await put(p, lot, 1, pick(["A", "B"]));
                } else {
                    for (const at of lot ? [pick(["A", "B"])] : ["A", "B"]) {
                        await put(p, lot, int(1, 15), at);
                    }
                }
            }
            if (p.kind !== "serial" && random() < 0.2) {
                await put(p, p.lots[0] || "", int(1, 5), pick(["A", "B"]), {own: true});
            }
        }
        // A pallet with two boxes on it, or a box alone.
        const loose = products.filter((p) => p.kind !== "serial");
        if (loose.length && random() < 0.5) {
            const at = pick(["A", "B"]);
            const pallet = random() < 0.6 ? `PACK-T${n}x${tag}` : "";
            const palletId = pallet && (await a.create("stock.package", {name: pallet}));
            for (let i = 0; i < (pallet ? 2 : 1); i++) {
                const name = `PACK-B${n}x${i}${tag}`;
                const packId = await a.create("stock.package", {name, parent_package_id: palletId || false});
                floor.pack(name, `Shelf ${at}`, pallet);
                for (const p of new Set([pick(loose), pick(loose)])) {
                    await put(p, p.lots[0] || "", int(1, 6), at, {pack: name, packId});
                }
            }
            if (pallet) {
                floor.pack(pallet, `Shelf ${at}`);
            }
        }
        const made = await a.call("stock.quant", "create", [quants], {context: {inventory_mode: true}});
        await a.call("stock.quant", "action_apply_inventory", [made]);
    }

    // The office asks for a few of the products on the shelf, of ann, of bob or of anybody. All lots of a product.
    async function request(floor, products) {
        const [ann, bob] = people;
        const some = products.filter(() => random() < 0.6);
        for (const p of some) {
            const whom = pick([ann, bob, null]);
            await w.request([p], shelves.A.id, {user: whom ? whom.id : false, show: random() < 0.5});
            floor.request(p, whom);
        }
        return true;
    }

    // The first screen: how many products of this shelf ann still has to count.
    async function toCount(who) {
        const home_ = await who.page.evaluate(async () => {
            const params = {model: "pan.barcode", method: "home", args: [], kwargs: {}};
            const headers = {"content-type": "application/json"};
            const response = await fetch("/web/dataset/call_kw/pan.barcode/home", {method: "POST", headers, body: JSON.stringify({jsonrpc: "2.0", params})});
            return (await response.json()).result;
        });
        return home_.requests.find(({id}) => id === shelves.A.id)?.count || 0;
    }

    async function makeDocument(mode, products, floor) {
        const wanted = (p) => (p.kind === "dozen" ? [p, int(1, 2), w.dozen] : [p, p.kind === "serial" ? int(1, 4) : int(1, 14)]);
        if (mode === "int") {
            const id = await a.create("stock.picking", {picking_type_id: w.int, location_id: w.stock, location_dest_id: w.stock});
            return {ids: [id], path: `odoo/barcode?screen=stock.picking-${id}`};
        }
        if (mode === "batch") {
            const all = [];
            for (let i = 0; i < 2; i++) {
                all.push(await w.transfer("out", products.map(wanted)));
            }
            const ids = all.map((transfer) => transfer.id);
            const id = await a.create("stock.picking.batch", {picking_ids: [[6, 0, ids]], picking_type_id: w.out});
            await a.call("stock.picking.batch", "action_confirm", [[id]]);
            floor.code = (await a.call("stock.picking.batch", "read", [[id], ["name"]]))[0].name;
            all.forEach((transfer) => floor.transfers.set(transfer.id, transfer.name));
            if (random() < 0.6) {
                // The office said which box each of them goes in.
                for (const [i, transfer] of all.entries()) {
                    const name = `PACK-P${floor.n}x${i}${tag}`;
                    const box = await a.create("stock.package", {name});
                    const lines = await a.call("stock.move.line", "search", [[["picking_id", "=", transfer.id]]]);
                    await a.call("stock.move.line", "write", [lines, {result_package_id: box}]);
                    floor.boxes.set(transfer.name, name);
                }
            }
            return {ids, names: all.map((transfer) => transfer.name), path: `odoo/barcode?screen=stock.picking.batch-${id}`};
        }
        if (mode === "mrp") {
            const [main, by] = products.filter((p) => p.made);
            const line = (p) => [p, p.kind === "serial" ? 1 : int(1, 3)];
            const used = products.filter((p) => !p.made).map(line);
            const per = Object.fromEntries(used.map(([p, qty]) => [p.id, qty]));
            await m.bom(main, used, {made: by ? [line(by)] : [], consumption: pick(["flexible", "warning"])});
            const asked = int(1, 4);
            const order = {...(await m.order(main, asked)), asked, product: main, per};
            floor.code = order.name;
            return {ids: [], order, path: order.path};
        }
        if (mode === "count") {
            const asked = random() < 0.6 && (await request(floor, products));
            return {ids: [], path: `odoo/barcode?screen=stock.location-${shelves.A.id}${asked ? "-requested" : ""}`};
        }
        const transfer = await w.transfer(mode, products.map(wanted));
        return {ids: [transfer.id], path: transfer.path};
    }

    async function openAt(who, path, cids = String(home)) {
        await who.page.goto("about:blank");
        await who.u.context.addCookies([{name: "cids", value: cids, domain: new URL(BASE).hostname, path: "/"}]);
        await who.page.goto(`${BASE}/${path}`, {waitUntil: "commit"});
        await who.page.waitForSelector(".o_pan_footer");
    }

    const panel = (who) => who.page.locator(".o_pan_panel");
    const counter = (who) => who.page.locator(".o_pan_message").getAttribute("data-count");
    // Press something on the screen; what it says after.
    async function press(who, target) {
        await who.page.evaluate(() => window.told.splice(0));
        await target.click();
        return answer(who);
    }
    async function answer(who) {
        const own = () => {
            const said = window.told.filter((line) => !line.text.startsWith("wrong: Not booked: "));
            return document.querySelector('.o_pan_message[data-waiting="0"]') && said.at(-1);
        };
        const found = await who.page.waitForFunction(own).catch(async (error) => {
            const told = await who.page.evaluate(() => JSON.stringify([window.told, document.querySelector(".o_pan_message")?.outerHTML]));
            throw new Error(`${who.name} heard nothing: ${told} ${error.message}`);
        });
        const {text} = await found.jsonValue();
        return text;
    }

    // Scan and answer what is asked. What the screen says in the end, and the numbers of the scans that it made.
    // Now and then the label is damaged: then the code is typed, or `choose` takes it from a list.
    async function go(floor, who, code, choose) {
        await who.page.evaluate(() => window.told.splice(0));
        const by = random() < 0.12 ? "typed" : choose && random() < 0.4 && (await choose()) ? "chosen" : "";
        if (by === "typed") {
            await who.page.click("button[name=type]");
            await who.page.locator(".o_pan_field").fill(code);
            await who.page.locator(".o_pan_panel [name=ok]").click();
        } else if (!by) {
            await raw(who.page, code);
        }
        if (by) {
            Floor.byHand++;
            floor.note(`${who.name} by hand: ${by}`);
        }
        let text = await answer(who);
        while (await panel(who).count()) {
            const buttons = panel(who).locator(".btn-lg");
            const last = (await buttons.count()) - 1;
            // The code has several numbers in it: nobody says it is one.
            const most = /one number or several/.test(text) ? 0 : last - 1;
            const answer = random() < 0.6 ? int(0, most) : last;
            floor.note(`${who.name} ? ${text} -> ${await buttons.nth(answer).innerText()}`);
            text = await press(who, buttons.nth(answer));
        }
        return done(floor, who, code, text);
    }
    async function done(floor, who, code, text) {
        const [ops, known] = await who.page.evaluate(() => [window.pushed.splice(0), window.known.splice(0)]);
        known.forEach((uid) => floor.known.add(uid));
        floor.note(`${who.name} ${code} | ${text}${ops.length ? ` [${ops.map((op) => op.kind)}]` : ""}`);
        return {text, ops, good: !text.startsWith("wrong: ") && text !== "Nothing changed"};
    }

    // What was refused is on the screen, by name, and goes when somebody has read it.
    async function read(floor, who) {
        const waiting = () => who.page.evaluate((prefix) => {
            const keys = Object.keys(localStorage).filter((key) => key.startsWith(prefix));
            return keys.map((key) => JSON.parse(localStorage[key])).filter((entry) => entry.problem);
        }, OPS);
        const bars = who.page.locator(".o_pan_problems");
        for (let refused = await waiting(); refused.length; refused = await waiting()) {
            const [{op, name, problem}] = refused;
            const bar = bars.filter({hasText: problem.message.split("\n")[0]}).filter({hasText: name}).first();
            await bar.waitFor({timeout: 2000});
            const before = await bars.count();
            await bar.locator("button").click();
            await who.page.waitForFunction((count) => document.querySelectorAll(".o_pan_problems").length < count, before, {timeout: 2000}).catch(() => {});
            const left = (await waiting()).map((entry) => entry.op.uid);
            const gone = refused.find((entry) => !left.includes(entry.op.uid));
            if (!gone) {
                return "OK was pressed and it stays";
            }
            floor.refuse(gone.op.uid, `${op.kind}: ${problem.message}`);
        }
        return true;
    }

    async function settle(who) {
        for (let i = 0; i < 80; i++) {
            const left = await who.page.evaluate((prefix) => Object.keys(localStorage).some((key) => key.startsWith(prefix) && !JSON.parse(localStorage[key]).problem), OPS);
            if (!left) {
                return true;
            }
            const again = who.page.locator(".o_pan_offline button");
            if (await again.count()) {
                await again.click().catch(() => {});
            }
            await who.page.waitForTimeout(250);
        }
        return `${who.name}: scans still wait`;
    }

    // Search in a list that opens with this button, and take the one it is about. Not in it: closed again.
    async function choose(who, button, text, item, fresh = false) {
        const {page} = who;
        const opens = page.locator(`button[name=${button}]`);
        if (!(await opens.count())) {
            return false;
        }
        await opens.click();
        await page.locator(".o_pan_panel .o_pan_field").fill(text);
        await page.waitForSelector(`.o_pan_found[data-shown="${text}"]`);
        const found = page.locator(item);
        const other = page.locator(".o_pan_panel [name=new]");
        const isThere = (await found.count()) > 0;
        if (isThere || (fresh && (await other.count()))) {
            await (isThere ? found.first() : other).click();
            return true;
        }
        await page.locator(".o_pan_panel [aria-label=Close]").click();
        return false;
    }
    const lotOf = (who, name) => () => choose(who, "lot", name, `.o_pan_item:has(strong:text-is("${name}"))`, true);
    // From or to, as a worker chooses it: the first of the two that the screen proposes.
    const locationOf = (who, at) => () => choose(who, "location", shelves[at].barcode, `.o_pan_item[data-id="${shelves[at].id}"]`);

    // A product without a label: its name, how many, some of them by the box.
    async function add(floor, who, p) {
        await who.page.evaluate(() => window.told.splice(0));
        if (!(await choose(who, "add", p.name, `.o_pan_item[data-id="${p.id}"]`))) {
            return floor.note(`${who.name}: ${p.name} is not in the list`);
        }
        Floor.byHand++;
        let qty = 1;
        if (p.kind !== "serial") {
            const sheet = who.page.locator(".o_pan_panel[role=dialog]");
            await sheet.locator(".o_pan_typed").waitFor();
            if (p.box && random() < 0.6) {
                const boxes = int(1, 2);
                for (let i = 0; i < boxes; i++) {
                    await sheet.locator(`[data-pack="${w.dozen}"]`).click();
                }
                qty = boxes * 12;
            } else {
                qty = int(1, 6);
                await sheet.locator(`[data-key="${qty}"]`).click();
            }
            await sheet.locator("[name=ok]").click();
        }
        let text = await answer(who);
        while (await panel(who).count()) {
            text = await press(who, panel(who).locator(random() < 0.6 ? ".btn-lg >> nth=0" : "[name=no]"));
        }
        let result = await done(floor, who, `adds ${qty} of ${p.name}`, text);
        if (/^Now scan/.test(result.text)) {
            const lot = pick(p.lots);
            result = await go(floor, who, lot, lotOf(who, lot));
            if (!result.good || /^Now scan/.test(result.text)) {
                floor.nothing(result);
                return floor.nothing(await go(floor, who, "OBTUNDO"));
            }
        }
        floor.item(who, p, qty, result);
    }

    async function type(floor, who) {
        const rows = who.page.locator(".o_pan_row");
        if (!(await rows.count())) {
            return;
        }
        await rows.nth(int(0, (await rows.count()) - 1)).click();
        const sheet = who.page.locator(".o_pan_panel[role=dialog]");
        await sheet.waitFor({timeout: 500}).catch(() => {});
        if (!(await sheet.count())) {
            who.tapped = true; // it asks for the lot of this one first: a number is for that product now
            return floor.note(`${who.name} tapped a row, asked: ${await who.page.locator(".o_pan_message").innerText()}`);
        }
        const read_ = async (selector) => ((await sheet.locator(selector).count()) ? (await sheet.locator(selector).innerText()).trim() : "");
        const [name, place, shown] = [await read_(".o_pan_name"), await read_(".o_pan_keypad_place"), Number(await read_(".o_pan_typed strong"))];
        const cell = floor.cell(name, place);
        if (!cell) {
            await sheet.locator("[aria-label=Close]").click();
            return;
        }
        const fill = sheet.locator("[name=fill]");
        let qty = cell.p.kind === "serial" ? int(0, 1) : int(0, 14);
        const box = sheet.locator(`[data-pack="${w.dozen}"]`);
        if (cell.p.box && random() < 0.3) {
            // On top of what is there.
            qty = shown + 12;
            await box.click();
        } else if ((await fill.count()) && random() < 0.4) {
            qty = Number((await fill.innerText()).replace(/\D+/, ""));
            await fill.click();
        } else {
            for (const key of String(qty)) {
                await sheet.locator(`[data-key="${key}"]`).click();
            }
        }
        const label = `typed ${qty} over ${shown} of ${name} ${place}`;
        let text = await press(who, sheet.locator("[name=ok]"));
        while (await panel(who).count()) {
            const yes = random() < 0.6;
            text = await press(who, panel(who).locator(yes ? ".btn-lg >> nth=0" : "[name=no]"));
            floor.note(`? -> ${yes}`);
        }
        floor.typed(who, cell, qty, shown, await done(floor, who, label, text));
    }

    // What comes out of an order: never in stock before, with lots that nobody knows.
    async function makeMade(n) {
        const made = [];
        for (let i = 0; i < (random() < 0.4 ? 2 : 1); i++) {
            const kind = pick(["plain", "lot", "serial"]);
            const p = {...(await w.product(`made${kind}${n}x${i}`, {tracking: kind === "plain" ? "none" : kind})), kind, made: true};
            p.lots = {plain: [], lot: ["MA", "MB"], serial: ["MA", "MB", "MC", "MD", "ME"]}[kind].map((name) => `${name}${n}x${i}${tag}`);
            made.push(p);
        }
        return made;
    }

    // Something broke: one or two off, and not of what was scanned. Once it is `done`: of where the goods went.
    async function scrap(floor, who, p, isDone = false) {
        await who.page.evaluate(() => window.told.splice(0));
        if (!isDone) {
            await who.page.click("button[name=menu]");
        }
        await who.page.click("button[name=scrap]");
        await answer(who);
        // The number pad comes with the answer: that is not a question for go().
        const hear = async (code) => {
            await who.page.evaluate(() => window.told.splice(0));
            await raw(who.page, code);
            return answer(who);
        };
        let said_ = await hear(p.barcode);
        if (/^Now scan/.test(said_)) {
            said_ = await hear(pick(p.lots));
        }
        // In several places: which one.
        const places = who.page.locator(".o_pan_panel[role=alertdialog] .btn-lg:not([name=no])");
        if (/^(wrong: )?Where is/.test(said_)) {
            said_ = await press(who, places.nth(int(0, (await places.count()) - 1)));
        }
        const sheet = who.page.locator(".o_pan_panel[role=dialog]");
        const words = async (selector) => (await sheet.locator(selector).innerText()).trim();
        if (!(await sheet.count())) {
            floor.nothing(await done(floor, who, `scrap ${p.name}`, said_));
            if (isDone && (await who.page.locator("button[name=home]").count())) {
                return;
            }
            return floor.nothing(await go(floor, who, "OBTUNDO"));
        }
        const cell = floor.cell((await words(".o_pan_name")).replace("Scrap ", ""), await words(".o_pan_keypad_place"));
        cell.from.pack = !cell.from.pack || floor.isNamed(cell.from.pack) ? cell.from.pack : "new";
        const qty = int(1, 2);
        await sheet.locator(`[data-key="${qty}"]`).click();
        const label = `scrap ${qty} of ${p.name}`;
        let text = await press(who, sheet.locator("[name=ok]"));
        if (await panel(who).count()) {
            text = await press(who, panel(who).locator(random() < 0.7 ? ".btn-lg >> nth=0" : "[name=no]"));
        }
        floor.scrap(who, cell, qty, await done(floor, who, label, text));
    }

    // An order is validated with something made: so the count says all there is to say.
    async function makeOne(floor, products) {
        const [ann] = people;
        const main = products.find((p) => p.made);
        for (let i = 0; i < 8 && !Object.keys(floor.lotsOf((p) => p === main)).length; i++) {
            let result = await go(floor, ann, main.barcode);
            if (/^Now scan/.test(result.text)) {
                result = await go(floor, ann, main.lots[i % main.lots.length]);
            }
            floor.item(ann, main, 1, result);
            await settle(ann);
            await read(floor, ann);
            await inOrder(floor);
        }
    }

    // The server only tells in which order it took the scans, and what it refused.
    async function inOrder(floor) {
        const domain = [["uid", "in", floor.uids()]];
        floor.replay(await a.call("pan.barcode.scan", "search_read", [domain, ["uid", "result"]], {order: "id"}));
    }

    // The books of the order itself: what went in and what came out, per lot.
    async function orderIs(floor, products, {id}) {
        const main = products.find((p) => p.made);
        const [order] = await a.call("mrp.production", "read", [[id], ["state", "qty_produced", "lot_producing_ids"]]);
        const lines = async (field) => {
            const domain = [[`move_id.${field}`, "=", id], ["state", "=", "done"], ["location_dest_id.usage", "!=", "inventory"]];
            const all = {};
            for (const line of await a.call("stock.move.line", "search_read", [domain, ["product_id", "lot_id", "quantity_product_uom"]])) {
                const key = floor.key(line.product_id[0], line.lot_id && line.lot_id[1]);
                all[key] = Math.round(((all[key] || 0) + line.quantity_product_uom) * 100) / 100;
            }
            return all;
        };
        const lots = await a.call("stock.lot", "read", [order.lot_producing_ids, ["name"]]);
        const mine = floor.lotsOf((p) => p === main);
        const sum = Object.values(mine).reduce((total, qty) => total + qty, 0);
        const names = Object.keys(mine).map((key) => key.split(" ")[1]).filter(Boolean);
        return same(
            [order.state, order.qty_produced, lots.map((lot) => lot.name).sort(), await lines("raw_material_production_id"), await lines("production_id")],
            ["done", sum, names.sort(), floor.lotsOf((p) => !p.made), floor.lotsOf((p) => p.made)]
        );
    }

    // The office wants another number of them: that is not a scan, nothing that was made or used changes.
    async function otherQuantity(floor, order) {
        const qty = int(1, 9);
        const id = await a.create("change.production.qty", {mo_id: order.id, product_qty: qty});
        await a.call("change.production.qty", "change_prod_qty", [[id]]);
        floor.note(`office: ${qty} to make`);
        order.asked = qty;
    }

    // What was asked and not made waits in one backorder, with its part of the components.
    async function restIs(floor, products, order) {
        const made = Object.values(floor.lotsOf((p) => p === order.product)).reduce((total, qty) => total + qty, 0);
        const rest = Math.max(order.asked - made, 0);
        const domain = [["product_id", "=", order.product.id], ["id", "!=", order.id]];
        const others = await a.call("mrp.production", "search_read", [domain, ["product_qty", "qty_producing", "move_raw_ids"]]);
        const got = [];
        for (const other of others) {
            const moves = await a.call("stock.move", "read", [other.move_raw_ids, ["product_id", "product_uom_qty"]]);
            const needs = Object.fromEntries(moves.map((move) => [move.product_id[0], move.product_uom_qty]));
            got.push([other.product_qty, other.qty_producing, needs]);
        }
        const needs = Object.fromEntries(Object.entries(order.per).map(([id, qty]) => [id, qty * rest]));
        return same(got, rest ? [[rest, 0, needs]] : []);
    }

    async function step(floor, who, mode, products, state) {
        const [p, dice] = [pick(products), random()];
        if (state.dropping && random() < 0.15) {
            const [ann] = people;
            await ann.page.unroute(SAVE);
            await ann.page.unroute(FIND);
            state.off = state.off ? "" : pick(["off", "answers lost", "slow"]);
            if (state.off === "slow") {
                await ann.page.route(SAVE, slowly);
                await ann.page.route(FIND, slowly);
            } else if (state.off) {
                await ann.page.route(SAVE, state.off === "off" ? cut : lose);
            }
            floor.note(`network: ${state.off || "on"}`);
        }
        if (p.kind === "plain" && (mode === "in" || mode === "count") && dice < 0.12) {
            return burst(floor, who, p, int(2, 8));
        }
        if (["mrp", "out", "int", "batch"].includes(mode) && !p.made && p.kind !== "serial" && dice > (mode === "mrp" ? 0.5 : 0.46) && dice < 0.55) {
            return scrap(floor, who, p);
        }
        if (dice < 0.08) {
            return add(floor, who, p);
        }
        if (dice < 0.22) {
            const items = several(mode, p, products);
            if (items) {
                const front = mode === "in" || mode === "count" || random() < 0.7 || who.tapped;
                who.tapped = false;
                const code = items.flatMap(([q, lot], at) => [...(lot && (at ? items[at - 1][0] === q : !front) ? [] : [q.barcode]), ...(lot ? [lot] : [])]);
                return floor.several(who, items, await go(floor, who, code.join(",")));
            }
        }
        if (dice < 0.55) {
            const boxed = p.box && random() < 0.25;
            who.tapped = false;
            let result = await go(floor, who, boxed ? p.box : p.barcode);
            if (/^Now scan/.test(result.text)) {
                const lot = pick(p.lots);
                result = await go(floor, who, lot, lotOf(who, lot));
                if (!result.good || /^Now scan/.test(result.text)) {
                    floor.nothing(result);
                    return floor.nothing(await go(floor, who, "OBTUNDO"));
                }
            }
            return floor.item(who, p, boxed ? 12 : 1, result);
        }
        if (dice < 0.67) {
            if (mode === "count") {
                const inside = [...floor.packs].filter(([, pack]) => pack.place === "Shelf A").map(([name]) => name);
                return floor.counting(who, await go(floor, who, pick([...inside, shelves.A.barcode])));
            }
            const at = pick(["A", "B", "C"]);
            return floor.location(who, `Shelf ${at}`, await go(floor, who, shelves[at].barcode, locationOf(who, at)));
        }
        if (dice < 0.77) {
            const known = [...floor.packs.keys()];
            if (mode === "count" || (!known.length && mode === "out")) {
                return;
            }
            const code = pick([...known, ...known, `PACK-N${int(1, 2)}${floor.n}x${tag}`, "OBTPACK"]);
            return floor.package(who, code, await go(floor, who, code));
        }
        if (dice < 0.86) {
            return type(floor, who);
        }
        if (dice < 0.96) {
            return floor.undo(who, await go(floor, who, "OBTUNDO"));
        }
        if (floor.requested && random() < 0.3) {
            // The menu, and the box in it.
            await who.page.click("button[name=menu]");
            await who.page.click("input[name=whole]");
            const worker = floor.workers.get(who);
            worker.whole = !worker.whole;
            await who.page.waitForTimeout(100);
            return floor.note(`${who.name} counts ${worker.whole ? "the entire location" : "what was requested"}`);
        }
        const leaves = random() < 0.5 && !(await panel(who).count());
        if (leaves) {
            await raw(who.page, "OBTHOME");
            await who.page.getByText("Scan a transfer, product").waitFor();
            await raw(who.page, floor.code);
            await who.page.locator(".o_pan_footer, button[name=count]").first().waitFor();
            const open = who.page.locator("button[name=count]"); // a location: count it, or see what is there
            if (await open.count()) {
                await open.click();
                floor.workers.get(who).whole = true;
            }
        } else {
            await who.page.reload();
        }
        await who.page.waitForSelector(".o_pan_footer");
        await who.page.evaluate(() => window.pushed.splice(0));
        floor.note(`${who.name} ${leaves ? "leaves and comes back" : "reloads"}`);
    }

    // What is in one code: serial numbers, and what comes in or is counted also with other products. Sometimes one twice.
    function several(mode, p, products) {
        const mixed = mode === "in" || mode === "count";
        if (p.kind !== "serial" && !(mixed && !p.made)) {
            return null;
        }
        const list = [];
        for (const q of mixed && random() < 0.5 ? products : [p]) {
            const from = q.kind === "serial" ? int(0, 2) : 0;
            for (let i = 0; i < int(2, 4); i++) {
                list.push([q, q.kind === "serial" ? q.lots[(from + i) % q.lots.length] : q.lots.length ? pick(q.lots) : ""]);
            }
        }
        return random() < 0.1 ? [...list, list.at(-1)] : list;
    }

    // As fast as a scanner goes, without looking. When a question comes, what is scanned after it does not count.
    async function burst(floor, who, p, times) {
        await who.page.evaluate(() => window.told.splice(0));
        await raw(who.page, ...Array(times).fill(p.barcode));
        await who.page.waitForTimeout(150); // the last one can still be on its way
        let text = await answer(who);
        const asked = await panel(who).count();
        if (asked) {
            text = await press(who, panel(who).locator("[name=no]"));
        }
        const result = await done(floor, who, `${times} x ${p.barcode}`, text);
        if (!asked && result.ops.length !== times) {
            floor.fail(`${times} scans of ${p.name} in a row, ${result.ops.length} counted, "${text}"`);
        }
        // The first of them can be refused before the last is scanned: then the line counts without those.
        const refused = await who.page.locator(".o_pan_problems").count();
        for (const op of result.ops) {
            floor.item(who, p, 1, {text: asked ? `${p.name}: ` : text, ops: [op], good: true}, refused || op !== result.ops.at(-1));
        }
    }

    // The rows say what the floor knows: per product, on every screen, also what a colleague did.
    async function shows(floor, who) {
        const read_ = () =>
            who.page.locator(".o_pan_row").evaluateAll((rows) => rows.map((row) => [Number(row.dataset.product), Number(row.querySelector(".o_pan_qty").innerText)]));
        let got;
        for (let i = 0; i < 50; i++) {
            const shown = {};
            (await read_()).forEach(([id, qty]) => qty && (shown[id] = Math.round(((shown[id] || 0) + qty) * 100) / 100));
            got = same(shown, floor.done());
            if (got === true) {
                return true;
            }
            await who.page.waitForTimeout(250);
        }
        return got;
    }

    // Counting what was requested: those products and what was counted besides, nothing else.
    async function lists(floor, who, moved) {
        const shown = await who.page.locator(".o_pan_row").evaluateAll((rows) => rows.map((row) => Number(row.dataset.product)));
        const wanted = floor.toSee(who);
        // The last one can have been sold.
        return moved ? shown.every((id) => wanted.includes(id)) : same(shown.sort(), wanted.sort());
    }

    async function validate(floor, mode, state) {
        const [ann] = people;
        const {page} = ann;
        if (await page.locator(".o_pan_current .text-danger").count()) {
            await go(floor, ann, "OBTUNDO");
        }
        const before = await counter(ann);
        await page.click(".o_pan_footer button[name=validate]");
        for (let i = 0; i < 6; i++) {
            const answered = (count) => {
                const told = document.querySelector(".o_pan_message.text-bg-danger");
                return document.querySelector("button[name=home], .o_pan_panel") || (told && told.dataset.count !== count && !document.querySelector("button[name=validate]").disabled);
            };
            await page.waitForFunction(answered, before, {timeout: 40000});
            const buttons = panel(ann).locator(".btn-lg");
            if (!(await buttons.count())) {
                break;
            }
            const labels = await buttons.allInnerTexts();
            const at = Math.max(labels.indexOf("Only What Was Scanned"), labels.indexOf("Keep my Count"), labels.indexOf("Set to 0") > 0 && state.zero ? labels.indexOf("Set to 0") : 0, 0);
            floor.note(`validate: ${labels[at]}`);
            state.zeroed ||= labels[at] === "Set to 0";
            await buttons.nth(at).click();
            await page.waitForTimeout(150);
        }
        return (await page.locator("button[name=home]").count()) ? true : `not validated: ${await said(page)}`;
    }

    async function sequence(n) {
        const mode = pick(modes);
        const transfer = mode === "company" ? "in" : mode;
        const products = await makeProducts(mode, n);
        shelves = w.shelves;
        if (mode === "count") {
            // A shelf with nothing of the documents before.
            const barcode = `${w.code}-CNT-${n}`;
            shelves = {...shelves, A: {id: await a.create("stock.location", {name: "Shelf A", location_id: w.stock, barcode}), barcode}};
        }
        const floor = new Floor(n, transfer, owner, products);
        const [ann, bob] = people;
        const state = {dropping: random() < 0.35 || mode === "company", off: "", zero: random() < 0.4};
        const wrong = [];
        const expect = (what, got) => got !== true && wrong.push(`${what}: ${got}`);
        try {
            if (!["in", "company"].includes(mode)) {
                await fill(floor, products, n);
            }
            if (mode === "mrp") {
                products.push(...(await makeMade(n)));
            }
            let first = null;
            if (mode === "company") {
                // Work of one company waits on the device while the next is opened.
                const p = await w.product(`first${n}`);
                const t = await w.transfer("in", [[p, 9]]);
                await openAt(ann, t.path);
                await ann.page.route(SAVE, (route) => route.abort("connectionreset"));
                const qty = int(1, 4);
                for (let i = 0; i < qty; i++) {
                    await scanned(ann.page, p.barcode);
                }
                first = {t, p, qty};
                state.off = "off";
                await ann.page.evaluate(() => window.pushed.splice(0));
            }
            const doc = mode === "company" ? await second(products) : await makeDocument(mode, products, floor);
            floor.code ||= mode === "count" ? shelves.A.barcode : (await a.call("stock.picking", "read", [[doc.ids[0]], ["name"]]))[0].name;
            floor.names = doc.names || [];
            people.forEach((who) => (who.tapped = false));
            await openAt(ann, doc.path, mode === "company" ? String(company) : String(home));
            const who = [ann];
            if (mode !== "company" && random() < 0.3) {
                await openAt(bob, doc.path);
                who.push(bob);
            }
            floor.start(who, `${mode}, ${who.length} people`);
            const moved = mode === "count" && random() < 0.4 ? int(2, 8) : -1;
            const steps = int(6, 20);
            const office = mode === "mrp" && random() < 0.3 ? int(2, 8) : -1;
            for (let k = 0; k < steps; k++) {
                if (k === moved) {
                    await somebodyTakes(floor, products);
                }
                if (k === office) {
                    await otherQuantity(floor, doc.order);
                }
                const worker = pick(who);
                await step(floor, worker, transfer, products, state);
                expect("refused", await read(floor, worker));
            }
            await ann.page.unroute(SAVE);
            await ann.page.unroute(FIND);
            for (const worker of who) {
                expect("sending", await settle(worker));
                await worker.page.waitForTimeout(100);
                expect("refused", await read(floor, worker));
            }
            await inOrder(floor);
            if (doc.order) {
                await makeOne(floor, products);
            }
            wrong.push(...floor.wrong);
            for (const worker of who) {
                expect(`${worker.name}'s screen`, await shows(floor, worker));
                if (floor.requested) {
                    expect(`${worker.name}'s rows`, await lists(floor, worker, moved >= 0));
                }
            }
            if (first) {
                expect("first company", same(await w.booked(first.t), {[first.p.id]: first.qty}));
            }
            if (floor.hasWork()) {
                expect("validate", await validate(floor, transfer, state));
                if (["in", "int"].includes(mode) && !wrong.length) {
                    for (const p of products.filter((one) => one.kind !== "serial")) {
                        await scrap(floor, ann, p, true);
                    }
                    expect("sending", await settle(ann));
                    expect("refused", await read(floor, ann));
                    await inOrder(floor);
                }
            }
            if (doc.order) {
                expect("the order", await orderIs(floor, products, doc.order));
            }
            if (doc.order && !wrong.length) {
                expect("the backorder", await restIs(floor, products, doc.order));
            }
            if (floor.requested && moved < 0) {
                expect("still requested", same(await toCount(ann), floor.left(ann, state.zeroed)));
            }
            for (const p of products) {
                expect(`stock of ${p.name}`, same(await stockOf(floor, p, mode), floor.expected(p, state.zeroed, ann)));
            }
            for (const [name, qty] of Object.entries(floor.perTransfer())) {
                const lines = await a.call("stock.move.line", "search_read", [[["picking_id.name", "=", name], ["state", "=", "done"], ["move_id.scrap_id", "=", false]], ["quantity_product_uom"]]);
                expect(name, same(lines.reduce((sum, line) => sum + line.quantity_product_uom, 0), qty));
            }
            const boxes = floor.perBox();
            if (boxes) {
                Floor.boxed += floor.boxes.size ? 1 : 0;
                expect("boxes", same(await sent(floor, doc.ids), boxes));
            }
            for (const [name, parent] of floor.nested()) {
                const [pack] = await a.call("stock.package", "search_read", [[["name", "=", name]], ["parent_package_id"]]);
                expect(`${name} is on`, same(pack.parent_package_id && pack.parent_package_id[1].split(" > ").at(-1), parent));
            }
            for (const {name, u} of who.map((worker) => people.find((one) => one === worker))) {
                const errors = u.errors.splice(0).filter((line) => !/net::ERR_|Failed to (load resource|fetch)|ConnectionLostError/.test(line));
                expect(`${name}'s browser`, errors.join(" | ") || true);
            }
        } catch (error) {
            const details = ann.page.getByText("See technical details");
            await details.click({timeout: 1000}).catch(() => {});
            const shown = await ann.page.locator("body").innerText().catch(() => "");
            const errors = people.flatMap(({u}) => u.errors.splice(0));
            wrong.push(`errors: ${errors.join(" | ")}`, `stopped: ${String(error.message).split("\n")[0]}; on the screen: ${shown.slice(0, 200).replace(/\n+/g, " | ")}`);
        }
        if (wrong.length) {
            console.log(`     document ${n} (SEED ${process.env.SEED || 7})\n       ${[...wrong, "--", ...floor.notes].join("\n       ")}`);
            for (const {page} of people) {
                await page.unroute(SAVE).catch(() => {});
                await page.unroute(FIND).catch(() => {});
                await page.evaluate(() => localStorage.clear()).catch(() => {});
            }
        }
        return wrong.length ? 1 : 0;
    }

    async function second(products) {
        const move = (p) => [0, 0, {product_id: p.id, product_uom_qty: int(1, 9), product_uom: w.unit, location_id: w.vendors, location_dest_id: other.lot_stock_id[0], company_id: company}];
        const id = await a.create("stock.picking", {picking_type_id: other.in_type_id[0], location_id: w.vendors, location_dest_id: other.lot_stock_id[0], company_id: company, move_ids: products.map(move)});
        await a.call("stock.picking", "action_confirm", [[id]]);
        return {ids: [id], path: `odoo/barcode?screen=stock.picking-${id}`};
    }

    // Somebody else delivers a few pieces while they are counted.
    async function somebodyTakes(floor, products) {
        const p = products.find((product) => product.kind === "plain");
        if (p) {
            const move = [0, 0, {product_id: p.id, product_uom_qty: 1, location_id: shelves.A.id, location_dest_id: w.customers}];
            const id = await a.create("stock.picking", {picking_type_id: w.out, location_id: shelves.A.id, location_dest_id: w.customers, move_ids: [move]});
            await a.call("stock.picking", "action_confirm", [[id]]);
            const moves = await a.call("stock.move", "search", [[["picking_id", "=", id]]]);
            await a.call("stock.move", "write", [moves, {quantity: 1, picked: true}]);
            await a.call("stock.picking", "button_validate", [[id]]);
            floor.take(p, "Shelf A", 1);
        }
    }

    // What left with each transfer, and in which box.
    async function sent(floor, ids) {
        const domain = [["picking_id", "in", ids], ["state", "=", "done"], ["quantity", "!=", 0]];
        const all = {};
        for (const line of await a.call("stock.move.line", "search_read", [domain, ["picking_id", "product_id", "lot_id", "result_package_id", "quantity_product_uom"]])) {
            const pack = line.result_package_id ? line.result_package_id[1].split(" > ").at(-1) : "";
            const key = floor.key(floor.transfers.get(line.picking_id[0]), line.product_id[0], line.lot_id && line.lot_id[1], pack && (floor.isNamed(pack) ? pack : "new"));
            all[key] = Math.round(((all[key] || 0) + line.quantity_product_uom) * 100) / 100;
        }
        return all;
    }

    // What is in stock; packages that the worker gave no name are "new".
    async function stockOf(floor, p, mode) {
        const top = mode === "company" ? other.lot_stock_id[0] : w.stock;
        const domain = [["product_id", "=", p.id], ["location_id", "child_of", top], ["quantity", "!=", 0]];
        const quants = await a.call("stock.quant", "search_read", [domain, ["location_id", "lot_id", "package_id", "owner_id", "quantity"]]);
        const all = {};
        for (const quant of quants) {
            const [lot, pack, own] = ["lot_id", "package_id", "owner_id"].map((name) => (quant[name] ? quant[name][1].split(" > ").at(-1) : ""));
            const key = floor.key(quant.location_id[1].split("/").at(-1), lot, pack && (floor.isNamed(pack) ? pack : "new"), own);
            all[key] = Math.round(((all[key] || 0) + quant.quantity) * 100) / 100;
        }
        return Object.fromEntries(Object.entries(all).filter(([, qty]) => qty));
    }

    await check("Z01", `${total} random documents: the stock is what was scanned`, async () => {
        let bad = 0;
        for (let n = 0; n < total; n++) {
            bad += await sequence(n);
            if (n % 25 === 24 || process.env.VERBOSE) {
                console.log(`     ${n + 1} documents, ${Floor.scans} scans (${Floor.several} with several in one code, ${Floor.byHand} by hand), ${Floor.scraps} scrapped, ${Floor.refused} refused later, ${Floor.boxed} batches with boxes, ${bad} wrong`);
            }
        }
        for (const {u} of people) {
            await u.close();
        }
        a.context = {};
        return same(bad, 0);
    });
};
