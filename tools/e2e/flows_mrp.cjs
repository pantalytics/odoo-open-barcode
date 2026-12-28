// Copyright 2026 Pantalytics
// License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
// Manufacturing orders with a scanner. Needs pan_barcode_mrp.
const {check, open: browser, scan, scanned, said} = require("./lib.cjs");
const {same} = require("./data.cjs");
const {Making, MAKER} = require("./making.cjs");

module.exports = async ({w, u: other, shot: shoot}) => {
    const a = w.admin;
    const m = await new Making(w).setup();
    const maker = await w.person("maker", MAKER);
    const u = await browser(maker.login, {phone: true});
    const {page} = u;
    const press = (name) => page.click(`.o_pan_barcode button[name=${name}]`);
    const open = async (order) => {
        await page.goto("about:blank");
        await u.go(order.path);
        await page.waitForSelector(".o_pan_footer");
    };
    // Validate and answer with the buttons of these names, in this order. What was asked.
    const validate = async (...answers) => {
        const asked = [];
        await page.click(".o_pan_footer button[name=validate]");
        for (const answer of answers) {
            const button = page.locator(".o_pan_panel button", {hasText: answer});
            await button.waitFor();
            asked.push((await page.locator(".o_pan_panel").innerText()).replaceAll("\n", " "));
            await button.click();
        }
        return asked;
    };
    const finish = async (...answers) => {
        const asked = await validate(...answers);
        await page.waitForSelector("button[name=home]").catch(async () => {
            throw new Error(`not done: ${await said(page)}`);
        });
        return asked;
    };
    const type = async (qty) => {
        for (const key of String(qty)) {
            await page.click(`.o_pan_panel [data-key="${key}"]`);
        }
        await page.click(".o_pan_panel [name=ok]");
    };
    const shot = (name) => shoot(name, page);
    const rows = () => page.locator(".o_pan_row").evaluateAll((all) => all.map((row) => [row.querySelector(".o_pan_name").innerText.split(" ")[0], row.querySelector(".o_pan_qty").innerText].join(" ")));

    await check("W01", "the first screen: Manufacturing, its orders; the number of an order opens it, in parts", async () => {
        const [table, leg] = [await w.product("Table"), await w.product("Leg")];
        await w.put(leg, 40);
        await m.bom(table, [[leg, 4]]);
        const order = await m.order(table, 2);
        await u.go("odoo/barcode");
        const card = page.locator(`[data-type="${m.type}"]`);
        const ready = await card.locator(".o_pan_number").innerText();
        await card.click();
        await page.waitForSelector(`[data-id="${order.id}"]`);
        await shot("mrp-orders");
        await page.click(`[data-id="${order.id}"]`);
        await page.waitForSelector(".o_pan_footer");
        const parts = await page.locator(".o_pan_part").allInnerTexts();
        await u.go("odoo/barcode");
        await scan(page, order.name);
        await page.waitForSelector(".o_pan_footer");
        return same([ready, parts, await page.locator("h1").innerText()], ["1", ["Components", "Finished Product"], order.name]);
    });

    await check("W02", "scan a product, New Manufacturing Order, how many: an order that is reserved", async () => {
        const [table, leg] = [await w.product("Desk"), await w.product("Foot")];
        await w.put(leg, 40);
        await m.bom(table, [[leg, 4]]);
        await u.go("odoo/barcode");
        await scan(page, table.barcode);
        // Every warehouse has its own Manufacturing: no guess.
        await page.click(`.o_pan_barcode button[name=make][data-type="${m.type}"]`);
        await shot("mrp-how-many");
        await type(3);
        await page.waitForSelector(".o_pan_footer");
        const first = await rows();
        await u.go(`odoo/barcode?screen=type-${m.type}`);
        await press("new");
        const wrong = await scanned(page, leg.barcode);
        await scan(page, table.barcode);
        await page.waitForSelector(".o_pan_panel [name=ok]");
        await type(5);
        await page.waitForSelector(".o_pan_footer");
        const [one] = await a.call("mrp.production", "search_read", [[["product_id", "=", table.id]], ["picking_type_id"]], {order: "id", limit: 1});
        return same([one.picking_type_id[0] === m.type, first, wrong, await m.orders(table)], [true, ["Foot 0", "Desk 0"], `wrong: ${leg.name} has no bill of materials.`, [[3, "confirmed"], [5, "confirmed"]]]);
    });

    await check("W26", "scan the barcode of Manufacturing, the product, how many: a new order", async () => {
        const [table, leg] = [await w.product("Stool"), await w.product("Peg")];
        await w.put(leg, 40);
        await m.bom(table, [[leg, 3]]);
        const barcode = `${w.code}-MAKE`;
        await a.call("stock.picking.type", "write", [[m.type], {barcode}]);
        await u.go("odoo/barcode");
        const asks = await scanned(page, barcode);
        await scan(page, table.barcode);
        await page.waitForSelector(".o_pan_panel [name=ok]");
        await type(2);
        await page.waitForSelector(".o_pan_footer");
        return same([asks, await m.orders(table)], ["Scan the product to make", [[2, "confirmed"]]]);
    });

    await check("W02b", "the answer of a new order gets lost: asked again, still one order", async () => {
        const [table, leg] = [await w.product("Shelf"), await w.product("Bracket")];
        await w.put(leg, 40);
        await m.bom(table, [[leg, 2]]);
        await u.go("odoo/barcode");
        await scan(page, table.barcode);
        await page.click(`.o_pan_barcode button[name=make][data-type="${m.type}"]`);
        const lost = "**/pan.barcode/new_order**";
        await page.route(lost, async (route) => {
            await route.fetch();
            await route.abort("connectionreset");
        });
        await type(3);
        await page.waitForFunction(() => /Not connected/.test(document.querySelector(".o_pan_message").innerText));
        const kept = await page.locator(".o_pan_panel .o_pan_typed").innerText();
        await page.unroute(lost);
        await page.click(".o_pan_panel [name=ok]");
        await page.waitForSelector(".o_pan_footer");
        u.errors.splice(0);
        return same([kept.includes("3"), await m.orders(table)], [true, [[3, "confirmed"]]]);
    });

    await check("W03", "components and product scanned as asked, Validate: no question", async () => {
        const [table, leg, screw] = [await w.product("Stool"), await w.product("Peg"), await w.product("Screw")];
        await w.put(leg, 10);
        await w.put(screw, 50);
        await m.bom(table, [[leg, 3], [screw, 6]]);
        const order = await m.order(table, 2);
        await open(order);
        await scan(page, ...Array(6).fill(leg.barcode));
        await scanned(page, screw.barcode);
        await page.click(".o_pan_count");
        await type(12);
        await shot("mrp-order");
        await scan(page, table.barcode, table.barcode);
        await finish();
        await shot("mrp-done");
        return same([await m.state(order), await w.stockOf(leg), await w.stockOf(screw), await w.stockOf(table)], ["done", {Stock: 4}, {Stock: 38}, {Stock: 2}]);
    });

    await check("W04", "a component with a lot: reserved, another one, unknown; a serial number twice", async () => {
        const [table, glue, chip] = [await w.product("Lamp"), await w.product("Glue", {tracking: "lot"}), await w.product("Chip", {tracking: "serial"})];
        await w.put(glue, 5, {lot: await w.lot(glue, "GLU1")});
        await w.put(glue, 5, {lot: await w.lot(glue, "GLU2"), at: w.shelves.A.id});
        await w.put(chip, 1, {lot: await w.lot(chip, "CHI1")});
        await w.put(chip, 1, {lot: await w.lot(chip, "CHI2")});
        await m.bom(table, [[glue, 1], [chip, 2]]);
        await open(await m.order(table, 1));
        const lots = await a.call("mrp.production", "search_read", [[["product_id", "=", table.id]], ["id"]]);
        const reserved = await a.call("stock.move.line", "search_read", [[["move_id.raw_material_production_id", "=", lots[0].id], ["product_id", "=", glue.id]], ["lot_id"]]);
        const [mine, its] = reserved[0].lot_id[1] === "GLU1" ? ["GLU1", "GLU2"] : ["GLU2", "GLU1"];
        const texts = [await scanned(page, glue.barcode), await scanned(page, "GLU9"), await scanned(page, its)];
        await page.click(".o_pan_panel button[name=no]");
        texts.push(await scanned(page, mine));
        await scanned(page, chip.barcode);
        await scanned(page, "CHI1");
        await scanned(page, chip.barcode);
        texts.push(await scanned(page, "CHI1"));
        await scanned(page, "CHI2");
        await scanned(page, table.barcode);
        await finish();
        return same([texts, await w.total(glue), await w.stockOf(chip)], [["Now scan the lot number", `wrong: GLU9 is not a lot of ${glue.name}.`, `wrong: ${its} is not the lot that was reserved: ${mine}`, `${glue.name} ${mine}: 1 / 1 Units`, "wrong: CHI1 was already scanned."], 9, {}]);
    });

    await check("W05", "from another location, out of a package, a whole package", async () => {
        const [table, leg] = [await w.product("Bench"), await w.product("Plank")];
        const [open_, whole] = ["OPEN", "WHOLE"].map((name) => `PACK-${name}${w.code}`);
        const ids = [await a.create("stock.package", {name: open_}), await a.create("stock.package", {name: whole})];
        await w.put(leg, 5, {at: w.shelves.A.id});
        await w.put(leg, 5, {at: w.shelves.B.id, pack: ids[0]});
        await w.put(leg, 4, {at: w.shelves.C.id, pack: ids[1]});
        await m.bom(table, [[leg, 7]]);
        const order = await m.order(table, 1);
        await open(order);
        await scanned(page, w.shelves.A.barcode);
        await scan(page, leg.barcode, leg.barcode);
        await scanned(page, w.shelves.B.barcode);
        await scanned(page, leg.barcode);
        await scanned(page, whole);
        await scanned(page, table.barcode);
        await finish();
        return same([await w.stockOf(leg), await w.stockOf(table)], [{"Shelf A": 3, [`Shelf B ${open_}`]: 4}, {Stock: 1}]);
    });

    await check("W06", "more than planned and not on the order: asked once; blocked: refused", async () => {
        const [table, leg, extra] = [await w.product("Rack"), await w.product("Pole"), await w.product("Clip")];
        await w.put(leg, 40);
        await w.put(extra, 40);
        await m.bom(table, [[leg, 1]], {consumption: "warning"});
        const order = await m.order(table, 1);
        await open(order);
        await scan(page, leg.barcode);
        const over = await scanned(page, leg.barcode);
        await page.click(".o_pan_panel button[name=yes]");
        const more = await scanned(page, extra.barcode);
        await page.click(".o_pan_panel button[name=yes]");
        await scanned(page, extra.barcode);
        await scanned(page, table.barcode);
        const asked = await finish("Validate Anyway");
        const strict = await w.product("Safe");
        await m.bom(strict, [[leg, 1]], {consumption: "strict"});
        const blocked = await m.order(strict, 1);
        await open(blocked);
        await scanned(page, leg.barcode);
        const texts = [await scanned(page, leg.barcode), await scanned(page, extra.barcode)];
        return same(
            [over, more, /Pole.*2 \/ 1 Units/.test(asked[0]), await w.total(leg), await w.total(extra), texts],
            [`wrong: ${leg.name}: only 1 Units asked.`, `wrong: ${extra.name} is not on ${order.name}.`, true, 38, 38, [`wrong: ${leg.name}: only 1 Units asked.`, `wrong: ${extra.name} is not on ${blocked.name}.`]]
        );
    });

    await check("W07", "New Number for the lot; one lot an order; a serial number for each piece", async () => {
        const [paint, robot, base] = [await w.product("Paint", {tracking: "lot"}), await w.product("Robot", {tracking: "serial"}), await w.product("Base")];
        await w.put(base, 40);
        await m.bom(paint, [[base, 1]]);
        await m.bom(robot, [[base, 1]]);
        const order = await m.order(paint, 3);
        await open(order);
        await scanned(page, paint.barcode);
        await shot("mrp-lot");
        await press("number");
        await page.waitForFunction(() => document.querySelector(".o_pan_message").innerText.includes("1 / 3"));
        await scan(page, paint.barcode, paint.barcode);
        const second = await scanned(page, "OTHER");
        await finish("As Planned");
        const [lot] = Object.keys(await w.stockOf(paint));
        const robots = await m.order(robot, 2);
        await open(robots);
        await scanned(page, robot.barcode);
        await scanned(page, `R1${w.code}`);
        await scanned(page, robot.barcode);
        const twice = await scanned(page, `R1${w.code}`);
        await press("number");
        await page.waitForFunction(() => document.querySelector(".o_pan_message").innerText.includes("2 / 2"));
        await finish("As Planned");
        const again = await m.order(robot, 1);
        await open(again);
        await scanned(page, robot.barcode);
        const known = await scanned(page, `R1${w.code}`);
        const name = lot.replace("Stock ", "");
        return same(
            [second, twice, known.startsWith("wrong: "), await w.stockOf(paint), await w.total(robot), Object.keys(await w.stockOf(robot)).length],
            [`wrong: ${order.name} makes lot ${name}.`, `wrong: R1${w.code} was already scanned.`, true, {[`Stock ${name}`]: 3}, 2, 2]
        );
    });

    await check("W08", "makes 3 of 10: the rest in a backorder with its components", async () => {
        const [table, leg] = [await w.product("Shelf"), await w.product("Rod")];
        await w.put(leg, 40);
        await m.bom(table, [[leg, 4]]);
        const order = await m.order(table, 10);
        await open(order);
        await scanned(page, table.barcode);
        await page.click(".o_pan_count");
        await type(3);
        const asked = await finish("As Planned", "Create Backorder");
        await page.click(".o_pan_cards button");
        await page.waitForSelector(".o_pan_footer");
        const left = await page.locator(".o_pan_asked").allInnerTexts();
        return same([asked.length, /Rod.*12 Units/.test(asked[0]), /Shelf.*7 Units/.test(asked[1]), await m.orders(table), left, await w.total(leg), await w.total(table)], [2, true, true, [[3, "done"], [7, "confirmed"]], ["28", "7"], 28, 3]);
    });

    await check("W09", "a by-product with a lot; one that was forgotten is asked", async () => {
        const [table, log, dust] = [await w.product("Beam"), await w.product("Log"), await w.product("Dust", {tracking: "lot"})];
        await w.put(log, 40);
        await m.bom(table, [[log, 1]], {made: [[dust, 2]]});
        await open(await m.order(table, 1));
        await scan(page, log.barcode);
        await scanned(page, table.barcode);
        await validate("As Planned");
        await page.locator(".o_pan_message", {hasText: "Scan the lot"}).waitFor();
        const refused = await said(page);
        await scanned(page, dust.barcode);
        await scanned(page, `D1${w.code}`);
        await scanned(page, dust.barcode);
        await shot("mrp-by-product");
        await finish();
        return same([refused, await w.stockOf(dust), await w.total(log)], [`wrong: Scan the lot or serial number of ${dust.name}.`, {[`Stock D1${w.code}`]: 2}, 39]);
    });

    await check("W10", "the product to a location and in a package; the component after it to neither", async () => {
        const [table, leg] = [await w.product("Chair"), await w.product("Slat")];
        await w.put(leg, 10, {at: w.shelves.B.id});
        await w.put(leg, 10, {at: w.shelves.C.id});
        await m.bom(table, [[leg, 1]]);
        await open(await m.order(table, 2));
        await scanned(page, table.barcode);
        const texts = [await scanned(page, w.shelves.A.barcode), await scanned(page, `PACK-N${w.code}`)];
        await scanned(page, leg.barcode);
        texts.push(await scanned(page, w.shelves.C.barcode));
        await scanned(page, leg.barcode);
        await scanned(page, table.barcode);
        await finish();
        return same([texts, await w.stockOf(table), (await w.stockOf(leg))["Shelf C"]], [["1 scans put in Stock/Shelf A", `Packed in PACK-N${w.code}`, "Take from Stock/Shelf C"], {[`Shelf A PACK-N${w.code}`]: 1, Stock: 1}, 9]);
    });

    await check("W11", "only the product was scanned: as planned, or only what was scanned", async () => {
        const [table, leg, nail] = [await w.product("Box"), await w.product("Lid"), await w.product("Nail")];
        await w.put(leg, 10);
        await w.put(nail, 10);
        await m.bom(table, [[leg, 1], [nail, 2]]);
        await open(await m.order(table, 1));
        await scanned(page, table.barcode);
        await page.click(".o_pan_footer button[name=validate]");
        await page.waitForSelector(".o_pan_panel");
        await shot("mrp-components");
        await page.click(".o_pan_panel button[name=no]");
        await finish("As Planned");
        const planned = [await w.total(leg), await w.total(nail)];
        await open(await m.order(table, 1));
        await scan(page, table.barcode);
        await scanned(page, nail.barcode);
        await finish("Only What Was Scanned");
        return same([planned, await w.total(leg), await w.total(nail), await w.total(table)], [[9, 8], 9, 7, 2]);
    });

    await check("W12", "nothing scanned: asked, and then all of it", async () => {
        const [table, leg] = [await w.product("Crate"), await w.product("Board")];
        await w.put(leg, 10);
        await m.bom(table, [[leg, 2]]);
        await open(await m.order(table, 2));
        const [asked] = await finish("Take Everything");
        return same([/Nothing was scanned/.test(asked), await w.total(leg), await w.total(table)], [true, 6, 2]);
    });

    await check("W13", "undo a component and a finished lot: as before, and the new lot is gone", async () => {
        const [paint, base] = [await w.product("Ink", {tracking: "lot"}), await w.product("Water")];
        await w.put(base, 10);
        await m.bom(paint, [[base, 1]]);
        const order = await m.order(paint, 2);
        await open(order);
        await scan(page, base.barcode, paint.barcode);
        await scanned(page, `I1${w.code}`);
        await u.settle(500);
        const made = await a.count("stock.lot", [["name", "=", `I1${w.code}`]]);
        await scan(page, "OBTUNDO");
        await scanned(page, "OBTUNDO");
        await u.settle(500);
        const [now] = await a.call("mrp.production", "read", [[order.id], ["qty_producing", "lot_producing_ids"]]);
        return same([made, await a.count("stock.lot", [["name", "=", `I1${w.code}`]]), now.qty_producing, now.lot_producing_ids, await rows()], [1, 0, 0, [], ["Water 0", "Ink 0"]]);
    });

    await check("W14", "scrap a component: asked how many and once more, off the stock once", async () => {
        const [table, leg] = [await w.product("Door"), await w.product("Hinge")];
        await w.put(leg, 10);
        await m.bom(table, [[leg, 2]]);
        const order = await m.order(table, 1);
        await open(order);
        await scanned(page, leg.barcode);
        await press("menu");
        await press("scrap");
        await scanned(page, leg.barcode);
        await page.waitForSelector(".o_pan_panel [name=ok]");
        await shot("mrp-scrap");
        await type(3);
        const text = await page.locator(".o_pan_panel h2").innerText();
        await page.click(".o_pan_panel .btn-primary");
        await page.locator(".o_pan_message", {hasText: "Scrapped"}).waitFor();
        await u.settle(500);
        const stock = await w.total(leg);
        await scan(page, leg.barcode);
        await scanned(page, table.barcode);
        await finish();
        return same([text, stock, await w.total(leg), await a.count("stock.scrap", [["production_id", "=", order.id], ["state", "=", "done"]])], [`Scrap ${leg.name}: 3 Units?`, 7, 5, 1]);
    });

    await check("W15", "network lost while scanning, Validate twice in two tabs: once", async () => {
        const [table, leg] = [await w.product("Gate"), await w.product("Bar")];
        await w.put(leg, 20);
        await m.bom(table, [[leg, 2]]);
        const order = await m.order(table, 3);
        await open(order);
        await page.route("**/pan.barcode/save", (route) => route.abort("connectionreset"));
        await scan(page, ...Array(6).fill(leg.barcode), ...Array(3).fill(table.barcode));
        await page.waitForSelector(".o_pan_offline");
        await page.locator(".o_pan_row", {hasText: "Gate"}).filter({hasText: "3"}).waitFor();
        const before = await rows();
        await page.unroute("**/pan.barcode/save");
        await page.click(".o_pan_offline button");
        await page.waitForSelector(".o_pan_offline", {state: "detached"});
        const second = await u.context.newPage();
        await second.goto(page.url());
        await second.waitForSelector(".o_pan_footer");
        await Promise.all([page.locator("button[name=validate]").dblclick(), second.locator("button[name=validate]").dblclick()]);
        await Promise.all([page, second].map((one) => one.waitForSelector("button[name=home]")));
        await second.close();
        u.errors.splice(0); // the network was away
        return same([before, await m.orders(table), await w.total(leg), await w.total(table)], [["Bar 6", "Gate 3"], [[3, "done"]], 14, 3]);
    });

    await check("W16", "the office changes the quantity on the form: seen within seconds", async () => {
        const [table, leg] = [await w.product("Fence"), await w.product("Post")];
        await w.put(leg, 40);
        await m.bom(table, [[leg, 1]]);
        const order = await m.order(table, 9);
        await open(order);
        await scanned(page, table.barcode);
        await u.settle(500);
        await a.call("mrp.production", "write", [[order.id], {qty_producing: 5}]);
        await page.waitForFunction(() => [...document.querySelectorAll(".o_pan_qty")].at(-1).innerText === "5", null, {timeout: 12000});
        await scanned(page, table.barcode);
        await u.settle(500);
        return same(await a.get("mrp.production", order.id, "qty_producing"), 6);
    });

    await check("W17", "somebody of Inventory only: no Manufacturing, and the order is refused", async () => {
        const [table, leg] = [await w.product("Panel"), await w.product("Strip")];
        await m.bom(table, [[leg, 1]]);
        const order = await m.order(table, 1);
        await other.go("odoo/barcode");
        const types = await other.page.locator(`[data-type="${m.type}"]`).count();
        const text = await scanned(other.page, order.name);
        await other.go(order.path);
        const shown = await other.page.locator(".o_pan_footer").count();
        return same([types, text, shown], [0, `wrong: Unknown barcode: ${order.name}`, 0]);
    });

    await check("W21", "a kit as component, a component in dozens, an order in dozens", async () => {
        const [table, kit, leg, screw] = [await w.product("Cabin"), await w.product("Set"), await w.product("Wall"), await w.product("Rivet")];
        await w.put(leg, 60);
        await w.put(screw, 400);
        await m.bom(kit, [[leg, 2]], {type: "phantom"});
        await m.bom(table, [[kit, 1], [screw, 1, w.dozen]]);
        const order = await m.order(table, 1, {product_uom_id: w.dozen});
        await open(order);
        const asked = await page.locator(".o_pan_asked").allInnerTexts();
        await scanned(page, table.barcode);
        await page.click(".o_pan_count");
        await type(7);
        await finish("As Planned", "No Backorder");
        return same([asked.sort(), await w.total(table), await w.total(leg), await w.total(screw)], [["12", "144", "24"], 7, 46, 316]);
    });

    await check("mrp", "no error in the browser", () => u.errors.splice(0).join(" | ") || true);
    await u.close();
};
