// Copyright 2026 Pantalytics
// License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
// Look Up Barcode on a product, in a real browser with a scanner that types. Needs admin/admin on a database with
// lookup_fake installed (tools/e2e/lookup_lab.sh): both services on this machine, nothing goes outside.
//   BASE=http://127.0.0.1:8069 DB=lookup node tools/e2e/lookup.cjs
// SHOTS=folder: also screenshots, at 390 and 1440 wide.
const {Session, check, done, open, quit, scan, RUN} = require("./lib.cjs");
const SHOE = "886736874135";
const SPREAD = "3017620422003";
const BOOK = "9780141439518";
const DRINK = "5449000000996";

(async () => {
    const admin = await new Session().login("admin");
    const fake = await admin.call("ir.module.module", "search_count", [[["name", "=", "lookup_fake"], ["state", "=", "installed"]]]);
    if (!fake) {
        throw new Error("lookup_fake is not installed: this would ask the real services.");
    }
    const set = async (values) => {
        const id = await admin.create("res.config.settings", values);
        await admin.call("res.config.settings", "execute", [[id]]);
    };
    await set({pan_barcodelookup_key: "fake-key-of-the-tests", pan_open_food_facts: true});
    // From an earlier run.
    const old = await admin.call("product.template", "search", [[["barcode", "in", [SHOE, SPREAD, BOOK, DRINK]]]]);
    await admin.call("product.template", "write", [old, {barcode: false}]);
    // A company in euros. The book has a price in dollars only.
    const euro = await admin.ref("base.EUR");
    await admin.call("res.currency", "write", [[euro], {active: true}]);
    const company = await admin.create("res.company", {name: `Lookup ${RUN}`, currency_id: euro});
    const group = async (name) => [4, await admin.ref(name)];
    const person = async (name, groups) => {
        const login = `${name}-${RUN}`;
        await admin.create("res.users", {name: login, login, password: login, company_id: company, company_ids: [[6, 0, [company]]], group_ids: groups});
        return login;
    };
    const maker = await person("maker", [await group("base.group_user"), await group("product.group_product_manager")]);
    const u = await open(maker);
    const {page} = u;
    const box = ".o_pan_product_lookup";
    const blank = async () => {
        await page.goto("about:blank");
        await u.go("odoo/product.template/new");
        await page.waitForSelector("button[name=pan_lookup]");
    };
    const look = async () => {
        await page.click("button[name=pan_lookup]");
        await page.waitForSelector(`${box} input[name=barcode]`);
        // Focused by itself.
        await page.waitForFunction(() => document.activeElement?.name === "barcode");
    };
    const answered = () => page.waitForSelector(`${box} .o_pan_lookup_row, ${box} .o_pan_lookup_message`);
    const asked = [];
    page.on("request", (r) => r.url().includes("pan_lookup_barcode") && asked.push(r.postData()));
    const outside = [];
    page.on("request", (r) => /barcodelookup|openfoodfacts/.test(new URL(r.url()).host) && outside.push(r.url()));
    const ticked = () => page.$$eval(`${box} .o_pan_lookup_row`, (rows) => rows.filter((row) => row.querySelector("input").checked).map((row) => row.dataset.field));
    const text = () => page.innerText(box);
    const last = async () => (await admin.call("product.template", "search_read", [[], ["name", "barcode", "weight", "list_price", "description", "image_1920", "pan_lookup_source"]], {order: "id desc", limit: 1}))[0];
    const shot = async (name) => {
        for (const width of process.env.SHOTS ? [390, 1440] : []) {
            await page.setViewportSize({width, height: width === 390 ? 844 : 900});
            await page.waitForTimeout(300);
            await page.screenshot({path: `${process.env.SHOTS}/${name}-${width}.png`});
        }
    };
    const save = async () => {
        await page.click(".o_form_button_save");
        await page.waitForSelector(".o_form_saved, .o_form_status_indicator_buttons.invisible", {state: "attached"});
        await u.settle();
    };

    await check("Q01", "scan on a new product, see what was found, take it, save", async () => {
        await blank();
        await shot("lookup-button");
        await look();
        await scan(page, SHOE);
        await answered();
        await shot("lookup-found");
        const fields = (await ticked()).join();
        if (fields !== "image_1920,name,barcode,description,weight,volume") {
            return `ticked: ${fields}`;
        }
        const price = page.locator(`${box} [data-field=list_price]`);
        if (!/39.95 EUR/.test(await price.innerText()) || (await price.locator("input").isDisabled())) {
            return `price: ${await price.innerText()}`;
        }
        const count = await admin.count("product.template", []);
        await page.click(".modal button[name=apply]");
        await page.waitForSelector(box, {state: "detached"});
        if ((await admin.count("product.template", [])) !== count) {
            return "a product before Save";
        }
        await shot("lookup-applied");
        await save();
        const made = await last();
        const ok = made.name === "Red Running Shoes - Size 10" && made.barcode === SHOE && made.image_1920 && made.weight === 3.18 && made.list_price === 1 && made.pan_lookup_source === "barcodelookup" && /5 year warranty/.test(made.description) && !/script/.test(made.description);
        return ok || {...made, image_1920: Boolean(made.image_1920)};
    });
    await check("Q02", "the barcode is on another product: said, with a link, nothing to take", async () => {
        await blank();
        await look();
        await scan(page, `0${SHOE}`);
        await answered();
        await shot("lookup-exists");
        const said = await text();
        const link = await page.getAttribute(`${box} .o_pan_lookup_message a`, "href");
        return (/Already the barcode of Red Running Shoes/.test(said) && /product.template\/\d+$/.test(link) && (await page.isDisabled(".modal button[name=apply]"))) || said;
    });
    await check("Q03", "a price in another currency is shown and cannot be ticked", async () => {
        await blank();
        await look();
        await scan(page, BOOK);
        await answered();
        const price = page.locator(`${box} [data-field=list_price]`);
        const said = await price.innerText();
        const right = (await price.locator("input").isDisabled()) && !(await price.locator("input").isChecked());
        return (right && /other currency/.test(said) && /9.99 USD/.test(said)) || said;
    });
    await check("Q04", "Open Food Facts is named with its licences; weight without packaging is not ticked", async () => {
        await page.click(".modal button[name=discard]");
        await blank();
        await page.fill("div[name=barcode] input", SPREAD);
        await page.click("button[name=pan_lookup]"); // with a barcode it looks up at once
        await answered();
        await shot("lookup-food");
        const said = await text();
        const right = /Source: Open Food Facts, ODbL, CC BY-SA/.test(said.replace(/\s+/g, " ")) && !(await ticked()).includes("weight");
        return (right && !(await ticked()).includes("barcode")) || said;
    });
    await check("Q05", "what somebody typed stays, unless it is ticked", async () => {
        await page.click(".modal button[name=discard]");
        await blank();
        await page.fill("div[name=name] textarea", "My own name");
        await look();
        await scan(page, SPREAD);
        await answered();
        await shot("lookup-own");
        if ((await ticked()).includes("name")) {
            return "name is ticked";
        }
        await page.click(".modal button[name=apply]");
        await save();
        const made = await last();
        return (made.name === "My own name" && made.barcode === SPREAD && made.pan_lookup_source === "openfoodfacts") || made.name;
    });
    await check("Q06", "nothing found: said, and the barcode can be used", async () => {
        await blank();
        await look();
        await scan(page, "4006381333931");
        await answered();
        await shot("lookup-none");
        const said = await text();
        return (/Nothing found for 4006381333931/.test(said) && (await ticked()).join() === "barcode") || said;
    });
    await check("Q07", "a wrong check digit and a shop's own number: said, nothing found", async () => {
        await page.fill(`${box} input`, "4006381333932");
        await page.press(`${box} input`, "Enter");
        await page.waitForSelector(`${box} [data-state=invalid]`);
        await page.fill(`${box} input`, "2012345678903");
        await page.press(`${box} input`, "Enter");
        await page.waitForSelector(`${box} [data-state=internal]`);
    });
    await check("Q08", "scanned twice, fast: asked once; the next scan replaces the first", async () => {
        await page.click(".modal button[name=discard]");
        await blank();
        await look();
        asked.length = 0;
        await scan(page, DRINK);
        await page.keyboard.press("Enter");
        await page.keyboard.press("Enter");
        await answered();
        const times = asked.length;
        await scan(page, BOOK);
        await page.waitForFunction((box) => document.querySelector(box).innerText.includes("A Book"), box);
        return (times === 1 && asked.length === 2) || `${times} ${asked.length}`;
    });
    await check("Q09", "the key is wrong: said; Open Food Facts still answers", async () => {
        await set({pan_barcodelookup_key: "wrong", pan_open_food_facts: true});
        await page.click(".modal button[name=discard]");
        await blank();
        await look();
        await scan(page, DRINK);
        await answered();
        await shot("lookup-key");
        const said = await text();
        return (/refuses the API key/.test(said) && /Cola/.test(said)) || said;
    });
    await check("Q10", "fifteen a minute: the next one is told to wait", async () => {
        await set({pan_barcodelookup_key: false, pan_open_food_facts: true});
        const session = await new Session().login(maker);
        for (let i = 0; i < 15; i++) {
            await session.call("product.template", "pan_lookup_barcode", [DRINK]);
        }
        await page.press(`${box} input`, "Enter");
        await page.waitForSelector(`${box} [data-state=error]`);
        await shot("lookup-wait");
        const said = await text();
        return /allows 15 products a minute. Try again in \d+ seconds/.test(said) || said;
    });
    await check("Q11", "an employee without the right to create products has no button and is refused", async () => {
        const login = await person("reader", [await group("base.group_user")]);
        const reader = await open(login);
        await reader.go(`odoo/product.template/${(await last()).id}`);
        const buttons = await reader.page.locator("button[name=pan_lookup]").count();
        await reader.close();
        const session = await new Session().login(login);
        const refused = await session.call("product.template", "pan_lookup_barcode", [DRINK]).then(() => "answered", (error) => error.message);
        return (buttons === 0 && /not allowed to create/.test(refused)) || `${buttons} ${refused}`;
    });
    await check("Q12", "Settings: the key is not readable on the screen, and it says what is sent", async () => {
        await set({pan_barcodelookup_key: "fake-key-of-the-tests", pan_open_food_facts: true});
        const a = await open("admin");
        await a.go("odoo/settings");
        const key = a.page.locator("[name=pan_barcodelookup_key] input");
        await key.scrollIntoViewIfNeeded();
        if (process.env.SHOTS) {
            await a.page.screenshot({path: `${process.env.SHOTS}/lookup-settings-1440.png`});
        }
        const said = await a.page.innerText("#pan_barcodelookup, .o_setting_container");
        const type = await key.getAttribute("type");
        const errors = a.errors.join();
        await a.close();
        return (type === "password" && /Sends the barcode/.test(said) && !errors) || `${type} ${errors}`;
    });
    await check("lookup", "no error in the browser, and the browser asked no service", () => [...u.errors, ...outside].join(" | ") || true);
    await quit();
    done();
})().catch(async (error) => {
    console.error(error);
    await quit();
    process.exit(1);
});
