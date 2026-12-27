// Copyright 2026 Pantalytics
// License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
// Counting a location, GS1 codes, the settings per operation type, and routes of several steps.
const {RUN, check, scan, scanned} = require("./lib.cjs");
const {same, ean} = require("./data.cjs");

module.exports = async ({w, u, picker, shot, press, finish, yes, open}) => {
    const {page} = u;
    const a = w.admin;
    const shelf = async (name) => {
        const barcode = `${w.code}-${name}`;
        return {id: await a.create("stock.location", {name, location_id: w.stock, barcode}), barcode};
    };
    const count = async (place) => {
        await page.goto("about:blank");
        await u.go(`odoo/barcode?screen=stock.location-${place.id}`);
        await page.waitForSelector(".o_pan_footer");
    };
    const ours = async () => (await a.call("res.users", "search_read", [[["login", "=", "admin"]], ["company_id"]]))[0].company_id[0];
    const pick = (label) => page.locator(".o_pan_panel button", {hasText: label}).click();

    await check("C01", "scan a location, count three products, apply", async () => {
        const place = await shelf("Count 1");
        const [x, y, z] = [await w.product("Cup"), await w.product("Fork"), await w.product("Knife")];
        await w.put(x, 5, {at: place.id});
        await w.put(y, 1, {at: place.id});
        await u.go("odoo/barcode");
        await scanned(page, place.barcode);
        await page.click("button[name=count]");
        await page.waitForSelector(".o_pan_footer");
        await scan(page, x.barcode, x.barcode, x.barcode, y.barcode, z.barcode);
        await scanned(page, z.barcode);
        await shot("count");
        const before = [await w.total(x), await w.total(y), await w.total(z)];
        await finish();
        return same([before, await w.total(x), await w.total(y), await w.total(z)], [[5, 1, 0], 3, 1, 2]);
    });
    await check("C03", "per lot; a serial number twice is refused", async () => {
        const place = await shelf("Count 2");
        const [x, y] = [await w.product("Yarn", {tracking: "lot"}), await w.product("Radio", {tracking: "serial"})];
        await w.put(x, 5, {at: place.id, lot: await w.lot(x, `Y1-${RUN}`)});
        await w.lot(y, `R1-${RUN}`);
        await count(place);
        await scan(page, x.barcode, `Y1-${RUN}`, x.barcode, y.barcode, `R1-${RUN}`);
        const twice = await scanned(page, `R1-${RUN}`);
        await finish();
        return same([twice, await w.stockOf(x), await w.stockOf(y)], [`wrong: R1-${RUN} was already scanned.`, {[`Count 2 Y1-${RUN}`]: 2}, {[`Count 2 R1-${RUN}`]: 1}]);
    });
    await check("C03b", "a lot nobody knows is asked about, then counted", async () => {
        const place = await shelf("Count 3");
        const x = await w.product("Wool", {tracking: "lot"});
        await count(place);
        await scanned(page, x.barcode);
        const text = await scanned(page, `NEW-${RUN}`);
        await yes();
        await finish();
        return same([/is new for/.test(text), await w.stockOf(x)], [true, {[`Count 3 NEW-${RUN}`]: 1}]);
    });
    await check("C04", "half way out of the screen: the count is kept, not applied", async () => {
        const place = await shelf("Count 4");
        const x = await w.product("Bell");
        await w.put(x, 5, {at: place.id});
        await count(place);
        await scan(page, x.barcode);
        await scanned(page, x.barcode);
        await u.settle(400);
        await page.goto("about:blank");
        const stock = await w.total(x);
        await count(place);
        const shown = await page.locator(".o_pan_row .o_pan_qty").innerText();
        return same([stock, shown], [5, "2"]);
    });
    await check("C05", "a product left out: asked; leave it, or 0", async () => {
        const place = await shelf("Count 5");
        const [x, y] = [await w.product("Coat"), await w.product("Scarf")];
        await w.put(x, 2, {at: place.id});
        await w.put(y, 4, {at: place.id});
        await count(place);
        await scanned(page, x.barcode);
        await press("validate");
        await page.waitForSelector(".o_pan_panel");
        const text = await page.locator(".o_pan_panel").innerText();
        await shot("count-rest");
        await pick("Leave as they are");
        await page.waitForSelector("button[name=home]");
        const left = [await w.total(x), await w.total(y)];
        await count(place);
        await scanned(page, x.barcode);
        await press("validate");
        await pick("Set to 0");
        await page.waitForSelector("button[name=home]");
        return same([text.includes("Scarf"), left, await w.total(x), await w.total(y)], [true, [1, 4], 1, 0]);
    });
    await check("C06", "somebody took goods meanwhile: told, count again", async () => {
        const place = await shelf("Count 6");
        const x = await w.product("Boot");
        await w.put(x, 5, {at: place.id});
        await count(place);
        await scan(page, x.barcode, x.barcode);
        await scanned(page, x.barcode);
        await u.settle(500);
        const t = await w.transfer("out", [[x, 1]]);
        await a.call("stock.picking", "button_validate", [[t.id]]);
        await press("validate");
        await page.waitForSelector(".o_pan_panel");
        const stock = await w.total(x);
        await pick("Count Again");
        await u.settle(500);
        await scan(page, x.barcode);
        await scanned(page, x.barcode);
        await finish();
        return same([stock, await w.total(x)], [4, 2]);
    });
    await check("C07", "blind: the expected quantity is not on the screen", async () => {
        const place = await shelf("Count 7");
        const [x, y] = [await w.product("Glove"), await w.product("Mitten")];
        await w.put(x, 41, {at: place.id});
        await w.put(y, 43, {at: place.id});
        const company = await ours();
        await a.call("res.company", "write", [[company], {pan_barcode_blind: true}]);
        await count(place);
        const rows = (await page.locator(".o_pan_row").allInnerTexts()).join(" ");
        await page.locator(".o_pan_row", {hasText: "Glove"}).click();
        const keypad = await page.locator(".o_pan_panel").innerText();
        await page.click(".o_pan_panel [aria-label=Close]");
        await scanned(page, x.barcode);
        await press("validate");
        await page.waitForSelector(".o_pan_panel");
        const text = [rows, keypad.replaceAll(RUN, ""), await page.locator(".o_pan_panel").innerText()].join(" ").replaceAll(RUN, "");
        await a.call("res.company", "write", [[company], {pan_barcode_blind: false}]);
        return !/41|43/.test(text) || text;
    });
    await check("C08", "in a package, and undo", async () => {
        const place = await shelf("Count 8");
        const x = await w.product("Sock");
        const box = await a.create("stock.package", {name: `CB-${RUN}`});
        await w.put(x, 5, {at: place.id, pack: box});
        await count(place);
        await scan(page, `CB-${RUN}`, x.barcode, x.barcode, x.barcode);
        await scanned(page, "OBTUNDO");
        await finish();
        return same(await w.stockOf(x), {[`Count 8 CB-${RUN}`]: 2});
    });

    // -- requested in Physical Inventory
    const rows = async () => (await page.locator(".o_pan_row .o_pan_name").allInnerTexts()).map((name) => name.replace(` ${RUN}`, "")).sort();
    const card = page.locator("button[name=counts]");
    const number = async () => {
        await u.go("odoo/barcode");
        await page.locator(".o_pan_card").first().waitFor();
        const found = card.locator(".o_pan_number");
        return (await found.count()) ? Number(await found.innerText()) : 0;
    };
    const whole = async () => {
        await press("menu");
        await page.click("input[name=whole]");
        await page.locator("input[name=whole]").waitFor({state: "detached"});
        await u.settle();
    };
    await check("C09", "a requested count: the number, the locations, only what was requested; then it is over", async () => {
        const place = await shelf("Count 9");
        const [x, y, z, other] = [await w.product("Hat"), await w.product("Cap"), await w.product("Belt"), await w.product("Tie")];
        for (const [product, qty] of [[x, 5], [y, 4], [z, 8], [other, 6]]) {
            await w.put(product, qty, {at: place.id});
        }
        const before = await number();
        await w.request([x, y], place.id, {user: picker.id});
        await w.request([other], place.id, {user: 2});
        const after = await number();
        await shot("count-requested-home");
        await card.click();
        await page.locator(`[data-location="${place.id}"]`).waitFor();
        await shot("count-requested-list");
        await page.locator(`[data-location="${place.id}"]`).click();
        await page.waitForSelector(".o_pan_footer");
        const asked = await rows();
        await scan(page, x.barcode, x.barcode, z.barcode);
        await scanned(page, z.barcode);
        const seen = await rows();
        await shot("count-requested");
        await press("validate");
        await page.waitForSelector(".o_pan_panel");
        const question = (await page.locator(".o_pan_panel li").allInnerTexts()).map((name) => name.replace(` ${RUN}`, ""));
        await pick("Set to 0");
        await page.waitForSelector("button[name=home]");
        const stock = [await w.total(x), await w.total(y), await w.total(z), await w.total(other)];
        return same([after - before, asked, seen, question, stock, (await number()) - before], [2, ["Cap", "Hat"], ["Belt", "Cap", "Hat"], ["Cap"], [2, 0, 2, 6], 0]);
    });
    await check("C10", "Count Entire Location: all of it, also after a reload; the first screen opens all of it", async () => {
        const place = await shelf("Count 10");
        const [x, y] = [await w.product("Lamp"), await w.product("Bulb")];
        await w.put(x, 5, {at: place.id});
        await w.put(y, 4, {at: place.id});
        await w.request([x], place.id, {user: picker.id});
        await number();
        await card.click();
        await page.locator(`[data-location="${place.id}"]`).waitFor();
        await scan(page, place.barcode); // walk there and scan it: the request is opened
        await page.waitForSelector(".o_pan_footer");
        const asked = await rows();
        await press("menu");
        await shot("count-whole");
        await press("menu");
        await whole();
        const all = await rows();
        await u.settle(500);
        await page.reload();
        await page.waitForSelector(".o_pan_footer");
        const again = await rows();
        await whole();
        const back = await rows();
        await number();
        await scanned(page, place.barcode);
        await page.click("button[name=count]");
        await page.waitForSelector(".o_pan_footer");
        const first = await rows();
        await scanned(page, x.barcode);
        await press("validate");
        await page.waitForSelector(".o_pan_panel");
        const question = await page.locator(".o_pan_panel li").allInnerTexts();
        await pick("Leave as they are");
        await page.waitForSelector("button[name=home]");
        const both = ["Bulb", "Lamp"];
        return same([asked, all, again, back, first, question.map((name) => name.split(" ")[0]), await w.total(x), await w.total(y)], [["Lamp"], both, both, ["Lamp"], both, ["Bulb"], 1, 4]);
    });
    await check("C11", "Show Expected Quantity of the request: when it is off, no answer of the server has it", async () => {
        const seen = [];
        const listen = async (response) => response.url().includes("/pan.barcode/") && seen.push(await response.text().catch(() => ""));
        const told = [];
        for (const show of [false, true]) {
            const place = await shelf(`Count 11${show ? "b" : "a"}`);
            const [x, y] = [await w.product("Plug"), await w.product("Wire")];
            await w.put(x, 41739, {at: place.id});
            await w.put(y, 58262, {at: place.id});
            await w.request([x, y], place.id, {user: picker.id, show});
            seen.splice(0);
            page.on("response", listen);
            await number();
            await scanned(page, place.barcode);
            await page.goto("about:blank");
            await u.go(`odoo/barcode?screen=stock.location-${place.id}-requested`);
            await page.waitForSelector(".o_pan_footer");
            await scanned(page, x.barcode);
            const text = await page.locator("main").innerText();
            await press("validate");
            await page.waitForSelector(".o_pan_panel");
            const question = await page.locator(".o_pan_panel").innerText();
            await u.settle();
            page.off("response", listen);
            const has = (value) => /41739|58262|100001/.test(value);
            told.push([has(seen.join(" ")), has(text), has(question), seen.length > 4]);
            await pick("Leave as they are");
            await page.waitForSelector("button[name=home]");
        }
        return same(told, [[false, false, false, true], [true, true, true, true]]);
    });
    await check("C12", "without storage locations the button opens the request on the one stock location", async () => {
        const place = await shelf("Count 12");
        const [x, y] = [await w.product("Desk"), await w.product("Chair")];
        await w.put(x, 5, {at: place.id});
        await w.put(y, 5, {at: place.id});
        await w.request([x], place.id, {user: picker.id});
        // The setting is of the database: here only the answer to this screen says it is off.
        const home = "**/pan.barcode/home";
        await page.route(home, async (route) => {
            const response = await route.fetch();
            const body = await response.json();
            Object.assign(body.result, {locations: false, stock_location: place.id, requests: body.result.requests.filter(({id}) => id === place.id)});
            await route.fulfill({response, json: body});
        });
        const one = await number();
        await card.click();
        await page.waitForSelector(".o_pan_footer");
        const asked = await rows();
        await scanned(page, x.barcode);
        await finish();
        const none = await number();
        await card.click();
        await page.waitForSelector(".o_pan_footer");
        const all = await rows();
        await page.unroute(home);
        return same([one, asked, none, all, await w.total(x)], [1, ["Desk"], 0, ["Chair", "Desk"], 1]);
    });

    // -- GS1: with Odoo's own GS1 nomenclature on the company, put back after.
    const [company] = await a.call("res.company", "read", [[await ours()], ["nomenclature_id"]]);
    const gs1 = await a.ref("barcodes_gs1_nomenclature.default_gs1_nomenclature");
    await a.call("res.company", "write", [[company.id], {nomenclature_id: gs1}]);
    // # is one of the separators that nomenclature takes for FNC1.
    await check("G01", "product, lot, date and quantity in one code", async () => {
        const code = ean();
        const x = await w.product("Milk", {tracking: "lot", barcode: code});
        const t = await w.transfer("in", [[x, 24]]);
        await open(t);
        const text = await scanned(page, `010${code}1728123110LOT-GS#3724`);
        await finish();
        return same([text, await w.stockOf(x)], [`${x.name} LOT-GS: 24 / 24 Units`, {"Stock LOT-GS": 24}]);
    });
    await check("G02", "weight, for a product in kg and one in g", async () => {
        const [kg, g] = [await a.ref("uom.product_uom_kgm"), await a.ref("uom.product_uom_gram")];
        const [x, y] = [await w.product("Flour", {uom_id: kg}), await w.product("Saffron", {uom_id: g})];
        const t = await w.transfer("in", [[x, 12.5, kg], [y, 1500, g]]);
        await open(t);
        await scanned(page, `010${x.barcode}3102001250`);
        await scanned(page, `010${y.barcode}3103001500`);
        await finish();
        return same([await w.total(x), await w.total(y)], [12.5, 1500]);
    });
    await check("G04", "a wrong check digit: refused", async () => {
        const x = await w.product("Butter");
        const t = await w.transfer("in", [[x, 2]]);
        await open(t);
        const wrong = `${x.barcode.slice(0, 12)}${(Number(x.barcode[12]) + 1) % 10}`;
        const text = await scanned(page, `010${wrong}3702`);
        return same([text.startsWith("wrong: "), await w.booked(t)], [true, {}]) === true || text;
    });
    await check("G05", "SSCC of a pallet: is the package", async () => {
        const x = await w.product("Rice");
        const t = await w.transfer("in", [[x, 1]]);
        await open(t);
        await scanned(page, x.barcode);
        const body = `0${String(Date.now()).slice(-13).padStart(16, "3")}`;
        const sum = [...body].reverse().reduce((total, digit, at) => total + Number(digit) * (at % 2 ? 1 : 3), 0);
        const sscc = body + ((10 - (sum % 10)) % 10);
        const text = await scanned(page, `00${sscc}`);
        await finish();
        return same(await w.stockOf(x), {[`Stock ${sscc}`]: 1}) === true || `${text} ${JSON.stringify(await w.stockOf(x))}`;
    });
    await check("G06", "13 digits on the product, 14 on the label", async () => {
        const x = await w.product("Sugar");
        const t = await w.transfer("in", [[x, 2]]);
        await open(t);
        return same(await scanned(page, `010${x.barcode}`), `${x.name}: 1 / 2 Units`);
    });
    await check("G08", "GS1 on the first screen finds the product", async () => {
        const x = await w.product("Salt");
        await w.put(x, 3);
        await u.go("odoo/barcode");
        const text = await scanned(page, `010${x.barcode}10ANY`);
        return text.startsWith("Salt") || text;
    });
    await a.call("res.company", "write", [[company.id], {nomenclature_id: company.nomenclature_id[0]}]);
    await check("G07", "a label of the scale with the weight in it", async () => {
        const kg = await a.ref("uom.product_uom_kgm");
        const base = `21${String(Date.now()).slice(-5)}`;
        const digit = (code) => (10 - ([...code].reduce((sum, d, at) => sum + Number(d) * (at % 2 ? 3 : 1), 0) % 10)) % 10;
        const x = await w.product("Cheese", {uom_id: kg, barcode: `${base}00000${digit(`${base}00000`)}`});
        const t = await w.transfer("in", [[x, 5, kg]]);
        await open(t);
        const code = `${base}01250`;
        await scanned(page, code + digit(code));
        await u.settle(400);
        return same(await w.booked(t), {[x.id]: 1.25});
    });

    // -- settings per operation type
    const type = (id, vals) => a.call("stock.picking.type", "write", [[id], vals]);
    await check("S02", "refuse too many, refuse extra, no typing, nothing without a scan", async () => {
        const [x, y] = [await w.product("Ink"), await w.product("Stamp")];
        await type(w.in, {pan_barcode_over: "refuse", pan_barcode_extra: "refuse", pan_barcode_typing: false, pan_barcode_all: false});
        const t = await w.transfer("in", [[x, 1]]);
        await open(t);
        const empty = await scanned(page, "OBTVALI");
        await scanned(page, x.barcode);
        const over = await scanned(page, x.barcode);
        const extra = await scanned(page, y.barcode);
        await page.click(".o_pan_count");
        const pad = await page.locator(".o_pan_keys").count();
        const panel = await page.locator(".o_pan_panel").count();
        await type(w.in, {pan_barcode_over: "ask", pan_barcode_extra: "ask", pan_barcode_typing: true, pan_barcode_all: true});
        await u.settle();
        return same([empty, over, extra, pad, panel, await w.booked(t)], ["wrong: Nothing was scanned.", `wrong: ${x.name}: only 1 Units asked.`, `wrong: ${y.name} is not on this transfer.`, 0, 0, {[x.id]: 1}]);
    });
    await check("S02b", "destination required", async () => {
        const x = await w.product("Clip");
        await type(w.in, {pan_barcode_destination: "required"});
        const t = await w.transfer("in", [[x, 1]]);
        await open(t);
        await scanned(page, x.barcode);
        const text = await scanned(page, "OBTVALI");
        await scanned(page, w.shelves.A.barcode);
        await finish();
        await type(w.in, {pan_barcode_destination: "optional"});
        return same([text, await w.stockOf(x)], [`wrong: Scan where these go first: ${x.name}`, {"Shelf A": 1}]);
    });
    await check("P08", "packing required, and a package type to choose", async () => {
        const x = await w.product("Toy");
        await a.create("stock.package.type", {name: `Carton ${RUN}`});
        await type(w.in, {pan_barcode_pack: "required", set_package_type: true});
        const t = await w.transfer("in", [[x, 1]]);
        await open(t);
        await scanned(page, x.barcode);
        const text = await scanned(page, "OBTVALI");
        await press("pack");
        await page.waitForSelector(".o_pan_panel");
        await shot("package-type");
        await pick(`Carton ${RUN}`);
        await finish();
        await type(w.in, {pan_barcode_pack: "optional", set_package_type: false});
        const [quant] = await a.call("stock.quant", "search_read", [[["product_id", "=", x.id], ["location_id", "=", w.stock]], ["package_id"]]);
        const kind = quant.package_id && (await a.get("stock.package", quant.package_id[0], "package_type_id"));
        return same([text, kind && kind[1]], [`wrong: Not in a package yet: ${x.name}`, `Carton ${RUN}`]);
    });

    await check("M07", "a transfer that waits for another says so", async () => {
        const x = await w.product("Late");
        const t = await w.transfer("out", [[x, 1]]);
        await open(t);
        return (await page.locator("header").innerText()).includes("Waiting") || (await page.locator("header").innerText());
    });

    // -- pick, pack, ship
    await check("M06", "pick, then pack: the pack is ready with the lots that were picked", async () => {
        await a.call("stock.warehouse", "write", [[w.id], {delivery_steps: "pick_pack_ship"}]);
        const x = await w.product("Pill", {tracking: "lot"});
        await w.put(x, 5, {lot: await w.lot(x, `P1-${RUN}`)});
        await w.put(x, 5, {lot: await w.lot(x, `P2-${RUN}`)});
        // The first step by hand: what comes next is made by the route when it is validated.
        const src = w.stock;
        const [dest] = await a.get("stock.picking.type", w.pick, "default_location_dest_id");
        const move = [0, 0, {product_id: x.id, product_uom_qty: 4, product_uom: w.unit, location_id: src, location_dest_id: dest, location_final_id: w.customers}];
        const id = await a.create("stock.picking", {picking_type_id: w.pick, location_id: src, location_dest_id: dest, move_ids: [move]});
        await a.call("stock.picking", "action_confirm", [[id]]);
        await a.call("stock.picking", "action_assign", [[id]]);
        const t = {id, path: `odoo/barcode?screen=stock.picking-${id}`};
        await open(t);
        await scan(page, `P1-${RUN}`, `P1-${RUN}`, `P1-${RUN}`);
        await scanned(page, `P2-${RUN}`);
        await yes().catch(() => {});
        await finish();
        await page.locator("main .o_pan_card").first().click();
        await page.waitForSelector(".o_pan_footer");
        const text = await page.locator(".o_pan_row").innerText();
        await shot("pack-step");
        return (text.includes(`P1-${RUN}`) && text.includes(`P2-${RUN}`) && /0 \/ 4/.test(text.replaceAll("\n", " "))) || text;
    });
};
