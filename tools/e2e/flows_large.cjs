// Copyright 2026 Pantalytics
// License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
// A receipt of 300 lines: the time from the last key of a scan to the screen, and what is booked after.
const {RUN, check, scan} = require("./lib.cjs");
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
};
