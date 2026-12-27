// Copyright 2026 Pantalytics
// License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
// Without a scanner: a code that is typed, a product, location or lot that is chosen, a new product, packagings on
// the number pad. A scanner that types while a field is open is still a scanner. What an operation type wants scanned.
const {RUN, check, open: browser, scan, scanned, said} = require("./lib.cjs");
const {same, ean} = require("./data.cjs");
const {Making, MAKER} = require("./making.cjs");

module.exports = async ({w, u, shot, press, finish, yes, no, open}) => {
    const {page} = u;
    const a = w.admin;
    const field = page.locator(".o_pan_field").first();
    const sheets = page.locator(".o_pan_panel");
    const type = (id, vals) => a.call("stock.picking.type", "write", [[id], vals]);
    // As fast as people type: far slower than a scanner.
    const slowly = (text) => field.pressSequentially(text, {delay: 110});
    const heard = async (act, on = page) => {
        const before = await on.locator(".o_pan_message").getAttribute("data-count");
        await act();
        await on.waitForFunction((count) => {
            const line = document.querySelector(".o_pan_message");
            return line && line.dataset.count !== count && line.dataset.waiting === "0";
        }, before);
        return said(on);
    };
    const enter = (code) => heard(async () => {
        await press("type");
        await slowly(code);
        await page.keyboard.press("Enter");
    });
    // Search in the list that is open; the ids it found.
    const find = async (text) => {
        await field.fill(text);
        await page.waitForSelector(`.o_pan_found[data-shown="${text}"]`);
        return page.locator(".o_pan_item").evaluateAll((items) => items.map((item) => Number(item.dataset.id)));
    };
    const pick = (id) => page.locator(`.o_pan_item[data-id="${id}"]`).click();
    const keys = async (number) => {
        for (const key of String(number)) {
            await page.locator(`[data-key="${key}"]`).click();
        }
        await page.locator(".o_pan_panel [name=ok]").click();
    };
    const add = async (product, qty) => {
        await press("add");
        await find(product.name);
        await pick(product.id);
        qty && (await keys(qty));
    };

    // -- a code -------------------------------------------------------------------------------------
    await check("E01", "a transfer number, typed on the first screen and in a list", async () => {
        const x = await w.product("Cork");
        const t = await w.transfer("in", [[x, 2]]);
        await u.go("odoo/barcode");
        await press("type");
        await shot("enter-barcode");
        await slowly(t.name);
        await page.keyboard.press("Enter");
        await page.waitForSelector(".o_pan_footer");
        const first = await page.locator("header").innerText();
        await u.go("odoo/barcode");
        await page.locator(`button[data-id="${w.in}"]`).first().click().catch(() => {});
        await page.waitForSelector(".o_pan_card");
        await press("type");
        await field.fill(t.name);
        await page.click(".o_pan_panel [name=ok]");
        await page.waitForSelector(".o_pan_footer");
        return same([first.includes(t.name), (await page.locator("header").innerText()).includes(t.name)], [true, true]);
    });
    await check("E02", "product, lot, location, undo and Validate, all typed: the stock is what was typed", async () => {
        const [x, y] = [await w.product("Felt"), await w.product("Gum", {tracking: "lot"})];
        const t = await w.transfer("in", [[x, 2], [y, 1]]);
        await open(t);
        const text = [await enter(x.barcode), await enter(x.barcode), await enter("OBTUNDO"), await enter(x.barcode), await enter(w.shelves.B.barcode)];
        await enter(y.barcode);
        await enter(`GUM-${RUN}`);
        await press("type");
        await slowly("OBTVALI");
        await page.keyboard.press("Enter");
        await page.waitForSelector("button[name=home]");
        return same(
            [text, await w.stockOf(x), await w.stockOf(y)],
            [[`${x.name}: 1 / 2 Units`, `${x.name}: 2 / 2 Units`, `Undone: ${x.name}`, `${x.name}: 2 / 2 Units`, "2 scans put in Stock/Shelf B"], {"Shelf B": 2}, {[`Stock GUM-${RUN}`]: 1}]
        );
    });

    // -- a scanner while a field is open --------------------------------------------------------------
    await check("E03", "scans while each of the fields has the cursor: all counted, none in the field", async () => {
        const [x, y] = [await w.product("Hook"), await w.product("Lace", {tracking: "lot"})];
        await w.put(x, 20, {at: w.shelves.A.id});
        await w.put(y, 5, {at: w.shelves.A.id, lot: await w.lot(y, `LACE-${RUN}`)});
        const id = await a.create("stock.picking", {picking_type_id: w.int, location_id: w.stock, location_dest_id: w.stock});
        await open({path: `odoo/barcode?screen=stock.picking-${id}`});
        const left = [];
        for (const name of ["type", "add", "location"]) {
            await press(name);
            await field.waitFor();
            await slowly("gl");
            await page.waitForTimeout(300);
            await scan(page, x.barcode, x.barcode, x.barcode);
            await page.waitForTimeout(400);
            left.push(await sheets.count());
        }
        await scanned(page, y.barcode);
        await press("lot");
        await field.waitFor();
        const last = await scanned(page, `LACE-${RUN}`);
        const booked = await (async () => {
            await u.settle();
            return w.booked({id});
        })();
        return same([left, last.split(" · ")[0], booked], [[0, 0, 0], `${y.name} LACE-${RUN}: 1 Units`, {[x.id]: 9, [`${y.id} LACE-${RUN}`]: 1}]);
    });
    await check("E04", "a scanner without Enter while a field has the cursor", async () => {
        const x = await w.product("Mask");
        const t = await w.transfer("in", [[x, 5]]);
        await open(t);
        await press("add");
        await field.waitFor();
        const text = await heard(() => page.keyboard.type(x.barcode, {delay: 5}));
        return same([text, await sheets.count()], [`${x.name}: 1 / 5 Units`, 0]);
    });
    await check("E05", "after a sheet is closed the next scan counts: no field keeps the cursor", async () => {
        const x = await w.product("Nail");
        const t = await w.transfer("in", [[x, 9]]);
        await open(t);
        for (const name of ["type", "add", "location"]) {
            await press(name);
            await field.waitFor();
            await page.locator(".o_pan_panel [aria-label=Close]").click();
            await scanned(page, x.barcode);
        }
        await add(x, 2);
        await page.waitForTimeout(200);
        const text = await scanned(page, x.barcode);
        return same(text, `${x.name}: 6 / 9 Units`);
    });

    // -- a product ------------------------------------------------------------------------------------
    await check("E06", "Add Product: by name, how many, and the questions of a scan", async () => {
        const [x, y] = [await w.product("Oar", {default_code: `OAR-${RUN}`}), await w.product("Peg", {barcode: false})];
        const t = await w.transfer("in", [[x, 5]]);
        await open(t);
        await press("add");
        const byCode = await find(`oar-${RUN}`);
        await shot("add-product");
        await pick(x.id);
        await shot("add-quantity");
        await keys(7);
        await page.waitForSelector(".o_pan_panel [name=yes]");
        const many = await page.locator(".o_pan_panel").innerText();
        await no();
        await page.waitForTimeout(100);
        await add(x, 5);
        await add(y, 3); // has no barcode at all
        await yes();
        await finish();
        return same([byCode, /only 5 Units asked/.test(many), await w.stockOf(x), await w.stockOf(y)], [[x.id], true, {Stock: 5}, {Stock: 3}]);
    });
    await check("E07", "Add Product on a delivery: not in stock is asked; on a count and a batch too", async () => {
        const x = await w.product("Quilt");
        await w.put(x, 2, {at: w.shelves.A.id});
        const t = await w.transfer("out", [[x, 5]]);
        await open(t);
        await add(x, 4);
        const none = await page.locator(".o_pan_panel[role=alertdialog]").innerText();
        await no();
        await add(x, 2);
        await finish().catch(() => {});
        await page.locator(".o_pan_panel button", {hasText: "No Backorder"}).click().catch(() => {});
        await page.waitForSelector("button[name=home]");
        const place = {id: await a.create("stock.location", {name: "Hand Count", location_id: w.stock, barcode: `${w.code}-HC`})};
        await open({path: `odoo/barcode?screen=stock.location-${place.id}`});
        const noPlace = await page.locator("button[name=location]").count();
        await add(x, 4);
        await finish();
        return same([/Odoo has|in stock/i.test(none), noPlace, await w.stockOf(x)], [true, 0, {"Hand Count": 4}]);
    });
    await check("E08", "a product with a lot: how many first, then the lot from those in stock; a new one on a receipt", async () => {
        const x = await w.product("Rope", {tracking: "lot"});
        await w.put(x, 5, {at: w.shelves.A.id, lot: await w.lot(x, `RA-${RUN}`)});
        await w.put(x, 3, {at: w.shelves.B.id, lot: await w.lot(x, `RB-${RUN}`)});
        await w.lot(x, `RC-${RUN}`);
        const out = await w.transfer("out", [[x, 6]]);
        await open(out);
        await add(x, 2);
        await press("lot");
        await page.waitForSelector('.o_pan_found[data-shown=""]');
        await shot("choose-lot");
        const lots = await page.locator(".o_pan_item").allInnerTexts();
        await page.locator(".o_pan_item", {hasText: `RB-${RUN}`}).click();
        // Another lot than the one Odoo reserved can be a question.
        await page.waitForTimeout(200);
        (await sheets.count()) && (await yes());
        await u.settle();
        const taken = await w.booked(out);
        const into = await w.transfer("in", [[x, 4]]);
        await open(into);
        await add(x, 4);
        await press("lot");
        await find(`RD-${RUN}`);
        await page.click(".o_pan_panel [name=new]");
        await finish();
        const now = await w.stockOf(x);
        return same(
            [lots.map((text) => text.split(/\s+/).slice(0, 2).join(" ")).sort(), taken, now[`Stock RD-${RUN}`]],
            [[`RA-${RUN} 5`, `RB-${RUN} 3`], {[`${x.id} RB-${RUN}`]: 2}, 4]
        );
    });

    // -- a location -----------------------------------------------------------------------------------
    await check("E09", "from and to chosen from the list; only those of this transfer are in it", async () => {
        const x = await w.product("Sack");
        await w.put(x, 5, {at: w.shelves.A.id});
        await w.put(x, 5, {at: w.shelves.B.id});
        const elsewhere = await a.create("stock.location", {name: `Shelf Elsewhere ${RUN}`, usage: "internal"});
        const id = await a.create("stock.picking", {picking_type_id: w.int, location_id: w.stock, location_dest_id: w.stock});
        await open({path: `odoo/barcode?screen=stock.picking-${id}`});
        await press("location");
        const found = await find("Shelf");
        await shot("location");
        const from = await heard(() => pick(w.shelves.B.id));
        await add(x, 3);
        await page.waitForTimeout(100);
        await press("location");
        await find("Shelf C");
        const to = await heard(() => pick(w.shelves.C.id));
        await finish();
        return same([found.includes(elsewhere), from, to, await w.stockOf(x)], [false, "Take from Stock/Shelf B", "1 scans put in Stock/Shelf C", {"Shelf A": 5, "Shelf B": 2, "Shelf C": 3}]);
    });

    // -- packagings -----------------------------------------------------------------------------------
    await check("E10", "a button for each packaging on the number pad", async () => {
        const x = await w.product("Tile");
        await w.box(x, w.dozen);
        const six = await a.ref("uom.product_uom_pack_6");
        const [template] = await a.get("product.product", x.id, "product_tmpl_id");
        await a.call("product.template", "write", [[template], {uom_ids: [[6, 0, [six]]]}]);
        const t = await w.transfer("in", [[x, 30]]);
        await open(t);
        const box = (id) => page.locator(`[data-pack="${id}"]`).click();
        await page.locator(".o_pan_row").first().click();
        await box(six);
        await box(w.dozen);
        await shot("packagings");
        await box(six);
        await page.waitForTimeout(100);
        const typed = await page.locator(".o_pan_typed strong").innerText();
        await page.locator(".o_pan_panel [name=ok]").click();
        // Added: the 1 that is there is a proposal.
        await press("add");
        await find(x.name);
        await pick(x.id);
        await box(six);
        await page.waitForTimeout(100);
        const added = await page.locator(".o_pan_typed strong").innerText();
        await page.locator(".o_pan_panel [name=ok]").click();
        await finish();
        return same([typed, added, await w.stockOf(x)], ["24", "6", {Stock: 30}]);
    });

    // -- a new product ---------------------------------------------------------------------------------
    const keeper = await w.person("keeper", ["stock.group_stock_user", "product.group_product_manager"]);
    const k = await browser(keeper.login, {phone: true});
    const openAs = async (id) => {
        await k.page.goto("about:blank");
        await k.go(`odoo/barcode?screen=stock.picking-${id}`);
        await k.page.waitForSelector(".o_pan_footer");
    };
    const receipt = (vals = {}) => a.create("stock.picking", {picking_type_id: w.in, location_id: w.vendors, location_dest_id: w.stock, ...vals});
    await check("E11", "an unknown barcode on a receipt: create the product, and it is counted", async () => {
        const [id, code] = [await receipt(), ean()];
        await openAs(id);
        const text = await scanned(k.page, code);
        await k.page.click("[name=create]");
        const name = k.page.locator(".o_pan_field").first();
        // A scan now is not a name, and not silently lost.
        const lost = await scanned(k.page, ean());
        const kept = await name.inputValue();
        await name.pressSequentially(`Umbrella ${RUN}`, {delay: 60});
        await shot("create-product", k.page);
        const counted = await heard(() => k.page.click(".o_pan_panel [name=save]"), k.page);
        const more = await scanned(k.page, code);
        await k.page.click(".o_pan_footer button[name=validate]");
        await k.page.waitForSelector("button[name=home]");
        const [product] = await a.call("product.product", "search_read", [[["barcode", "=", code]], ["name", "is_storable"]]);
        return same(
            [text, lost, kept, counted, more, product.name, product.is_storable, await w.stockOf(product)],
            [`wrong: Unknown barcode: ${code}`, "wrong: Not counted. Finish the product first.", "", `Umbrella ${RUN}: 1 Units`, `Umbrella ${RUN}: 2 Units`, `Umbrella ${RUN}`, true, {Stock: 2}]
        );
    });
    await check("E12", "not for who may not create products, and not on a delivery", async () => {
        await open({path: `odoo/barcode?screen=stock.picking-${await receipt()}`});
        const text = await scanned(page, ean());
        const mine = await page.locator("[name=create]").count();
        const x = await w.product("Vase");
        await openAs((await w.transfer("out", [[x, 1]])).id);
        await scanned(k.page, ean());
        return same([text.startsWith("wrong: Unknown barcode"), mine, await k.page.locator("[name=create]").count()], [true, 0, 0]);
    });
    await check("E13", "the answer got lost: pressed again it is one product, counted once", async () => {
        const [id, code] = [await receipt(), ean()];
        await openAs(id);
        await scanned(k.page, code);
        await k.page.click("[name=create]");
        await k.page.locator(".o_pan_field").first().fill(`Wick ${RUN}`);
        await k.page.route("**/pan.barcode/create_product", async (route) => {
            await route.fetch();
            await route.abort("connectionreset");
        }, {times: 1});
        await k.page.click(".o_pan_panel [name=save]");
        await k.page.getByText("Not connected. Try again.").waitFor();
        await heard(() => k.page.click(".o_pan_panel [name=save]"), k.page);
        await k.settle();
        const products = await a.call("product.product", "search", [[["barcode", "=", code]]]);
        k.errors.splice(0);
        return same([products.length, await w.booked({id})], [1, {[products[0]]: 1}]);
    });
    await check("hand", "no error in the browser of who creates products", () => k.errors.splice(0).join(" | ") || true);
    await k.close();

    // -- without a connection ---------------------------------------------------------------------------
    await check("E14", "without a connection: what is on the document can be added and typed, and is booked later", async () => {
        const [x, y] = [await w.product("Yoke"), await w.product("Zip")];
        const t = await w.transfer("in", [[x, 9]]);
        await open(t);
        await page.route("**/web/dataset/call_kw/**", (route) => route.abort("connectionreset"));
        await press("add");
        await field.fill("yoke");
        await page.getByText("Not connected.").first().waitFor();
        await pick(x.id);
        await keys(3);
        await page.waitForTimeout(200);
        await enter(x.barcode);
        await press("add");
        await field.fill(y.name);
        await page.waitForTimeout(500);
        const unknown = await page.locator(".o_pan_item").count();
        await page.locator(".o_pan_panel [aria-label=Close]").click();
        const before = await w.booked(t);
        await page.unroute("**/web/dataset/call_kw/**");
        await page.locator(".o_pan_offline button").click().catch(() => {});
        await page.waitForSelector(".o_pan_offline", {state: "detached"});
        await u.settle();
        u.errors.splice(0);
        return same([unknown, before, await w.booked(t)], [0, {}, {[x.id]: 4}]);
    });

    // -- what the operation type wants --------------------------------------------------------------------
    const makes = (await a.count("ir.module.module", [["name", "=", "pan_barcode_mrp"], ["state", "=", "installed"]])) > 0;
    const batches = (await a.count("ir.module.module", [["name", "=", "pan_barcode_batch"], ["state", "=", "installed"]])) > 0;
    const m = makes && (await new Making(w).setup());
    const maker = makes && (await w.person("handmaker", MAKER));
    const b = makes && (await browser(maker.login, {phone: true}));
    // A document of each kind with a plain product and one with a lot, from Shelf A as far as it comes from stock.
    const kinds = {
        in: async (x, y) => (await w.transfer("in", [[x, 5], [y, 5]])).path,
        out: async (x, y) => (await w.transfer("out", [[x, 5], [y, 5]])).path,
        int: async (x, y) => (await w.transfer("int", [[x, 5], [y, 5]])).path,
    };
    if (batches) {
        kinds.batch = async (x, y) => {
            const t = await w.transfer("out", [[x, 5], [y, 5]]);
            const id = await a.create("stock.picking.batch", {picking_ids: [[6, 0, [t.id]]], picking_type_id: w.out});
            await a.call("stock.picking.batch", "action_confirm", [[id]]);
            return `odoo/barcode?screen=stock.picking.batch-${id}`;
        };
    }
    if (makes) {
        kinds.mrp = async (x, y) => {
            const table = await w.product("Hand Table");
            await m.bom(table, [[x, 5], [y, 5]]);
            return (await m.order(table, 1)).path;
        };
    }
    const typeOf = (kind) => ({in: w.in, out: w.out, int: w.int, batch: w.out, mrp: m && m.type})[kind];
    for (const [kind, make] of Object.entries(kinds)) {
        await check(`S05-${kind}`, "each setting on, on the screen; then off again", async () => {
            const on = kind === "mrp" ? b : u;
            const p = on.page;
            const [x, y, z] = [await w.product(`Set${kind}`), await w.product(`Lot${kind}`, {tracking: "lot"}), await w.product(`Other${kind}`)];
            const lots = [`SA-${kind}-${RUN}`, `SB-${kind}-${RUN}`];
            await w.put(x, 20, {at: w.shelves.A.id});
            await w.put(y, 20, {at: w.shelves.A.id, lot: await w.lot(y, lots[0])});
            const path = await make(x, y);
            await w.put(y, 20, {at: w.shelves.B.id, lot: await w.lot(y, lots[1])});
            const openIt = async (vals) => {
                await type(typeOf(kind), vals);
                await p.goto("about:blank");
                await on.go(path);
                await p.waitForSelector(".o_pan_footer");
            };
            const there = async (...names) => Promise.all(names.map((name) => p.locator(`button[name=${name}]`).count()));
            const typed = async (code) => {
                const before = await p.locator(".o_pan_message").getAttribute("data-count");
                await p.click("button[name=type]");
                await p.locator(".o_pan_field").fill(code);
                await p.click(".o_pan_panel [name=ok]");
                await p.waitForFunction((count) => document.querySelector(".o_pan_message")?.dataset.count !== count, before);
                return said(p);
            };
            // In a batch the transfer comes first.
            const counted = (text) => text.split(" · ").find((part) => part.includes(": ")) || text;
            const order = kind === "mrp" && (await a.call("mrp.production", "read", [[Number(/(\d+)$/.exec(path)[1])], ["name"]]))[0].name;
            const seen = {};
            const from = kind !== "in";
            const to = kind === "in" || kind === "int";

            await openIt({pan_barcode_source: "required"});
            // First: with something counted, a location is where that goes.
            seen.source = [counted(await scanned(p, x.barcode))];
            if (from) {
                seen.source.push(await typed(w.shelves.A.barcode), await scanned(p, w.shelves.A.barcode), counted(await scanned(p, x.barcode)));
            }
            await openIt({pan_barcode_source: "optional", pan_barcode_product: "required"});
            seen.product = [await there("add"), await typed(x.barcode), counted(await scanned(p, x.barcode))];
            await openIt({pan_barcode_product: "optional", pan_barcode_tracking: "required"});
            await typed(y.barcode);
            seen.lot = [await there("lot"), await typed(lots[0]), counted(await scanned(p, lots[0]))];
            await openIt({pan_barcode_tracking: "optional", pan_barcode_destination: "required"});
            seen.dest = to ? [await typed(w.shelves.B.barcode), await scanned(p, "OBTVALI")] : [];
            await openIt({pan_barcode_destination: "optional", pan_barcode_extra: "refuse", pan_barcode_over: "refuse", pan_barcode_typing: false});
            seen.extra = await scanned(p, z.barcode);
            for (let i = 0; i < 6; i++) {
                seen.over = await scanned(p, x.barcode);
            }
            await p.click(".o_pan_count");
            seen.typing = await p.locator(".o_pan_keys").count();
            await openIt({pan_barcode_extra: "ask", pan_barcode_over: "ask", pan_barcode_typing: true, pan_barcode_lot: "refuse"});
            if (from) {
                await scanned(p, y.barcode);
                // It goes on with the lot before it; that is done.
                seen.other = await scanned(p, lots[1]);
            }
            await openIt({pan_barcode_lot: "ask"});
            seen.again = await there("add", "type");

            const by = (what) => `wrong: ${what} cannot be entered by hand here.`;
            const units = (qty) => `${x.name}: ${qty} / 5 Units`;
            return same(seen, {
                product: [[0], by("Products"), units(2)],
                lot: [[0], by("Lots and serial numbers"), `${y.name} ${lots[0]}: 1 / 5 Units`],
                source: from ? ["wrong: Scan the location first", by("Locations"), "Take from Stock/Shelf A", units(1)] : [units(1)],
                dest: to ? [by("Locations"), `wrong: Scan where these go first: ${[x.name, y.name].join(", ")}`] : [],
                extra: `wrong: ${z.name} is not on ${{batch: "this batch", mrp: order}[kind] || "this transfer"}.`,
                over: `wrong: ${x.name}: only 5 Units asked.`,
                typing: 0,
                ...(from && {other: `wrong: ${lots[1]} is not the lot that was reserved: ${lots[0]}`}),
                again: [1, 1],
            });
        });
    }
    if (b) {
        await check("hand", "no error in the browser of the maker", () => b.errors.splice(0).join(" | ") || true);
        await b.close();
    }
};
