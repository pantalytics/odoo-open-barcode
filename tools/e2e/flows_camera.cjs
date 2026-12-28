// Copyright 2026 Pantalytics
// License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
// The camera, with a film of a label in Chromium's pretended camera; and the sheet with commands.
const fs = require("fs");
const os = require("os");
const path = require("path");
const {chromium} = require("playwright");
const {BASE, check, said, scanned} = require("./lib.cjs");
const {same} = require("./data.cjs");
const [WIDTH, HEIGHT] = [640, 480];

// A Y4M film of one still: the label as Odoo prints it.
async function film(page, code) {
    const grey = await page.evaluate(async ([barcode, width, height]) => {
        const image = new Image();
        image.src = `/report/barcode/?barcode_type=EAN13&value=${barcode}&width=440&height=200`;
        await image.decode();
        const context = Object.assign(document.createElement("canvas"), {width, height}).getContext("2d");
        context.fillStyle = "white";
        context.fillRect(0, 0, width, height);
        context.drawImage(image, 100, 140, 440, 200);
        const {data} = context.getImageData(0, 0, width, height);
        return Array.from({length: width * height}, (_, at) => data[at * 4]);
    }, [code, WIDTH, HEIGHT]);
    const frame = Buffer.concat([Buffer.from("FRAME\n"), Buffer.from(grey), Buffer.alloc((WIDTH * HEIGHT) / 2, 128)]);
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "label-")), "label.y4m");
    fs.writeFileSync(file, Buffer.concat([Buffer.from(`YUV4MPEG2 W${WIDTH} H${HEIGHT} F10:1 Ip A1:1 C420\n`), ...Array(10).fill(frame)]));
    return file;
}

async function phone(picker, base, args, permissions) {
    const browser = await chromium.launch({args});
    const context = await browser.newContext({viewport: {width: 390, height: 844}, permissions});
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    await page.goto(`${base}/web/login`);
    await page.fill("#login", picker.login);
    await page.fill("#password", picker.login);
    await page.click("button[type=submit]");
    await page.waitForURL((url) => !url.pathname.startsWith("/web/login"));
    return {browser, page};
}

module.exports = async ({w, u, picker, press, open}) => {
    await check("X07", "the camera reads a label", async () => {
        const x = await w.product("Lens");
        const t = await w.transfer("in", [[x, 5]]);
        const file = await film(u.page, x.barcode);
        const {browser, page} = await phone(
            picker, BASE,
            ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-video-capture=${file}`],
            ["camera"]
        );
        try {
            await page.goto(`${BASE}/${t.path}`);
            await page.click("button[aria-label=Camera]");
            await page.waitForFunction(() => /Lens/.test(document.querySelector(".o_pan_message")?.innerText || ""));
            const text = await said(page);
            if (process.env.SHOTS) {
                await page.screenshot({path: `${process.env.SHOTS}/camera-390.png`});
            }
            // The label stays in view: still one scan.
            await page.waitForTimeout(3000);
            return same([/1 \/ 5/.test(text), await w.booked(t)], [true, {[x.id]: 1}]);
        } finally {
            await browser.close();
            fs.rmSync(path.dirname(file), {recursive: true});
        }
    });
    await check("X07b", "without https the screen says why", async () => {
        const port = new URL(BASE).port;
        const {browser, page} = await phone(picker, `http://warehouse.test:${port}`, ["--host-resolver-rules=MAP warehouse.test 127.0.0.1"], []);
        try {
            await page.goto(`http://warehouse.test:${port}/odoo/barcode`);
            await page.click("button[aria-label=Camera]");
            await page.waitForFunction(() => /https/.test(document.querySelector(".o_pan_message")?.innerText || ""));
            return same(await said(page), "wrong: The camera needs a secure connection (https).");
        } finally {
            await browser.close();
        }
    });
    await check("S03", "the sheet is a PDF, commands and operation types, and its codes work", async () => {
        const res = await w.admin.fetch(`/report/pdf/pan_barcode.command_sheet/1`);
        const pdf = Buffer.from(await res.arrayBuffer());
        if (process.env.SHOTS) {
            fs.writeFileSync(`${process.env.SHOTS}/commands.pdf`, pdf);
        }
        const x = await w.product("Sheet");
        await open(await w.transfer("in", [[x, 2]]));
        await scanned(u.page, x.barcode);
        const undone = await scanned(u.page, "OBTUNDO");
        const pages = (pdf.toString("latin1").match(/\/Type \/Page\b/g) || []).length;
        return same([pdf.subarray(0, 5).toString(), pages > 1, /wrong/.test(undone)], ["%PDF-", true, false]);
    });
};
