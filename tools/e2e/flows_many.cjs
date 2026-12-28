// Copyright 2026 Pantalytics
// License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
// One code with several in it, and reserved lots that are not told. What is in stock is read back per number.
const {BASE, RUN, check, scan, scanned} = require("./lib.cjs");
const {same} = require("./data.cjs");
const SAVE = "**/pan.barcode/save";

module.exports = async ({w, u, shot, press, yes, open, finish}) => {
    const {page} = u;
    const a = w.admin;
    const names = (letter, count) => Array.from({length: count}, (_, at) => `${letter}${at}-${RUN}`);
    const sent = () => page.waitForFunction(() => !Object.keys(localStorage).some((key) => key.startsWith("pan_barcode.scan|")), null, {timeout: 30000});
    const each = (list, qty = 1) => Object.fromEntries(list.map((name) => [name, qty]));

    await check("Q01", "a product and 20 new serial numbers: once, offline too; undone in one go", async () => {
        const drill = await w.product("Drill", {tracking: "serial"});
        const t = await w.transfer("in", [[drill, 20]]);
        const list = names("Q", 20);
        await open(t);
        await page.route(SAVE, (route) => route.abort("connectionreset"));
        const text = await scanned(page, [drill.barcode, ...list].join(","));
        await shot("many");
        const none = await w.booked(t);
        await page.unroute(SAVE);
        await page.reload();
        await page.waitForSelector(".o_pan_footer");
        await sent();
        const booked = await w.booked(t);
        const undo = await scanned(page, "OBTUNDO");
        await sent();
        const undone = await w.booked(t);
        u.errors.splice(0); // the network was away
        await scanned(page, [drill.barcode, ...list].join(","));
        await sent();
        await finish();
        const stock = await w.stockOf(drill);
        return same([text, none, booked, undo, undone, stock], [`${drill.name}: 20 / 20 Units`, {}, each(list.map((name) => `${drill.id} ${name}`)), `Undone: 20 × ${drill.name}`, {}, each(list.map((name) => `Stock ${name}`))]);
    });
    await check("Q02", "one of them is wrong: which one, and nothing of the code counts", async () => {
        const drill = await w.product("Saw", {tracking: "serial"});
        const t = await w.transfer("in", [[drill, 5]]);
        const [x, y, z] = names("R", 3);
        await open(t);
        await scanned(page, drill.barcode);
        await scanned(page, x);
        const text = await scanned(page, [drill.barcode, y, x, z].join(","));
        await shot("many-wrong");
        await sent();
        return same([text, await w.booked(t)], [`wrong: ${x} was already scanned. Nothing of this barcode was counted.`, {[`${drill.id} ${x}`]: 1}]);
    });
    await check("Q03", "delivering: serial numbers from two shelves in one code", async () => {
        const drill = await w.product("Pump", {tracking: "serial"});
        const list = names("S", 4);
        const ids = [];
        for (const [at, name] of list.entries()) {
            ids.push(await w.lot(drill, name));
            await w.put(drill, 1, {lot: ids[at], at: at % 2 ? w.shelves.B.id : w.shelves.A.id});
        }
        const t = await w.transfer("out", [[drill, 3]]);
        await open(t);
        await scanned(page, list.slice(0, 3).join(","));
        await finish();
        return same(await w.stockOf(drill), {[`Shelf B ${list[3]}`]: 1});
    });
    await check("Q04", "a count: what is new is asked once, and it is what is in stock after", async () => {
        const drill = await w.product("Lamp", {tracking: "serial"});
        const list = names("T", 3);
        const shelf = await a.create("stock.location", {name: "Shelf Q", location_id: w.stock, barcode: `${w.code}-Q`});
        await w.put(drill, 1, {lot: await w.lot(drill, list[0]), at: shelf});
        await u.go(`odoo/barcode?screen=stock.location-${shelf}`);
        await page.waitForSelector(".o_pan_footer");
        await scanned(page, [drill.barcode, ...list].join(","));
        await yes();
        await sent();
        await press("validate");
        await page.waitForSelector("button[name=home]");
        return same(await w.stockOf(drill), each(list.map((name) => `Shelf Q ${name}`)));
    });
    await check("Q05", "the printed code of a transfer's lots, scanned on the next receipt", async () => {
        const [drill, glue] = [await w.product("Printed", {tracking: "serial"}), await w.product("Paste", {tracking: "lot"})];
        const list = names("U", 3);
        const t = await w.transfer("in", [[drill, 3], [glue, 1]]);
        await open(t);
        await scanned(page, [drill.barcode, ...list, glue.barcode, `V-${RUN}`].join(","));
        await sent();
        await finish();
        const response = await page.request.get(`${BASE}/report/html/pan_barcode.report_transfer_lots/${t.id}`);
        const html = await response.text();
        // The picture is asked by its text.
        const codes = [...html.matchAll(/alt="Barcode ([^"]+)"/g)].map((match) => match[1]);
        const next = await w.transfer("out", [[drill, 3], [glue, 1]]);
        await open(next);
        for (const code of codes) {
            await scanned(page, code);
        }
        await finish();
        return same([codes.length, await w.total(drill), await w.total(glue)], [2, 0, 0]);
    });
    await check("H10", "Hide Reserved Lots: not on the screen; another lot is taken without a question", async () => {
        const glue = await w.product("Hidden", {tracking: "lot"});
        const [one, two] = names("W", 2);
        const ids = [await w.lot(glue, one), await w.lot(glue, two)];
        await w.put(glue, 5, {lot: ids[0], at: w.shelves.A.id});
        await w.put(glue, 5, {lot: ids[1], at: w.shelves.A.id});
        await a.call("stock.picking.type", "write", [[w.out], {pan_barcode_hide_lots: true}]);
        try {
            const t = await w.transfer("out", [[glue, 5]]);
            const [line] = await a.call("stock.move.line", "search_read", [[["picking_id", "=", t.id]], ["lot_id"]]);
            const reserved = line.lot_id[1];
            const free = reserved === one ? two : one;
            await open(t);
            const before = await page.locator(".o_pan_barcode").innerText();
            await scanned(page, glue.barcode);
            const text = await scanned(page, free);
            await shot("hidden-lots");
            const after = await page.locator(".o_pan_barcode").innerText();
            await sent();
            return same([before.includes(reserved), after.includes(reserved), after.includes(free), text.startsWith("wrong"), await page.locator(".o_pan_panel").count(), await w.booked(t)], [false, false, true, false, 0, {[`${glue.id} ${free}`]: 1}]);
        } finally {
            await a.call("stock.picking.type", "write", [[w.out], {pan_barcode_hide_lots: false}]);
        }
    });
    await check("H11", "on the list of an operation type: a product, package or transfer finds what waits with it", async () => {
        // Odoo batches deliveries of a new warehouse by itself: then the batch is in the list too.
        await a.call("stock.picking.type", "write", [[w.out], {auto_batch: false}]);
        const [x, y] = [await w.product("Filter"), await w.product("Sieve")];
        await w.put(x, 5);
        const pack = await a.create("stock.package", {name: `PACK-F${RUN}`});
        await w.put(y, 1, {pack});
        const [one, two, three] = [await w.transfer("out", [[x, 1]]), await w.transfer("out", [[x, 1]]), await w.transfer("out", [[y, 1]])];
        const list = async (code, wait) => {
            await page.goto("about:blank");
            await u.go(`odoo/barcode?screen=type-${w.out}`);
            await page.getByText(one.name).first().waitFor();
            await scan(page, code);
            await page.waitForSelector(wait);
            return page.locator(".o_pan_barcode").innerText();
        };
        const both = await list(x.barcode, "h2");
        await shot("filter");
        const package_ = await list(`PACK-F${RUN}`, ".o_pan_footer");
        const transfer = await list(two.name, ".o_pan_footer");
        return same([both.includes(one.name), both.includes(two.name), both.includes(three.name), package_.includes(three.name), transfer.includes(two.name)], [true, true, false, true, true]);
    });
};
