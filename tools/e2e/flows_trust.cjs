// Copyright 2026 Pantalytics
// License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
// The screen says what was booked, where and for whom; when in doubt it asks or refuses.
const {BASE, RUN, Session, check, open: browser, scan, scanned, said} = require("./lib.cjs");
const {same} = require("./data.cjs");
const SAVE = "**/pan.barcode/save";
const cut = (route) => route.abort("internetdisconnected");

module.exports = async ({w, u, picker, shot, press, finish, open}) => {
    const {page, context} = u;
    const a = w.admin;
    const start = async (tab, path) => {
        await tab.goto("about:blank");
        await tab.goto(`${BASE}/${path}`);
        await tab.waitForSelector(".o_pan_footer");
    };
    const until = async (get, expected) => {
        let got;
        for (let i = 0; i < 60; i++) {
            got = same(await get(), expected);
            if (got === true) {
                return true;
            }
            await page.waitForTimeout(250);
        }
        return got;
    };
    const booked = (transfer, expected) => until(() => w.booked(transfer), expected);
    const problems = page.locator(".o_pan_problems");
    const shelf = async (name) => {
        const barcode = `${w.code}-${name}`;
        return {id: await a.create("stock.location", {name, location_id: w.stock, barcode}), barcode, path: ""};
    };
    const count = async (tab, place) => start(tab, `odoo/barcode?screen=stock.location-${place.id}`);
    const pack = (name, more = {}) => a.create("stock.package", {name: `${name}-${RUN}`, ...more});
    const batch = async (...transfers) => {
        const id = await a.create("stock.picking.batch", {picking_type_id: w.out, picking_ids: [[6, 0, transfers.map((t) => t.id)]]});
        await a.call("stock.picking.batch", "action_confirm", [[id]]);
        return {id, path: `odoo/barcode?screen=stock.picking.batch-${id}`};
    };
    const mate = await w.person("mate");
    const v = await browser(mate.login, {phone: true});

    await check("T01 T07", "a refused scan: OK takes the bar away, Undo leaves the piece of the other, Validate works", async () => {
        const x = await w.product("Opal");
        const t = await w.transfer("in", [[x, 1]]);
        await open(t);
        await start(v.page, t.path);
        await scan(v.page, x.barcode);
        await booked(t, {[x.id]: 1});
        await scan(page, x.barcode);
        await problems.waitFor();
        await scanned(page, "OBTUNDO");
        await u.settle(600);
        const left = await w.booked(t);
        await problems.locator("button").click();
        await page.waitForTimeout(200);
        const bars = await problems.count();
        await finish();
        return same([left, bars, await w.total(x)], [{[x.id]: 1}, 0, 1]);
    });
    await check("T02", "a package of ten for two deliveries of five: refused, nothing booked", async () => {
        const x = await w.product("Onyx");
        await w.put(x, 10, {pack: await pack("TEN")});
        const t = [await w.transfer("out", [[x, 5]]), await w.transfer("out", [[x, 5]])];
        await open(await batch(...t));
        const text = await scanned(page, `TEN-${RUN}`);
        await u.settle(400);
        return same([text, await w.booked(t[0]), await w.booked(t[1])], [`wrong: TEN-${RUN} does not fit one transfer. Scan what is in it.`, {}, {}]);
    });
    await check("T03", "typing on the row of a location: taken from there, and the keypad says so", async () => {
        const x = await w.product("Jade");
        await w.put(x, 5, {at: w.shelves.A.id});
        await w.put(x, 5, {at: w.shelves.B.id});
        const t = await w.transfer("out", [[x, 10]]);
        await open(t);
        await page.locator(".o_pan_row", {hasText: "Shelf B"}).click();
        const place = await page.locator(".o_pan_keypad_place").innerText();
        await shot("keypad");
        await page.click('[data-key="4"]');
        await page.click(".o_pan_panel button[name=ok]");
        await booked(t, {[x.id]: 4});
        await press("validate");
        await page.click(".o_pan_panel .btn-primary");
        await page.waitForSelector("button[name=home]");
        return same([/Shelf B/.test(place), await w.stockOf(x)], [true, {"Shelf A": 5, "Shelf B": 1}]);
    });
    await check("T04", "after Undo a product goes on with its own lot", async () => {
        const [x, y] = [await w.product("Rice", {tracking: "lot"}), await w.product("Corn", {tracking: "lot"})];
        const t = await w.transfer("in", [[x, 5], [y, 5]]);
        await open(t);
        await scan(page, x.barcode, `RI-${RUN}`, y.barcode);
        await scanned(page, `CO-${RUN}`);
        await scanned(page, "OBTUNDO");
        const next = await scanned(page, x.barcode);
        const lot = /Now scan/.test(next) ? await scanned(page, `RI-${RUN}`) : next;
        return same([lot.includes(`RI-${RUN}`), await booked(t, {[`${x.id} RI-${RUN}`]: 2})], [true, true]);
    });
    await check("T05", "a pallet with two boxes: one scan, everything goes, and stays on it", async () => {
        const x = await w.product("Tile");
        const pallet = await pack("PALLET");
        const boxes = [await pack("BOX1", {parent_package_id: pallet}), await pack("BOX2", {parent_package_id: pallet})];
        await w.put(x, 3, {pack: boxes[0]});
        await w.put(x, 4, {pack: boxes[1]});
        const t = await w.transfer("out", [[x, 7]]);
        await open(t);
        const text = await scanned(page, `PALLET-${RUN}`);
        await finish();
        const read = await a.call("stock.package", "read", [boxes, ["parent_package_id", "location_id"]]);
        const on = read.map((one) => [one.parent_package_id[0], one.location_id[0]]);
        return same([text, await w.stockOf(x), on], [`PALLET-${RUN}: everything in it`, {}, [[pallet, w.customers], [pallet, w.customers]]]);
    });
    await check("T06", "counted offline while goods left: asked, not put back", async () => {
        const place = await shelf("Trust 6");
        const x = await w.product("Pipe");
        await w.put(x, 5, {at: place.id});
        await count(page, place);
        await page.route(SAVE, cut);
        await scan(page, ...Array(4).fill(x.barcode));
        await scanned(page, x.barcode);
        const t = await w.transfer("out", [[x, 2]]);
        await a.call("stock.picking", "button_validate", [[t.id]]);
        await page.unroute(SAVE);
        await page.waitForSelector(".o_pan_offline", {state: "detached"});
        await press("validate");
        await page.waitForSelector(".o_pan_panel");
        const [text, stock] = [await page.locator(".o_pan_panel").innerText(), await w.total(x)];
        await page.locator(".o_pan_panel button", {hasText: "Count Again"}).click();
        await u.settle(500);
        await scan(page, x.barcode, x.barcode);
        await scanned(page, x.barcode);
        await finish();
        return same([text.includes(x.name), stock, await w.total(x)], [true, 3, 3]);
    });
    await check("T08", "scans of who was logged in before: named, not booked by the next, booked once by their own", async () => {
        const x = await w.product("Lamp");
        const t = await w.transfer("in", [[x, 9]]);
        const own = await browser(picker.login, {phone: true});
        await start(own.page, t.path);
        await own.page.route(SAVE, cut);
        await scan(own.page, x.barcode, x.barcode);
        await own.page.waitForSelector(".o_pan_offline");
        const login = async (name) => {
            const {cookies} = await new Session().login(name);
            await own.page.goto("about:blank");
            await own.context.clearCookies();
            await own.context.addCookies([{name: "session_id", value: cookies.session_id, url: BASE}]);
        };
        await own.page.unroute(SAVE);
        await login(mate.login);
        await start(own.page, t.path);
        const text = await own.page.locator(".o_pan_others").innerText();
        await scanned(own.page, x.barcode);
        const one = await booked(t, {[x.id]: 1});
        await own.page.waitForTimeout(1500);
        const still = await w.booked(t);
        await login(picker.login);
        await start(own.page, t.path);
        const all = await booked(t, {[x.id]: 3});
        const bar = await own.page.locator(".o_pan_others").count();
        await own.close();
        return same([/picker .*: 2 scans wait/.test(text), one, still, all, bar], [true, true, {[x.id]: 1}, true, 0]);
    });
    await check("T10", "products, a package, then a location: the package goes there", async () => {
        const [x, y] = [await w.product("Vase"), await w.product("Bowl")];
        const t = await w.transfer("in", [[x, 2], [y, 1]]);
        await open(t);
        await scan(page, x.barcode, x.barcode);
        await scanned(page, `PACK-V${RUN}`);
        await scanned(page, w.shelves.A.barcode);
        await scanned(page, y.barcode);
        await scanned(page, "OBTPACK");
        await scanned(page, w.shelves.B.barcode);
        await finish();
        const [key] = Object.keys(await w.stockOf(y));
        return same([await w.stockOf(x), key.startsWith("Shelf B ")], [{[`Shelf A PACK-V${RUN}`]: 2}, true]);
    });
    await check("T11", "one serial number on two receipts, and on two shelves: said where it is", async () => {
        const x = await w.product("Meter", {tracking: "serial"});
        const t = [await w.transfer("in", [[x, 1]]), await w.transfer("in", [[x, 1]])];
        for (const one of t) {
            await open(one);
            await scanned(page, x.barcode);
            await scanned(page, `ME-${RUN}`);
            await booked(one, {[`${x.id} ME-${RUN}`]: 1});
        }
        await finish();
        await open(t[0]);
        await press("validate");
        await page.waitForFunction(() => document.querySelector(".o_pan_message.text-bg-danger"));
        const text = await said(page);
        const place = await shelf("Trust 11");
        await count(page, place);
        await scanned(page, x.barcode);
        const asked = await scanned(page, `ME-${RUN}`);
        return same([text.includes(`ME-${RUN}`), await w.total(x), /ME-.* is in .*Stock/.test(asked)], [true, 1, true]) === true || [text, asked].join(" | ");
    });
    await check("T13", "the browser is killed after a scan, then a location: that scan goes there", async () => {
        const x = await w.product("Rope");
        const t = await w.transfer("in", [[x, 2]]);
        const tab = await context.newPage();
        await start(tab, t.path);
        await scanned(tab, x.barcode);
        await booked(t, {[x.id]: 1});
        await tab.close({runBeforeUnload: false});
        await open(t);
        const text = await scanned(page, w.shelves.C.barcode);
        await press("validate");
        await page.click(".o_pan_panel .btn-primary");
        await page.waitForSelector("button[name=home]");
        return same([/^1 scans put in/.test(text), await w.stockOf(x)], [true, {"Shelf C": 1}]);
    });
    await check("T14", "a code that is still looked up: shown as waiting, and there after a reload", async () => {
        const [x, y] = [await w.product("Sand"), await w.product("Clay")];
        const t = await w.transfer("in", [[x, 5]]);
        await open(t);
        const asked = [];
        await page.route("**/pan.barcode/find", (route) => void asked.push(route)); // no answer
        await scan(page, y.barcode, x.barcode);
        await page.waitForSelector('.o_pan_message[data-waiting="2"]');
        const text = await page.locator(".o_pan_message").innerText();
        const good = await page.locator(".o_pan_message.text-bg-success").count();
        // What a reload does, but slower: the page is told, its requests are cut, and then it goes.
        await page.evaluate(() => window.dispatchEvent(new Event("beforeunload")));
        await Promise.all(asked.map((route) => route.abort()));
        await page.waitForTimeout(300);
        await page.unroute("**/pan.barcode/find");
        await page.reload();
        await page.waitForSelector(".o_pan_panel");
        await page.click(".o_pan_panel button[name=no]");
        // The product after it was scanned while the question was open: told, not counted.
        const [now, later] = [await w.booked(t), await scanned(page, x.barcode)];
        return same([/2 scans waiting/.test(text), good, now, later.startsWith(x.name), await booked(t, {[x.id]: 1})], [true, 0, {}, true, true]);
    });
    await check("T15", "opened while the scans before are still being booked: they are in hand, once", async () => {
        const x = await w.product("Plum");
        const t = await w.transfer("in", [[x, 9]]);
        await open(t);
        await page.route(SAVE, cut);
        await scan(page, x.barcode);
        await scanned(page, x.barcode);
        await page.waitForSelector(".o_pan_offline");
        await page.unroute(SAVE);
        const later = (ms) => new Promise((done) => setTimeout(done, ms));
        await page.route(SAVE, async (route) => {
            await later(4500);
            await route.continue().catch(() => {});
        });
        await page.route("**/pan.barcode/open_document", async (route) => {
            const response = await route.fetch(); // what the server knew then
            await later(3500);
            await route.fulfill({response}).catch(() => {});
        });
        await page.reload();
        await page.waitForSelector(".o_pan_footer");
        const shown = await page.locator(".o_pan_row .o_pan_qty").innerText();
        const text = await scanned(page, w.shelves.A.barcode);
        await page.unroute(SAVE);
        await page.unroute("**/pan.barcode/open_document");
        return same([shown, text.startsWith("2 scans put in")], ["2", true]);
    });
    await check("T20", "without a network and reloaded, with products the transfer does not have: still there", async () => {
        const [x, box] = [await w.product("Fig"), await pack("FIG")];
        await w.put(x, 5, {at: w.shelves.A.id});
        await w.put(await w.product("Date"), 5, {at: w.shelves.A.id, pack: box});
        const id = await a.create("stock.picking", {picking_type_id: w.int, location_id: w.stock, location_dest_id: w.stock});
        await open({path: `odoo/barcode?screen=stock.picking-${id}`});
        await page.route(SAVE, cut);
        await scanned(page, `FIG-${RUN}`);
        await scan(page, x.barcode);
        await scanned(page, x.barcode);
        await scanned(page, w.shelves.B.barcode);
        await page.reload();
        await page.waitForSelector(".o_pan_footer");
        const shown = (await page.locator(".o_pan_row .o_pan_qty").allInnerTexts()).sort();
        const next = await scanned(page, x.barcode);
        await page.unroute(SAVE);
        const got = await booked({id}, {[x.id]: 3, [x.id + 1]: 5});
        return same([shown, next.startsWith(`${x.name}: 3 Units`), got], [["2", "5"], true, true]);
    });
    await check("T21", "a scan is refused a moment after the next one: both are on the screen", async () => {
        const [x, y] = [await w.product("Lime"), await w.product("Kiwi")];
        await open(await w.transfer("in", [[x, 5], [y, 5]]));
        let refuse;
        const first = new Promise((done) => (refuse = done));
        await page.route(SAVE, async (route) => {
            const {id: call, params} = route.request().postDataJSON();
            const results = params.args[2].map(({uid}) => ({uid, ok: false, code: "gone", message: "No more Lime."}));
            refuse(() => route.fulfill({json: {jsonrpc: "2.0", id: call, result: {results}}}));
        }, {times: 1});
        await scanned(page, x.barcode);
        const answer = await first;
        const text = await scanned(page, y.barcode);
        await answer();
        await page.waitForSelector(".o_pan_problems");
        const [line, bar] = [await said(page), await page.locator(".o_pan_problems").innerText()];
        await page.locator(".o_pan_problems button").click();
        return same([line, line === text, bar.includes("No more Lime.")], [`${y.name}: 1 / 5 Units`, true, true]);
    });
    // From the first screen to a transfer, back, and to the same transfer again, without a reload.
    const enter = async (id) => {
        await page.getByText("Scan a transfer, product").waitFor();
        await scan(page, await a.get("stock.picking", id, "name"));
        await page.waitForSelector(".o_pan_footer");
    };
    const begin = async (id) => {
        await page.goto("about:blank");
        await page.goto(`${BASE}/odoo/barcode`);
        await enter(id);
    };
    const slowly = (url, ms) =>
        page.route(url, async (route) => {
            const response = await route.fetch();
            await new Promise((done) => setTimeout(done, ms));
            await route.fulfill({response}).catch(() => {});
        });
    await check("T22", "left and opened again before the server answered: the screen shows what was booked", async () => {
        const x = await w.product("Pear");
        const t = await w.transfer("in", [[x, 9]]);
        await begin(t.id);
        await slowly(SAVE, 5000);
        await scanned(page, x.barcode);
        await page.goBack();
        await enter(t.id);
        await page.waitForTimeout(3000);
        await page.unroute(SAVE);
        const shown = () => page.locator(".o_pan_row .o_pan_qty").innerText();
        const one = await until(shown, "1");
        await scanned(page, x.barcode);
        return same([one, await shown(), await booked(t, {[x.id]: 2})], [true, "2", true]);
    });
    await check("T23", "left while a code is looked up and opened again: counted once", async () => {
        const x = await w.product("Date");
        const id = await a.create("stock.picking", {picking_type_id: w.in, location_id: w.vendors, location_dest_id: w.stock});
        await begin(id);
        await slowly("**/pan.barcode/find", 2500);
        await scan(page, x.barcode);
        await page.waitForSelector('.o_pan_message[data-waiting="1"]');
        await page.goBack();
        await enter(id);
        const got = await booked({id}, {[x.id]: 1});
        await page.waitForTimeout(3500);
        const twice = await w.booked({id});
        // And without coming back.
        await scan(page, (await w.product("Sloe")).barcode);
        await page.goBack();
        const all = await until(async () => Object.values(await w.booked({id})), [1, 1]);
        await page.unroute("**/pan.barcode/find");
        return same([got, twice, all], [true, {[x.id]: 1}, true]);
    });
    await check("T24", "booked, the answer lost, and the transfer opened again: the screen counts it once", async () => {
        const x = await w.product("Mango");
        const t = await w.transfer("in", [[x, 9]]);
        await open(t);
        await page.route(SAVE, async (route) => {
            await route.fetch().catch(() => {});
            await cut(route).catch(() => {});
        });
        await scan(page, x.barcode);
        await scanned(page, x.barcode);
        const got = await booked(t, {[x.id]: 2});
        await page.reload();
        await page.waitForSelector(".o_pan_footer");
        const shown = await page.locator(".o_pan_row .o_pan_qty").innerText();
        const text = await scanned(page, x.barcode);
        await page.unroute(SAVE);
        const undone = await scanned(page, "OBTUNDO");
        return same([got, shown, text, undone, await booked(t, {[x.id]: 2})], [true, "2", `${x.name}: 3 / 9 Units`, `Undone: ${x.name}`, true]);
    });
    await check("T16", "Start Again asks when a colleague counted there too", async () => {
        const place = await shelf("Trust 16");
        const x = await w.product("Cable");
        await w.put(x, 5, {at: place.id});
        await count(v.page, place);
        await scan(v.page, x.barcode);
        await scanned(v.page, x.barcode);
        await v.settle(500);
        await count(page, place);
        await press("menu");
        await press("clear");
        await page.waitForSelector(".o_pan_panel");
        const text = await page.locator(".o_pan_panel").innerText();
        await page.click(".o_pan_panel button[name=no]");
        const counted = async () => (await a.call("stock.quant", "search_read", [[["location_id", "=", place.id]], ["inventory_quantity"]])).map((quant) => quant.inventory_quantity);
        const kept = await counted();
        await press("menu");
        await press("clear");
        await page.locator(".o_pan_panel .btn-primary").click();
        const gone = await until(counted, [0]);
        return same([text.includes(`mate ${RUN}`), kept, gone], [true, [2], true]);
    });
    await check("T16b", "All on the keypad of a batch: over the deliveries", async () => {
        const x = await w.product("Hinge");
        await w.put(x, 20);
        const t = [await w.transfer("out", [[x, 6]]), await w.transfer("out", [[x, 4]])];
        await open(await batch(...t));
        await page.click(".o_pan_row");
        const label = await page.locator("[name=fill]").innerText();
        await page.click("[name=fill]");
        await page.click(".o_pan_panel button[name=ok]");
        return same([label, await booked(t[0], {[x.id]: 6}), await booked(t[1], {[x.id]: 4})], ["All 10", true, true]);
    });
    await check("T17", "the storage of the device is full: said, and still booked", async () => {
        const x = await w.product("Brick");
        const t = await w.transfer("in", [[x, 9]]);
        await open(t);
        await page.evaluate(() => {
            window.realSet = Storage.prototype.setItem;
            Storage.prototype.setItem = () => {
                throw new DOMException("full", "QuotaExceededError");
            };
        });
        await page.route(SAVE, cut);
        await scanned(page, x.barcode);
        const bar = await page.waitForSelector(".o_pan_unsafe").then(() => true);
        await page.unroute(SAVE);
        const got = await booked(t, {[x.id]: 1});
        await page.waitForSelector(".o_pan_unsafe", {state: "detached"});
        await page.evaluate(() => (Storage.prototype.setItem = window.realSet));
        return same([bar, got], [true, true]);
    });
    await check("T18", "asked in dozens: the row counts in pieces", async () => {
        const x = await w.product("Egg");
        const t = await w.transfer("in", [[x, 2, w.dozen]]);
        await open(t);
        await scan(page, ...Array(6).fill(x.barcode));
        const text = await scanned(page, x.barcode);
        const row = (await page.locator(".o_pan_row .fs-3").innerText()).replace(/\s+/g, "");
        return same([text, row], [`${x.name}: 7 / 24 Units`, "7/24Units"]);
    });

    // -- two companies, and a route of three steps
    await check("T09", "a scan of another company waits: it is sent there, and does not hold up this one", async () => {
        const home = (await a.call("res.users", "search_read", [[["login", "=", "admin"]], ["id", "company_id"]]))[0];
        const company = await a.create("res.company", {name: `Trust ${RUN}`});
        await a.call("res.users", "write", [[home.id], {company_ids: [[4, company]]}]);
        a.context = {allowed_company_ids: [home.company_id[0], company]};
        const where = [["company_id", "=", company]];
        if (!(await a.count("stock.warehouse", where))) {
            await a.create("stock.warehouse", {name: `Trust ${RUN}`, code: `T${RUN.slice(-4)}`, company_id: company});
        }
        const [other] = await a.call("stock.warehouse", "search_read", [where, ["lot_stock_id", "in_type_id"]], {limit: 1});
        const both = await w.person("both", ["stock.group_stock_user"], {company_id: home.company_id[0], company_ids: [[6, 0, [home.company_id[0], company]]]});
        const [x, y] = [await w.product("Near"), await w.product("Far")];
        const t = await w.transfer("in", [[x, 5]]);
        const lines = {picking_type_id: other.in_type_id[0], location_id: w.vendors, location_dest_id: other.lot_stock_id[0], company_id: company};
        const id = await a.create("stock.picking", {...lines, move_ids: [[0, 0, {product_id: y.id, product_uom_qty: 5, product_uom: w.unit, location_id: w.vendors, location_dest_id: other.lot_stock_id[0], company_id: company}]]});
        await a.call("stock.picking", "action_confirm", [[id]]);
        const own = await browser(both.login, {phone: true});
        const at = (cids) => own.context.addCookies([{name: "cids", value: String(cids), domain: new URL(BASE).hostname, path: "/"}]);
        await at(company);
        await start(own.page, `odoo/barcode?screen=stock.picking-${id}`);
        await own.page.route(SAVE, cut);
        await scan(own.page, y.barcode, y.barcode);
        await own.page.waitForSelector(".o_pan_offline");
        await own.page.unroute(SAVE);
        await at(home.company_id[0]);
        await start(own.page, t.path);
        await scan(own.page, x.barcode);
        const got = [await booked(t, {[x.id]: 1}), await booked({id}, {[y.id]: 2})];
        await own.close();
        a.context = {};
        return same(got, [true, true]);
    });
    await check("T19", "pick, pack, ship to the end: stock and lots are what was scanned", async () => {
        const place = await a.create("stock.warehouse", {name: `Three ${RUN}`, code: `S${RUN.slice(-4)}`, delivery_steps: "pick_pack_ship"});
        const [three] = await a.call("stock.warehouse", "read", [[place], ["lot_stock_id", "pick_type_id", "delivery_route_id"]]);
        const x = await w.product("Clock", {tracking: "lot"});
        const lot = await w.lot(x, `CL-${RUN}`);
        await w.put(x, 5, {at: three.lot_stock_id[0], lot});
        const move = {product_id: x.id, product_uom_qty: 3, location_id: three.lot_stock_id[0], location_dest_id: w.customers, location_final_id: w.customers, route_ids: [[6, 0, three.delivery_route_id.slice(0, 1)]]};
        let id = await a.create("stock.picking", {picking_type_id: three.pick_type_id[0], location_id: three.lot_stock_id[0], location_dest_id: w.customers, move_ids: [[0, 0, move]]});
        const [type] = await a.call("stock.picking.type", "read", [[three.pick_type_id[0]], ["default_location_dest_id"]]);
        await a.call("stock.picking", "write", [[id], {location_dest_id: type.default_location_dest_id[0]}]);
        await a.call("stock.picking", "action_confirm", [[id]]);
        await a.call("stock.picking", "action_assign", [[id]]);
        const steps = [];
        for (let i = 0; i < 3 && id; i++) {
            await open({path: `odoo/barcode?screen=stock.picking-${id}`});
            await scan(page, x.barcode, `CL-${RUN}`, x.barcode);
            await scanned(page, x.barcode);
            await finish();
            const [done] = await a.call("stock.picking", "read", [[id], ["state", "location_dest_id"]]);
            steps.push(done.state);
            const next = await a.call("stock.move", "search_read", [[["product_id", "=", x.id], ["state", "=", "assigned"]], ["picking_id"]]);
            id = next.length && next[0].picking_id[0];
        }
        const quants = await a.call("stock.quant", "search_read", [[["product_id", "=", x.id], ["location_id", "in", [three.lot_stock_id[0], w.customers]]], ["location_id", "lot_id", "quantity"]]);
        const got = Object.fromEntries(quants.map((quant) => [quant.location_id[0], [quant.lot_id[1], quant.quantity]]));
        return same([steps, got], [["done", "done", "done"], {[three.lot_stock_id[0]]: [`CL-${RUN}`, 2], [w.customers]: [`CL-${RUN}`, 3]}]);
    });
    await v.close();
    // Cut on purpose.
    u.errors.splice(0, Infinity, ...u.errors.filter((line) => !/net::ERR_|QuotaExceeded/.test(line)));
};
