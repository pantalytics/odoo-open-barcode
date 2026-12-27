// Copyright 2026 Pantalytics
// License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
// Paper and what goes with it: printing, scrap, signing, instructions, lots, barcodes of products, the app on a phone.
const {BASE, check, open: browser, scan, scanned, said} = require("./lib.cjs");
const {ean, same} = require("./data.cjs");
const {chromium} = require("playwright");

module.exports = async ({w, u, picker, shot, press, finish, open}) => {
    const page = u.page;
    const a = w.admin;
    const question = () => page.locator(".o_pan_panel[role=alertdialog]");
    const choices = async () => {
        await question().waitFor();
        return question().locator(".btn-lg:not([name=no])").allInnerTexts();
    };
    const choose = (label) => question().getByRole("button", {name: label}).click();
    const type = async (qty) => {
        await page.waitForSelector(".o_pan_panel [name=ok]");
        for (const key of String(qty)) {
            await page.click(`.o_pan_panel [data-key="${key}"]`);
        }
        await page.click(".o_pan_panel [name=ok]");
    };
    const says = (text) => page.locator(".o_pan_message", {hasText: text}).waitFor();
    const scraps = (transfer) => a.call("stock.scrap", "search_read", [[["picking_id", "=", transfer.id]], ["scrap_qty", "state"]]);

    // -- printing
    await check("P20", "Print offers what there is, and prints it; labels in the dialog of Odoo", async () => {
        const glue = await w.product("Putty", {tracking: "lot"});
        const t = await w.transfer("in", [[glue, 1]]);
        await open(t);
        await press("menu");
        await press("print");
        const before = await choices();
        await shot("print");
        await scanned(page, "OBTNOOO");
        await scanned(page, glue.barcode);
        await scanned(page, "PUT-1");
        await scanned(page, "OBTPACK");
        await finish();
        await press("print");
        const after = await choices();
        for (const label of ["Delivery Slip", "Package Labels"]) {
            if (!(await question().count())) {
                await press("print");
                await question().waitFor();
            }
            const printed = page.waitForResponse((r) => /\/report\//.test(r.url()), {timeout: 30000});
            await choose(label);
            const {ok, status} = {ok: (await printed).ok(), status: (await printed).status()};
            if (!ok) {
                return `${label}: ${status}`;
            }
            await u.settle(300);
        }
        await press("print");
        await question().waitFor();
        await choose("Lot/SN Labels");
        await u.dialog().waitFor();
        await shot("print-labels");
        await u.dialog().locator(".btn-close").click();
        await scan(page, "OBTSLIP");
        await page.waitForResponse((r) => /\/report\//.test(r.url()), {timeout: 30000});
        return same([before, after], [["Picking Operations", "Delivery Slip", "Product Labels"], ["Picking Operations", "Delivery Slip", "Product Labels", "Lot/SN Labels", "Package Labels"]]);
    });

    // -- scrap
    await check("P21", "Scrap on a delivery: where, how many, yes; the customer gets the others", async () => {
        const plate = await w.product("Mirror");
        await w.put(plate, 5, {at: w.shelves.A.id});
        await w.put(plate, 5, {at: w.shelves.B.id});
        const t = await w.transfer("out", [[plate, 4]]);
        await open(t);
        await press("menu");
        await press("scrap");
        await says("Scan the product to scrap");
        await scanned(page, plate.barcode);
        const places = await choices();
        await shot("scrap-where");
        await question().locator(".btn-lg").nth(0).click();
        await shot("scrap-qty");
        await type(3);
        await question().waitFor();
        const text = await page.locator(".o_pan_panel h2").innerText();
        await choose("Scrap");
        await says("Scrapped");
        await u.settle(500);
        const stock = await w.stockOf(plate);
        // What is left on A and more from B, as Odoo reserved it again.
        await scanned(page, "OBTVALI");
        await question().waitFor();
        await page.click(".o_pan_panel .btn-primary");
        await page.waitForSelector("button[name=home]");
        const after = await page.locator("button[name=scrap]").count();
        return same(
            [places.length, text, stock, await w.stockOf(plate), after, (await scraps(t)).map((one) => [one.scrap_qty, one.state])],
            [2, `Scrap ${plate.name}: 3 Units?`, {"Shelf A": 2, "Shelf B": 5}, {"Shelf B": 3}, 0, [[3, "done"]]]
        );
    });
    await check("P22", "Scrap after a receipt, by the sheet: from where it went, never more than there is", async () => {
        const vase = await w.product("Vase");
        const t = await w.transfer("in", [[vase, 5]]);
        await open(t);
        const early = await scanned(page, "OBTSCRA");
        await scanned(page, vase.barcode);
        await page.click(".o_pan_current button");
        await type(5);
        await finish();
        await scan(page, "OBTSCRA");
        await says("Scan the product to scrap");
        await shot("scrap-after");
        await page.click("button[name=scrap_current]");
        await type(9);
        await says("only 5 Units");
        const back = await page.locator("button[name=home]").count();
        await press("scrap");
        await says("Scan the product to scrap");
        // The label is broken too: typed.
        await press("type");
        await page.locator(".o_pan_field").first().fill(vase.barcode);
        await page.locator(".o_pan_panel [name=ok]").click();
        await type(2);
        await question().waitFor();
        await choose("Scrap");
        await page.waitForSelector("button[name=home]");
        await u.settle(500);
        return same([/^wrong/.test(early), back, await w.total(vase), (await scraps(t)).length, await w.state(t)], [true, 1, 3, 1, "done"]);
    });

    // -- signature
    await check("P23", "Sign a delivery on the phone: with the setting of Odoo only, and once", async () => {
        const desk = await w.product("Desk");
        await w.put(desk, 9);
        const [t, other] = [await w.transfer("out", [[desk, 1]]), await w.transfer("out", [[desk, 1]])];
        await open(t);
        await press("menu");
        const without = await page.locator("button[name=sign]").count();
        await a.call("res.config.settings", "execute", [[await a.create("res.config.settings", {group_stock_sign_delivery: true})]]);
        const draw = async () => {
            const canvas = u.dialog().locator("canvas");
            await canvas.waitFor();
            const box = await canvas.boundingBox();
            await page.mouse.move(box.x + 30, box.y + 30);
            await page.mouse.down();
            for (let i = 1; i < 12; i++) {
                await page.mouse.move(box.x + 30 + i * 15, box.y + 30 + (i % 2) * 40);
            }
            await page.mouse.up();
        };
        await open(t);
        await scanned(page, desk.barcode);
        await finish();
        await press("sign");
        await draw();
        await shot("sign");
        await u.dialog().locator(".btn-primary").click();
        await says("is signed");
        const left = await page.locator("button[name=sign]").count();
        // Before Validate, by the sheet.
        await open(other);
        await scan(page, "OBTSIGN");
        await draw();
        await u.dialog().locator(".btn-primary").click();
        await says("is signed");
        const signed = await a.call("stock.picking", "read", [[t.id, other.id], ["is_signed"]]);
        const files = await a.count("ir.attachment", [["res_model", "=", "stock.picking"], ["res_id", "in", [t.id, other.id]], ["name", "like", "signed"]]);
        await a.call("res.config.settings", "execute", [[await a.create("res.config.settings", {group_stock_sign_delivery: false})]]);
        return same([without, left, signed.map((one) => one.is_signed), files], [0, 0, [true, true], 2]);
    });

    // -- what there is to read
    await check("P24", "the note and what a product says are on the screen, not in the way", async () => {
        const lamp = await w.product("Lamp", {description_pickingin: "Check the glass. Put it in the crate with the blue lid, upright, and never more than four on each other."});
        const t = await w.transfer("in", [[lamp, 1]], {note: "<p>Call the office when the truck is here, and <b>count the pallets</b> before the driver leaves the yard.</p>"});
        await open(t);
        const note = page.locator(".o_pan_notes");
        const closed = (await note.boundingBox()).height;
        await shot("notes");
        await note.click();
        const text = await note.innerText();
        const wide = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
        await shot("notes-open");
        await note.click();
        const row = await page.locator(".o_pan_row").innerText();
        await scanned(page, lamp.barcode);
        const now = await page.locator(".o_pan_current .o_pan_text").innerText();
        await finish();
        return same([closed <= 60, /count the pallets/.test(text), wide, /Check the glass/.test(row), /four on each other/.test(now)], [true, true, true, true, true]);
    });
    await check("P25", "a lot: its date, its properties, changed on the spot, and its label", async () => {
        const dated = (await a.count("ir.module.module", [["name", "=", "product_expiry"], ["state", "=", "installed"]])) > 0;
        const milk = await w.product("Milk", {tracking: "lot", ...(dated ? {use_expiration_date: true} : {}), lot_properties_definition: [{name: "grade", string: "Grade", type: "char"}]});
        const lot = await a.create("stock.lot", {product_id: milk.id, name: `MILK-${milk.id}`, ...(dated ? {expiration_date: "2020-01-31 12:00:00"} : {})});
        await w.put(milk, 4, {lot});
        await u.go("odoo/barcode");
        await scanned(page, `MILK-${milk.id}`);
        const card = page.locator(".o_pan_lot");
        await card.waitFor();
        const old = await card.innerText();
        await card.locator("[name=edit_lot]").click();
        await u.dialog().locator(".o_field_properties input").first().fill("First");
        await shot("lot-properties");
        await u.dialog().locator(".o_form_button_save").click();
        await card.getByText("First").waitFor();
        await shot("lot");
        const printed = page.waitForResponse((r) => /\/report\//.test(r.url()), {timeout: 30000});
        await card.locator("[name=print_lot]").click();
        const label = (await printed).ok();
        const t = await w.transfer("out", [[milk, 1]]);
        await open(t);
        await scanned(page, `MILK-${milk.id}`);
        if (await question().count()) {
            await scan(page, "OBTYESS");
            await question().waitFor({state: "detached"});
        }
        const red = await page.locator(".o_pan_row .text-danger.fw-bold").count();
        await shot("lot-expired");
        return same([/Grade/.test(old), /Expired on/.test(old), label, red], [true, dated, true, dated ? 1 : 0]);
    });

    // -- who does it
    await check("P26", "the first who scans is the responsible, not who only looks", async () => {
        const rope = await w.product("Rope");
        await w.put(rope, 2);
        const t = await w.transfer("int", [[rope, 2]], {user_id: false}); // demo data puts the others in a batch
        await open(t);
        await u.settle(300);
        const looked = await a.get("stock.picking", t.id, "user_id");
        await scanned(page, rope.barcode);
        await u.settle(500);
        const [, name] = await a.get("stock.picking", t.id, "user_id");
        return same([looked, /^picker/.test(name)], [false, true]);
    });

    // -- the office
    await check("P28", "Install App: the browser can install it, and the app starts at Barcode and stays there", async () => {
        await u.go("odoo/barcode");
        const [install] = await Promise.all([page.context().waitForEvent("page"), press("install")]);
        await install.waitForLoadState("networkidle");
        const client = await install.context().newCDPSession(install);
        const {installabilityErrors} = await client.send("Page.getInstallabilityErrors");
        const manifest = await install.evaluate(async () => (await fetch(document.querySelector("link[rel=manifest]").href)).json());
        await install.close();
        // A window without a browser around it, as an installed app has.
        const context = await chromium.launchPersistentContext("", {channel: "chromium", viewport: null, args: [`--app=${BASE}/web/login?redirect=${manifest.start_url}`]});
        try {
            const app = context.pages()[0];
            await app.fill("#login", picker.login);
            await app.fill("#password", picker.login);
            await app.click("button[type=submit]");
            await app.waitForSelector(".o_pan_barcode .o_pan_card");
            const again = await app.locator("button[name=install]").count();
            await scan(app, `${w.code}IN`);
            await app.waitForSelector(".o_pan_footer");
            await app.reload();
            await app.waitForSelector(".o_pan_footer");
            return same([installabilityErrors, manifest.name, again, new URL(app.url()).pathname], [[], "Open Barcode", 0, "/scoped_app/barcode"]);
        } finally {
            await context.close();
        }
    });
    await check("P27", "Settings: barcodes of products in a list, typed one after the other", async () => {
        const [one, two] = [await w.product("Alpha", {barcode: false}), await w.product("Beta", {barcode: false})];
        const office = await browser("admin");
        await office.go("odoo/settings");
        await office.page.locator(".settings_tab .tab", {hasText: "Inventory"}).click();
        await office.page.getByRole("button", {name: "Configure Product Barcodes"}).click();
        await office.page.locator(".o_searchview_input").fill(one.name.split(" ")[1]);
        await office.page.keyboard.press("Enter");
        const codes = [ean(), ean()];
        for (const [product, code] of [[one, codes[0]], [two, codes[1]]]) {
            await office.page.locator(".o_data_row", {hasText: product.name}).locator("[name=barcode]").click();
            await office.page.locator(".o_selected_row [name=barcode] input").fill(code);
            await office.page.locator(".o_list_button_save").first().click();
            await office.page.locator(".o_selected_row").waitFor({state: "detached"});
        }
        await office.close();
        const got = await a.call("product.product", "read", [[one.id, two.id], ["barcode"]]);
        return same(got.map((product) => product.barcode), codes);
    });
};
