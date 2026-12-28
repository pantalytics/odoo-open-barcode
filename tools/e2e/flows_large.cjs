// Copyright 2026 Pantalytics
// License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
// A receipt of 300 lines: the time from the last key of a scan to the screen, and what is booked after.
const {RUN, check, scan, scanned} = require("./lib.cjs");
const {same, ean} = require("./data.cjs");
const LINES = 300;

module.exports = async ({w, u, shot, finish, open}) => {
    const {page} = u;
    await check("N10", `${LINES} lines: under 100 ms per scan, also on a processor 4 times slower`, async () => {
        const codes = Array.from({length: LINES}, () => ean());
        const vals = codes.map((barcode, at) => ({name: `Part ${at} ${RUN}`, is_storable: true, barcode}));
        const ids = await w.admin.call("product.product", "create", [vals]);
        const products = ids.map((id, at) => ({id, barcode: codes[at]}));
        const t = await w.transfer("in", products.map((product) => [product, 2]));
        const opened = Date.now();
        await open(t);
        const load = Date.now() - opened;
        const slow = await u.context.newCDPSession(page);
        await slow.send("Emulation.setCPUThrottlingRate", {rate: 4});
        await page.evaluate(() => {
            window.took = [];
            let at = 0;
            document.addEventListener("keydown", (ev) => ev.key === "Enter" && (at = performance.now()), true);
            const line = document.querySelector(".o_pan_message");
            new MutationObserver(() => {
                if (at) {
                    const began = at;
                    at = 0;
                    // After the next frame: what the eye sees.
                    requestAnimationFrame(() => setTimeout(() => window.took.push(performance.now() - began)));
                }
            }).observe(line, {attributes: true, attributeFilter: ["data-count"]});
        });
        for (const product of products.slice(0, 60)) {
            await scan(page, product.barcode);
            await page.waitForTimeout(60);
        }
        await page.waitForTimeout(500);
        const took = (await page.evaluate(() => window.took)).sort((a, b) => a - b);
        await slow.send("Emulation.setCPUThrottlingRate", {rate: 1});
        const [median, worst] = [took[Math.floor(took.length / 2)], took.at(-1)].map(Math.round);
        // The rest at the speed of the keyboard, everything twice.
        for (const product of [...products.slice(60), ...products]) {
            await scan(page, product.barcode);
        }
        await shot("large");
        const began = Date.now();
        await finish();
        const validate = Date.now() - began;
        const groups = await w.admin.call("stock.quant", "search_read", [[["product_id", "in", ids], ["location_id", "=", w.stock]], ["quantity"]]);
        console.log(`     opens in ${load} ms, ${took.length} scans: median ${median} ms, slowest ${worst} ms; validates in ${validate} ms`);
        const right = same([groups.length, groups.every((quant) => quant.quantity === 2)], [LINES, true]);
        return right === true ? median < 100 || `median ${median} ms` : right;
    });
    await check("N15", `200 serial numbers in one code on ${LINES} lines: seen in a second, also on a processor 4 times slower`, async () => {
        const vals = Array.from({length: LINES - 1}, (_, at) => ({name: `Piece ${at} ${RUN}`, is_storable: true, barcode: ean()}));
        const ids = await w.admin.call("product.product", "create", [vals]);
        const drill = await w.product("Drill", {tracking: "serial"});
        const t = await w.transfer("in", [...ids.map((id) => [{id}, 1]), [drill, 200]]);
        const names = Array.from({length: 200}, (_, at) => `${RUN}-${at}`);
        // The keys come from the test and can stop for half a second: Odoo's reader has to wait for them.
        const pause = (ms) => w.admin.call("ir.config_parameter", "set_param", ["barcode.max_time_between_keys_in_ms", ms]);
        await pause("2000");
        await open(t);
        await pause("150");
        const slow = await u.context.newCDPSession(page);
        await slow.send("Emulation.setCPUThrottlingRate", {rate: 4});
        // From the last key, as the worker waits: the question to the server is in it.
        await page.evaluate(() => {
            const line = document.querySelector(".o_pan_message");
            document.addEventListener("keydown", (ev) => ev.key === "Enter" && (window.began = performance.now()), true);
            new MutationObserver(() => requestAnimationFrame(() => setTimeout(() => (window.seen ||= performance.now() - window.began)))).observe(line, {attributes: true, attributeFilter: ["data-count"]});
        });
        const text = await scanned(page, [drill.barcode, ...names].join(","));
        const seen = Math.round(await page.evaluate(() => window.seen));
        // The next scan does not wait for it.
        const next = await scanned(page, vals[0].barcode);
        await slow.send("Emulation.setCPUThrottlingRate", {rate: 1});
        await u.settle(500);
        await page.waitForFunction(() => !Object.keys(localStorage).some((key) => key.startsWith("pan_barcode.scan|")), null, {timeout: 60000});
        const lines = await w.booked(t);
        await scanned(page, "OBTUNDO");
        await scanned(page, "OBTUNDO");
        await page.waitForFunction(() => !Object.keys(localStorage).some((key) => key.startsWith("pan_barcode.scan|")), null, {timeout: 60000});
        const undone = await w.booked(t);
        console.log(`     200 numbers seen after ${seen} ms`);
        const right = same([text, next.startsWith(`Piece 0 ${RUN}: 1 / 1`), lines, undone], [`${drill.name}: 200 / 200 Units`, true, {[ids[0]]: 1, ...Object.fromEntries(names.map((name) => [`${drill.id} ${name}`, 1]))}, {}]);
        return right === true ? seen < 1000 || `${seen} ms` : right;
    });
};
