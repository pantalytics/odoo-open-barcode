// Copyright 2026 Pantalytics
// License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
// Receiving, lots, packages, picking and moving. After every flow: what is in stock against what was scanned.
const {RUN, check, scan, scanned, said} = require("./lib.cjs");
const {same} = require("./data.cjs");

module.exports = async ({w, u, shot, press, finish, yes, no, open}) => {
    const p = {};
    for (const name of ["Bolt", "Nut", "Washer", "Hinge", "Plate"]) {
        p[name] = await w.product(name);
    }
    const lotted = await w.product("Glue", {tracking: "lot"});
    const serial = await w.product("Drill", {tracking: "serial"});
    const page = u.page;

    // -- home
    await check("H01", "home shows the operation types with what waits", async () => {
        await w.transfer("in", [[p.Bolt, 1]]);
        await u.go("odoo/barcode");
        await shot("home");
        return same(await page.locator(`[data-type="${w.in}"] .o_pan_number`).innerText(), "1");
    });
    await check("H02", "scanning a transfer opens it", async () => {
        const t = await w.transfer("in", [[p.Bolt, 1]]);
        await scan(page, t.name);
        await page.waitForSelector(".o_pan_footer");
        return (await page.locator("h1").innerText()) === t.name;
    });
    await check("H03", "scanning a source with two transfers lists them, with one opens it", async () => {
        const origin = `ORD-${RUN}`;
        const t = await w.transfer("in", [[p.Bolt, 1]], {origin});
        await u.go("odoo/barcode");
        await scan(page, origin);
        await page.waitForSelector(".o_pan_footer");
        const one = (await page.locator("h1").innerText()) === t.name;
        await w.transfer("in", [[p.Bolt, 1]], {origin});
        await u.go("odoo/barcode");
        await scanned(page, origin);
        return one && same(await page.locator("main .o_pan_card").count(), 2);
    });
    await check("H04", "scanning a product shows where it is and what waits for it", async () => {
        await w.put(p.Hinge, 7, {at: w.shelves.A.id});
        await w.transfer("out", [[p.Hinge, 2]]);
        await u.go("odoo/barcode");
        await scanned(page, p.Hinge.barcode);
        const text = await page.locator("main").innerText();
        await shot("info");
        return (/Shelf A/.test(text) && /7 Units/.test(text) && /5 available/.test(text) && /OUT/.test(text)) || text;
    });
    await check("H05", "scanning an operation type: a new receipt, but the list of the deliveries", async () => {
        const [receipts, deliveries] = await w.admin.call("stock.picking.type", "read", [[w.in, w.out], ["barcode"]]);
        await u.go("odoo/barcode");
        await scan(page, receipts.barcode);
        await page.waitForSelector(".o_pan_footer");
        const [name, lines] = [await page.locator("h1").innerText(), await page.locator(".o_pan_row").count()];
        await u.go("odoo/barcode");
        await scan(page, deliveries.barcode);
        await page.waitForSelector("button[name=new]");
        const list = (await page.locator(".o_pan_footer").count()) === 0;
        await u.go(`odoo/barcode?screen=type-${w.in}`);
        await shot("transfers");
        const many = (await page.locator("main .o_pan_card").count()) >= 4;
        await scan(page, receipts.barcode);
        await page.waitForSelector(".o_pan_footer");
        return same([lines, list, many, await page.locator("h1").innerText()], [0, true, true, name]);
    });
    await check("H06", "an unknown code: wrong, with the code on the screen", async () => {
        await u.go("odoo/barcode");
        return same(await scanned(page, "NOBODY-KNOWS"), "wrong: Unknown barcode: NOBODY-KNOWS");
    });
    await check("H07", "New on receipts: unplanned, no question, booked", async () => {
        await u.go(`odoo/barcode?screen=type-${w.in}`);
        await page.click("button[name=new]");
        await page.waitForSelector(".o_pan_footer");
        const name = await page.locator("h1").innerText();
        const text = await scanned(page, p.Plate.barcode);
        await scanned(page, p.Plate.barcode);
        await finish();
        const [id] = await w.admin.call("stock.picking", "search", [[["name", "=", name]]]);
        return same([text, await w.total(p.Plate), await w.state({id})], [`${p.Plate.name}: 1 Units`, 2, "done"]);
    });
    await check("H08", "New three times: one empty transfer", async () => {
        const domain = [["picking_type_id", "=", w.in], ["state", "=", "draft"]];
        for (let i = 0; i < 3; i++) {
            await u.go(`odoo/barcode?screen=type-${w.in}`);
            await page.click("button[name=new]");
            await page.waitForSelector(".o_pan_footer");
        }
        return same(await w.admin.count("stock.picking", domain), 1);
    });

    // -- receiving
    await check("R01", "three products as asked: done, stock is what was scanned", async () => {
        const t = await w.transfer("in", [[p.Bolt, 5], [p.Nut, 3], [p.Washer, 2]]);
        await open(t);
        await shot("receipt-start");
        await scan(page, ...Array(5).fill(p.Bolt.barcode), ...Array(3).fill(p.Nut.barcode), p.Washer.barcode);
        await page.waitForTimeout(500);
        await shot("receipt");
        await scanned(page, p.Washer.barcode);
        await finish();
        await shot("done");
        return same([await w.state(t), await w.total(p.Bolt), await w.total(p.Nut), await w.total(p.Washer), await w.backorders(t)], ["done", 5, 3, 2, 0]);
    });
    await check("R02", "the same product ten times without a pause: ten", async () => {
        const t = await w.transfer("in", [[p.Bolt, 20]]);
        await open(t);
        await scan(page, ...Array(10).fill(p.Bolt.barcode));
        await u.settle(800);
        return same([await page.locator(".o_pan_current .o_pan_count strong").innerText(), await w.booked(t)], ["10", {[p.Bolt.id]: 10}]);
    });
    await check("R03", "typing 250", async () => {
        const t = await w.transfer("in", [[p.Nut, 250]]);
        await open(t);
        await scanned(page, p.Nut.barcode);
        await page.click(".o_pan_count");
        await shot("numpad");
        for (const key of "250") {
            await page.click(`[data-key="${key}"]`);
        }
        await page.click(".o_pan_panel button[name=ok]");
        await u.settle(500);
        return same(await w.booked(t), {[p.Nut.id]: 250});
    });
    await check("R04", "less than asked: asked once, the backorder has the rest", async () => {
        const t = await w.transfer("in", [[p.Washer, 10]]);
        const before = await w.total(p.Washer);
        await open(t);
        await scan(page, ...Array(4).fill(p.Washer.barcode));
        await press("validate");
        await page.waitForSelector(".o_pan_panel");
        await shot("backorder");
        await page.click(".o_pan_panel .btn-primary");
        await page.waitForSelector("button[name=home]");
        const [back] = await w.admin.call("stock.picking", "search_read", [[["backorder_id", "=", t.id]], ["move_ids"]]);
        const rest = await w.admin.get("stock.move", back.move_ids[0], "product_uom_qty");
        return same([await w.state(t), (await w.total(p.Washer)) - before, rest], ["done", 4, 6]);
    });
    await check("R04b", "less than asked, no backorder", async () => {
        const t = await w.transfer("in", [[p.Washer, 10]]);
        const before = await w.total(p.Washer);
        await open(t);
        await scanned(page, p.Washer.barcode);
        await press("validate");
        await page.click(".o_pan_panel .btn-light >> nth=0");
        await page.waitForSelector("button[name=home]");
        return same([await w.state(t), (await w.total(p.Washer)) - before, await w.backorders(t)], ["done", 1, 0]);
    });
    await check("R05", "one too many: a question once; No leaves it", async () => {
        const t = await w.transfer("in", [[p.Bolt, 2]]);
        await open(t);
        await scan(page, p.Bolt.barcode, p.Bolt.barcode);
        const text = await scanned(page, p.Bolt.barcode);
        await shot("too-many");
        await no();
        await u.settle();
        const first = await w.booked(t);
        await scanned(page, p.Bolt.barcode);
        await yes();
        const again = await scanned(page, p.Bolt.barcode);
        await u.settle(500);
        return same([text, first, again, await w.booked(t)], [`wrong: ${p.Bolt.name}: only 2 Units asked.`, {[p.Bolt.id]: 2}, `${p.Bolt.name}: 4 / 2 Units`, {[p.Bolt.id]: 4}]);
    });
    await check("R06", "a product that was not asked: a question", async () => {
        const t = await w.transfer("in", [[p.Bolt, 1]]);
        await open(t);
        const text = await scanned(page, p.Nut.barcode);
        await yes();
        await u.settle(500);
        return same([text, await w.booked(t)], [`wrong: ${p.Nut.name} is not on this transfer.`, {[p.Nut.id]: 1}]);
    });
    await check("R07", "a location after a product: those go there, the next do not", async () => {
        const [x, y] = [await w.product("Chair"), await w.product("Table")];
        const t = await w.transfer("in", [[x, 2], [y, 1]]);
        await open(t);
        await scan(page, x.barcode, x.barcode, w.shelves.A.barcode);
        await scanned(page, y.barcode);
        await finish();
        return same([await w.stockOf(x), await w.stockOf(y)], [{"Shelf A": 2}, {Stock: 1}]);
    });
    await check("R08", "a location first: products go there until another location", async () => {
        const [x, y] = [await w.product("Lamp"), await w.product("Cable")];
        const t = await w.transfer("in", [[x, 2], [y, 1]]);
        await open(t);
        await scan(page, w.shelves.B.barcode, x.barcode, y.barcode, w.shelves.C.barcode);
        await scanned(page, x.barcode);
        await finish();
        return same([await w.stockOf(x), await w.stockOf(y)], [{"Shelf B": 1, "Shelf C": 1}, {"Shelf B": 1}]);
    });
    await check("R09", "a location of another warehouse: refused", async () => {
        const other = await w.admin.create("stock.location", {name: "Elsewhere", barcode: `ELSE-${RUN}`, usage: "internal"});
        const t = await w.transfer("in", [[p.Bolt, 1]]);
        await open(t);
        await scanned(page, p.Bolt.barcode);
        const text = await scanned(page, `ELSE-${RUN}`);
        return (other && /^wrong: .*Elsewhere is not in/.test(text)) || text;
    });
    await check("R10", "a box of 12: twelve pieces, one box", async () => {
        const x = await w.product("Screw", {uom_ids: [[6, 0, [w.dozen]]]});
        const box = await w.box(x, w.dozen);
        const t = await w.transfer("in", [[x, 30]]);
        await open(t);
        await scan(page, box, box);
        const text = await scanned(page, x.barcode);
        for (let i = 0; i < 40 && (await w.booked(t))[x.id] !== 25; i++) {
            await page.waitForTimeout(250);
        }
        const lines = await w.admin.call("stock.move.line", "search_read", [[["picking_id", "=", t.id], ["picked", "=", true]], ["quantity", "product_uom_id"]]);
        return same([text, lines.map((line) => [line.quantity, line.product_uom_id[1]]).sort()], [`${x.name}: 25 / 30 Units`, [[1, "Units"], [2, "Dozens"]]]);
    });
    await check("R11", "asked in dozens, scanned per piece", async () => {
        const x = await w.product("Pen", {uom_ids: [[6, 0, [w.dozen]]]});
        const t = await w.transfer("in", [[x, 2, w.dozen]]);
        await open(t);
        await scan(page, ...Array(7).fill(x.barcode));
        await press("validate");
        await page.click(".o_pan_panel .btn-primary");
        await page.waitForSelector("button[name=home]");
        const [back] = await w.admin.call("stock.move", "search_read", [[["picking_id.backorder_id", "=", t.id]], ["product_qty"]]);
        // Odoo keeps the rest in dozens with 2 decimals: 1.42 dozen is 17.04 pieces.
        return same([await w.total(x), Math.round(back.product_qty)], [7, 17]);
    });
    await check("R12", "one too many and Undo: asked again", async () => {
        const x = await w.product("Brush");
        const t = await w.transfer("in", [[x, 3]]);
        await open(t);
        await scan(page, x.barcode, x.barcode, x.barcode);
        const text = await scanned(page, "OBTUNDO");
        await u.settle(500);
        const lines = await w.admin.call("stock.move.line", "search_read", [[["picking_id", "=", t.id]], ["quantity", "picked"]]);
        const total = (picked) => lines.filter((line) => line.picked === picked).reduce((sum, line) => sum + line.quantity, 0);
        return same([text, total(true), total(false)], [`Undone: ${x.name}`, 2, 1]);
    });
    await check("R13", "validating with nothing scanned asks first", async () => {
        const x = await w.product("Rope");
        const t = await w.transfer("in", [[x, 3]]);
        await open(t);
        await press("validate");
        await page.waitForSelector(".o_pan_panel");
        const before = await w.state(t);
        await no();
        await press("validate");
        await page.click(".o_pan_panel .btn-primary");
        await page.waitForSelector("button[name=home]");
        return same([before, await w.state(t), await w.total(x)], ["assigned", "done", 3]);
    });

    // -- lots and serial numbers
    await check("L01", "two new lots on a receipt", async () => {
        const t = await w.transfer("in", [[lotted, 5]]);
        await open(t);
        const wait = await scanned(page, lotted.barcode);
        await shot("lot-wait");
        await scan(page, "L-ONE", lotted.barcode, lotted.barcode, "L-TWO");
        await scanned(page, "L-TWO");
        await finish();
        return same([wait, await w.stockOf(lotted)], ["Now scan the lot number", {"Stock L-ONE": 3, "Stock L-TWO": 2}]);
    });
    await check("L03", "serial numbers, one of them twice", async () => {
        const t = await w.transfer("in", [[serial, 3]]);
        await open(t);
        await scan(page, serial.barcode, "SN-1", "SN-2");
        const twice = await scanned(page, "SN-2");
        await scanned(page, "SN-3");
        await finish();
        return same([twice, await w.stockOf(serial)], ["wrong: SN-2 was already scanned.", {"Stock SN-1": 1, "Stock SN-2": 1, "Stock SN-3": 1}]);
    });
    await check("L04", "a serial number that is in stock cannot come in again", async () => {
        const t = await w.transfer("in", [[serial, 1]]);
        await open(t);
        await scanned(page, serial.barcode);
        return same([await scanned(page, "SN-1"), await w.booked(t)], ["wrong: SN-1 is already in stock.", {}]);
    });
    await check("L05", "validating while a lot is missing: not booked", async () => {
        const t = await w.transfer("in", [[lotted, 5]]);
        await open(t);
        await scanned(page, lotted.barcode);
        const text = await scanned(page, "OBTVALI");
        return same([text, await w.state(t)], ["wrong: Scan the lot or serial number first", "assigned"]);
    });
    await check("L06", "a product while waiting for a lot is that product, and the other is named as not counted", async () => {
        const t = await w.transfer("in", [[lotted, 5], [p.Bolt, 1]]);
        await open(t);
        await scanned(page, lotted.barcode);
        const text = await scanned(page, p.Bolt.barcode);
        await u.settle();
        return same([text, await w.booked(t)], [`${p.Bolt.name}: 1 / 1 Units\nNot counted: ${lotted.name}`, {[p.Bolt.id]: 1}]);
    });
    await check("L07", "the reserved lot, without the product", async () => {
        const t = await w.transfer("out", [[lotted, 2]]);
        await open(t);
        await scan(page, "L-ONE");
        await scanned(page, "L-ONE");
        await finish();
        return same(await w.stockOf(lotted), {"Stock L-ONE": 1, "Stock L-TWO": 2});
    });
    await check("L08", "another lot than reserved: a question, and the other is free again", async () => {
        const t = await w.transfer("out", [[lotted, 1]]);
        await open(t);
        const text = await scanned(page, "L-TWO");
        await yes();
        await u.settle(500);
        const [one] = await w.admin.call("stock.quant", "search_read", [[["product_id", "=", lotted.id], ["lot_id.name", "=", "L-ONE"], ["location_id", "=", w.stock]], ["reserved_quantity"]]);
        await finish();
        return same([text, one.reserved_quantity, await w.stockOf(lotted)], [`wrong: L-TWO is not the lot that was reserved: L-ONE`, 0, {"Stock L-ONE": 1, "Stock L-TWO": 1}]);
    });
    await check("L09", "an unknown lot on a delivery: refused", async () => {
        const t = await w.transfer("out", [[lotted, 1]]);
        await open(t);
        await scanned(page, lotted.barcode);
        const text = await scanned(page, "L-NEVER");
        return same([text, await w.booked(t)], [`wrong: L-NEVER is not a lot of ${lotted.name}.`, {}]);
    });
    await check("L10", "one lot number on two products: the product scanned last decides", async () => {
        const [x, y] = [await w.product("Paint", {tracking: "lot"}), await w.product("Primer", {tracking: "lot"})];
        for (const product of [x, y]) {
            await w.put(product, 5, {lot: await w.lot(product, "TWIN")});
        }
        const t = await w.transfer("out", [[x, 1], [y, 1]]);
        await open(t);
        const alone = await scanned(page, "TWIN");
        await scanned(page, y.barcode);
        const text = await scanned(page, "TWIN");
        return same([alone, text], ["wrong: TWIN is a lot of several products. Scan the product first.", `${y.name} TWIN: 1 / 1 Units`]);
    });

    // -- packages
    await check("P01", "products and then a new package number", async () => {
        const [x, y] = [await w.product("Mug"), await w.product("Bowl")];
        const t = await w.transfer("in", [[x, 2], [y, 1]]);
        await open(t);
        await scan(page, x.barcode, x.barcode, `PACK-${RUN}`);
        await scanned(page, y.barcode);
        await finish();
        return same([await w.stockOf(x), await w.stockOf(y)], [{[`Stock PACK-${RUN}`]: 2}, {Stock: 1}]);
    });
    await check("P02", "Put in Pack without a barcode", async () => {
        const x = await w.product("Vase");
        const t = await w.transfer("in", [[x, 2]]);
        await open(t);
        await scan(page, x.barcode);
        await scanned(page, x.barcode);
        await press("pack");
        await u.settle(500);
        await shot("packed");
        await finish();
        const [key] = Object.keys(await w.stockOf(x));
        return /^Stock PACK\d+/.test(key) || key;
    });
    const boxed = await w.product("Jar");
    const pack = await w.admin.create("stock.package", {name: `BOX-${RUN}`});
    await check("P03", "a whole package in one scan, and not twice", async () => {
        await w.put(boxed, 6, {pack});
        const t = await w.transfer("out", [[boxed, 6]]);
        await open(t);
        const text = await scanned(page, `BOX-${RUN}`);
        const again = await scanned(page, `BOX-${RUN}`);
        await finish();
        const [quant] = await w.admin.call("stock.quant", "search_read", [[["package_id", "=", pack]], ["quantity", "location_id"]]);
        return same([text, again, quant.quantity, quant.location_id[0], await w.stockOf(boxed)], [`BOX-${RUN}: everything in it`, `wrong: BOX-${RUN} was already scanned.`, 6, w.customers, {}]);
    });
    await check("P05", "a package that is somewhere else: refused, with where", async () => {
        const t = await w.transfer("out", [[boxed, 1]]);
        await open(t);
        const text = await scanned(page, `BOX-${RUN}`);
        return /^wrong: BOX-.* is in .*Customers/.test(text) || text;
    });
    await check("P06", "two out of a package of ten", async () => {
        const x = await w.product("Can");
        const box = await w.admin.create("stock.package", {name: `TEN-${RUN}`});
        await w.put(x, 10, {pack: box});
        const t = await w.transfer("out", [[x, 2]]);
        await open(t);
        await scan(page, x.barcode);
        await scanned(page, x.barcode);
        await finish();
        return same(await w.stockOf(x), {[`Stock TEN-${RUN}`]: 8});
    });

    // -- picking and moving
    await check("M01", "a delivery from two locations, in the order of the locations", async () => {
        const [x, y] = [await w.product("Axe"), await w.product("Saw")];
        await w.put(x, 4, {at: w.shelves.B.id});
        await w.put(y, 4, {at: w.shelves.A.id});
        const t = await w.transfer("out", [[x, 2], [y, 1]]);
        await open(t);
        const rows = await page.locator(".o_pan_row").allInnerTexts();
        await scan(page, w.shelves.A.barcode, y.barcode, w.shelves.B.barcode, x.barcode);
        await page.waitForTimeout(300);
        await shot("picking");
        await scanned(page, x.barcode);
        await finish();
        return same([rows.map((row) => /Shelf \w/.exec(row)?.[0]), await w.stockOf(x), await w.stockOf(y)], [["Shelf A", "Shelf B"], {"Shelf B": 2}, {"Shelf A": 3}]);
    });
    await check("M02", "location required: the product first is not counted", async () => {
        const x = await w.product("Rake");
        await w.put(x, 4, {at: w.shelves.A.id});
        await w.admin.call("stock.picking.type", "write", [[w.out], {pan_barcode_source: "required"}]);
        const t = await w.transfer("out", [[x, 1]]);
        await open(t);
        const text = await scanned(page, x.barcode);
        await scanned(page, w.shelves.A.barcode);
        const good = await scanned(page, x.barcode);
        await w.admin.call("stock.picking.type", "write", [[w.out], {pan_barcode_source: "optional"}]);
        return same([text, good], ["wrong: Scan the location first", `${x.name}: 1 / 1 Units`]);
    });
    await check("M03", "from another location than reserved: the reservation there is free", async () => {
        const x = await w.product("Spade");
        await w.put(x, 2, {at: w.shelves.A.id});
        await w.put(x, 2, {at: w.shelves.B.id});
        const t = await w.transfer("out", [[x, 2]]);
        await open(t);
        await scan(page, w.shelves.B.barcode, x.barcode);
        await scanned(page, x.barcode);
        await finish();
        return same(await w.stockOf(x), {"Shelf A": 2});
    });
    await check("M04", "not in stock at that location: a question", async () => {
        const x = await w.product("Hoe");
        await w.put(x, 2, {at: w.shelves.A.id});
        const t = await w.transfer("out", [[x, 2]]);
        await open(t);
        await scanned(page, w.shelves.C.barcode);
        const text = await scanned(page, x.barcode);
        await no();
        return /^wrong: Odoo has 0 of Hoe .* in .*Shelf C/.test(text) || text;
    });
    await check("M05", "location, products, location", async () => {
        const x = await w.product("Pot");
        await w.put(x, 5, {at: w.shelves.A.id});
        const t = await w.transfer("int", [[x, 3]]);
        await open(t);
        await scan(page, w.shelves.A.barcode, x.barcode, x.barcode, x.barcode);
        await scanned(page, w.shelves.C.barcode);
        await finish();
        return same(await w.stockOf(x), {"Shelf A": 2, "Shelf C": 3});
    });
    await check("M08", "goods of an owner beside our own", async () => {
        const x = await w.product("Wine");
        const owner = await w.admin.create("res.partner", {name: `Owner ${RUN}`});
        await w.put(x, 3, {owner});
        await w.put(x, 3);
        const t = await w.transfer("out", [[x, 2]], {owner_id: owner});
        await open(t);
        await scan(page, x.barcode);
        await scanned(page, x.barcode);
        await finish();
        return same(await w.stockOf(x), {Stock: 3, [`Stock Owner ${RUN}`]: 1});
    });
    await check("M11", "a return of what was delivered", async () => {
        const x = await w.product("Hat");
        await w.put(x, 2);
        const t = await w.transfer("out", [[x, 2]]);
        await open(t);
        await scan(page, x.barcode);
        await scanned(page, x.barcode);
        await finish();
        await scan(page, "OBTRETU");
        await page.waitForSelector(".o_pan_footer");
        await scan(page, x.barcode);
        await scanned(page, x.barcode);
        await finish();
        return same(await w.stockOf(x), {Stock: 2});
    });
    void said;
};
