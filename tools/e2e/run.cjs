// Copyright 2026 Pantalytics
// License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
// The app in a real browser with a scanner that types. Makes a warehouse of its own; needs admin/admin on a
// database that may be written to. Numbers are those of docs/SCENARIOS.md.
//   BASE=http://127.0.0.1:8069 DB=barcode node tools/e2e/run.cjs [transfer] [paper] [count] [trouble] [large] [batch] [many] [mrp] [camera] [hand] [trust] [floor] [random]
// random: N=25 documents, SEED=7: which ones, MODES="mrp out": only those kinds.
// SHOTS=folder: also screenshots, at 390 and 1280 wide.
const {check, done, open: browser, quit, said} = require("./lib.cjs");
const {Warehouse} = require("./data.cjs");
const PARTS = ["transfer", "paper", "count", "trouble", "large", "batch", "many", "mrp", "floor", "camera", "hand", "trust", "random"];

(async () => {
    const parts = process.argv.slice(2).length ? process.argv.slice(2) : PARTS;
    const w = await new Warehouse().setup();
    const picker = await w.person("picker");
    const u = await browser(picker.login, {phone: true});
    const {page} = u;
    const kit = {
        w,
        u,
        picker,
        press: (name) => page.click(`.o_pan_barcode button[name=${name}]`),
        yes: () => page.click(".o_pan_panel button[name=yes]"),
        no: () => page.click(".o_pan_panel button[name=no]"),
        async open(transfer) {
            await page.goto("about:blank");
            await u.go(transfer.path);
            await page.waitForSelector(".o_pan_footer");
        },
        async finish() {
            await page.click(".o_pan_footer button[name=validate]");
            await page.waitForSelector("button[name=home]", {timeout: 60000}).catch(async () => {
                const panel = page.locator(".o_pan_panel, .modal-dialog, .o_pan_problems");
                const text = (await panel.count()) ? await panel.first().innerText() : "";
                throw new Error(`not done: ${await said(page)} ${text}`.replaceAll("\n", " "));
            });
        },
        async shot(name, page = u.page) {
            if (process.env.SHOTS) {
                await page.screenshot({path: `${process.env.SHOTS}/${name}-390.png`});
                await page.setViewportSize({width: 1280, height: 800});
                await page.waitForTimeout(150);
                await page.screenshot({path: `${process.env.SHOTS}/${name}-1280.png`});
                await page.setViewportSize({width: 390, height: 844});
            }
        },
    };
    for (const part of parts) {
        await require(`./flows_${part}.cjs`)(kit);
        await check(`${part}`, "no error in the browser", () => u.errors.splice(0).join(" | ") || true);
    }
    await quit();
    done();
})().catch(async (error) => {
    console.error(error);
    await quit();
    process.exit(1);
});
