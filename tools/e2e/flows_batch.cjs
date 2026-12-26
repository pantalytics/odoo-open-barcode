// Copyright 2026 Pantalytics
// License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
// Several deliveries in one round. Needs pan_barcode_batch.
const {check, scan, scanned} = require("./lib.cjs");
const {same} = require("./data.cjs");

module.exports = async ({w, u, shot, press, open}) => {
    const {page} = u;
    const a = w.admin;
    const batch = async (...transfers) => {
        const id = await a.create("stock.picking.batch", {picking_type_id: w.out, picking_ids: [[6, 0, transfers.map((t) => t.id)]]});
        await a.call("stock.picking.batch", "action_confirm", [[id]]);
        return {id, name: await a.get("stock.picking.batch", id, "name"), path: `odoo/barcode?screen=stock.picking.batch-${id}`};
    };
    const short = (transfer) => transfer.name.split("/").at(-1);

    await check("M09", "three deliveries: each piece says for which, Validate does them all", async () => {
        const [x, y] = [await w.product("Red"), await w.product("Blue")];
        await w.put(x, 20, {at: w.shelves.A.id});
        await w.put(y, 20, {at: w.shelves.B.id});
        const t = [await w.transfer("out", [[x, 2]]), await w.transfer("out", [[x, 1], [y, 1]]), await w.transfer("out", [[y, 2]])];
        const b = await batch(...t);
        await u.go("odoo/barcode");
        await scan(page, b.name);
        await page.waitForSelector(".o_pan_footer");
        const texts = [];
        for (const code of [x, x, x, y, y, y].map((product) => product.barcode)) {
            texts.push((await scanned(page, code)).split(" · ")[0].split("/").at(-1));
        }
        await shot("batch");
        await press("validate");
        await page.waitForSelector("button[name=home]");
        const states = await Promise.all(t.map((one) => w.state(one)));
        const done = await a.get("stock.picking.batch", b.id, "state");
        return same([texts, states, done, await w.stockOf(x), await w.stockOf(y)], [[t[0], t[0], t[1], t[1], t[2], t[2]].map(short), ["done", "done", "done"], "done", {"Shelf A": 17}, {"Shelf B": 17}]);
    });
    await check("M10", "a product no transfer asks for: refused; one too many asked", async () => {
        const [x, y] = [await w.product("Green"), await w.product("Grey")];
        await w.put(x, 20);
        const b = await batch(await w.transfer("out", [[x, 1]]), await w.transfer("out", [[x, 1]]));
        await open(b);
        const text = await scanned(page, y.barcode);
        await scanned(page, x.barcode);
        await scanned(page, x.barcode);
        const over = await scanned(page, x.barcode);
        await page.click(".o_pan_panel button[name=no]");
        return same([text, over], [`wrong: ${y.name} is not on this batch.`, `wrong: ${x.name}: only 2 Units asked.`]);
    });
    await check("M12", "one delivery not scanned: said before, stays open outside the batch", async () => {
        const [x, y] = [await w.product("Gold"), await w.product("Lead")];
        await w.put(x, 5);
        await w.put(y, 5);
        const t = [await w.transfer("out", [[x, 2]]), await w.transfer("out", [[y, 2]])];
        const b = await batch(...t);
        await open(b);
        await scanned(page, x.barcode);
        await press("validate");
        await page.waitForSelector(".o_pan_panel");
        const text = await page.locator(".o_pan_panel").innerText();
        await page.click(".o_pan_panel .btn-primary");
        await page.waitForSelector("button[name=home]");
        return same([/Lead.*2 Units/.test(text), await w.state(t[0]), await w.backorders(t[0]), await w.state(t[1]), await w.total(x), await w.total(y)], [true, "done", 1, "assigned", 4, 5]);
    });
    await check("M13", "packages: one for each delivery", async () => {
        const x = await w.product("Onyx");
        await w.put(x, 5);
        const b = await batch(await w.transfer("out", [[x, 1]]), await w.transfer("out", [[x, 1]]));
        await open(b);
        await scan(page, x.barcode);
        await scanned(page, x.barcode);
        await press("pack");
        await u.settle(600);
        await press("validate");
        await page.waitForSelector("button[name=home]");
        const quants = await a.call("stock.quant", "search_read", [[["product_id", "=", x.id], ["location_id", "=", w.customers]], ["package_id"]]);
        return same([quants.length, new Set(quants.map((quant) => quant.package_id && quant.package_id[0])).size], [2, 2]);
    });
};
