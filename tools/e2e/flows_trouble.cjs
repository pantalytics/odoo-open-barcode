// Copyright 2026 Pantalytics
// License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
// The hasty one, a bad network, two people on one transfer, and who may not.
const {BASE, RUN, Session, check, open: browser, scan, scanned, said} = require("./lib.cjs");
const {same} = require("./data.cjs");
const SAVE = "**/pan.barcode/save";

module.exports = async ({w, u, shot, press, finish, open}) => {
    const {page, context} = u;
    const start = async (page_, transfer) => {
        await page_.goto("about:blank");
        await page_.goto(`${BASE}/${transfer.path}`);
        await page_.waitForSelector(".o_pan_footer");
    };
    const waiting = () => page.locator(".o_pan_offline").innerText();
    const booked = async (transfer, expected, seconds = 15) => {
        let got;
        for (let i = 0; i < seconds * 4; i++) {
            got = same(await w.booked(transfer), expected);
            if (got === true) {
                return true;
            }
            await page.waitForTimeout(250);
        }
        return got;
    };

    // -- hasty
    await check("X01", "scanning on while a question is open does not answer it", async () => {
        const [x, y] = [await w.product("Net"), await w.product("Hook")];
        const t = await w.transfer("in", [[x, 1], [y, 2]]);
        await open(t);
        await scanned(page, x.barcode);
        await scanned(page, x.barcode);
        const text = await scanned(page, y.barcode);
        const open_ = await page.locator(".o_pan_panel").count();
        await scanned(page, "OBTNOOO");
        return same([text, open_, await booked(t, {[x.id]: 1})], ["wrong: Not counted. Answer the question first.", 1, true]);
    });
    await check("X02", "Validate twice, fast: booked once", async () => {
        const x = await w.product("Drum");
        const t = await w.transfer("in", [[x, 1]]);
        await open(t);
        await scanned(page, x.barcode);
        await page.evaluate(() => {
            const button = document.querySelector("button[name=validate]");
            button.click();
            button.click();
        });
        await page.waitForSelector("button[name=home]");
        await scan(page, "OBTVALI");
        await u.settle(400);
        return same([await w.total(x), await w.state(t)], [1, "done"]);
    });
    await check("X03", "two tabs, Validate in both: booked once, the second is told", async () => {
        const x = await w.product("Flag");
        const t = await w.transfer("in", [[x, 2]]);
        await open(t);
        await scan(page, x.barcode);
        await scanned(page, x.barcode);
        await u.settle(400);
        const other = await context.newPage();
        await start(other, t);
        await Promise.all([page, other].map((tab) => tab.click("button[name=validate]")));
        await Promise.all([page, other].map((tab) => tab.waitForSelector("button[name=home]")));
        const texts = [await said(page), await said(other)].sort();
        await other.close();
        return same([texts, await w.total(x), await w.backorders(t)], [[`${t.name} is done`, `${t.name} was already done`], 2, 0]);
    });
    await check("X04", "a button that was pressed is not pressed again by the scanner", async () => {
        const x = await w.product("Two Words", {barcode: `A B C ${RUN}`});
        const t = await w.transfer("in", [[x, 5]]);
        await open(t);
        await page.click("button[name=menu]");
        await page.click("button[name=menu]");
        await scan(page, x.barcode);
        await scanned(page, x.barcode);
        const menu = await page.locator(".o_pan_menu").count();
        return same([menu, await booked(t, {[x.id]: 2})], [0, true]);
    });
    await check("X19", "a double tap on OK does not press the button that was under the number pad", async () => {
        const x = await w.product("Double Tap");
        const t = await w.transfer("in", [[x, 5]]);
        await open(t);
        await scanned(page, x.barcode);
        await page.click(".o_pan_current button");
        await page.click('.o_pan_panel [data-key="5"]');
        const ok = await page.locator(".o_pan_panel [name=ok]").boundingBox();
        const validate = await page.locator("button[name=validate]").boundingBox();
        const spot = [ok.x + ok.width - 20, validate.y + validate.height / 2];
        const isOver = spot[0] > validate.x && spot[1] > ok.y && spot[1] < ok.y + ok.height;
        await page.mouse.dblclick(...spot, {delay: 30});
        await u.settle(800);
        const after = [isOver, await w.state(t), await page.locator("button[name=home]").count()];
        await finish();
        return same([after, await w.total(x)], [[true, "assigned", 0], 5]);
    });
    await check("X05", "390 pixels: buttons of 48 and more, nothing off the screen", async () => {
        const x = await w.product("An uncommonly long name of a product that does not fit on one line of a telephone, stainless");
        const t = await w.transfer("in", [[x, 12345]]);
        await open(t);
        await scanned(page, x.barcode);
        await page.click("button[name=menu]");
        await shot("menu");
        return page.evaluate(() => {
            const wrong = [];
            for (const button of document.querySelectorAll(".o_pan_barcode button")) {
                const box = button.getBoundingClientRect();
                if (box.height < 47.5 || box.width < 47.5 || box.right > innerWidth + 0.5 || box.left < -0.5) {
                    wrong.push(`${button.innerText || button.getAttribute("aria-label")} ${box.width}x${box.height} at ${box.left}`);
                }
            }
            return document.documentElement.scrollWidth > innerWidth ? "the page is wider than the screen" : wrong.join(", ") || true;
        });
    });
    await check("X20", "scrap of a product with a long name, at 390 pixels: Stop is whole", async () => {
        const x = await w.product("An uncommonly long name of a product that does not fit on one line of a telephone, stainless");
        await w.put(x, 3);
        await open(await w.transfer("out", [[x, 3]]));
        await scanned(page, x.barcode);
        await scan(page, "OBTSCRA");
        await page.waitForSelector("button[name=stop_scrap]");
        await shot("scrap-long");
        return page.locator("button[name=stop_scrap]").evaluate((button) => {
            const text = document.createRange();
            text.selectNodeContents(button);
            const [inner, outer] = [text.getBoundingClientRect(), button.getBoundingClientRect()];
            return (inner.left > outer.left && inner.right < outer.right && outer.right < innerWidth) || `${inner.right} in ${outer.right}`;
        });
    });
    await check("X06", "the sheet: next, previous, pack, undo, print, cancel, validate", async () => {
        const [x, y] = [await w.product("Alto"), await w.product("Bass")];
        const t = await w.transfer("in", [[x, 1], [y, 1]]);
        await open(t);
        await scan(page, "OCDNEXT");
        await u.settle(100);
        const first = await page.locator(".o_pan_current .o_pan_name").innerText();
        await scan(page, "OCDNEXT");
        await u.settle(100);
        const second = await page.locator(".o_pan_current .o_pan_name").innerText();
        await scan(page, "OCDPREV");
        await u.settle(100);
        const third = await page.locator(".o_pan_current .o_pan_name").innerText();
        await scanned(page, x.barcode);
        await scanned(page, "OBTUNDO");
        await scanned(page, x.barcode);
        const packed = await scanned(page, "OBTPACK");
        const printed = page.waitForResponse((r) => /\/report\//.test(r.url()), {timeout: 30000});
        await scan(page, "OBTPRIN");
        await printed;
        await u.settle(500);
        await scan(page, "OBTVALI");
        await page.waitForSelector(".o_pan_panel");
        await scan(page, "OBTYESS");
        await page.waitForSelector("button[name=home]");
        const t2 = await w.transfer("in", [[x, 1]]);
        await open(t2);
        await scanned(page, "OBTCANC");
        await scan(page, "OBTYESS");
        await page.waitForSelector("[data-type]");
        return same([first !== second, first === third, /^Packed/.test(packed), await w.state(t), await w.backorders(t), await w.state(t2)], [true, true, true, "done", 1, "cancel"]);
    });
    await check("X08", "a reload half way: scans, place and undo are still there", async () => {
        const x = await w.product("Horn");
        const t = await w.transfer("in", [[x, 3]]);
        await open(t);
        await scan(page, x.barcode);
        await scanned(page, x.barcode);
        await page.reload();
        await page.waitForSelector(".o_pan_footer");
        await scanned(page, w.shelves.A.barcode);
        await scanned(page, x.barcode);
        await finish();
        return same(await w.stockOf(x), {"Shelf A": 2, Stock: 1});
    });
    await check("X09", "scanning the next transfer and its product without waiting", async () => {
        const x = await w.product("Fife");
        const t = await w.transfer("in", [[x, 3]]);
        await u.go("odoo/barcode");
        await scan(page, t.name, x.barcode, x.barcode);
        return booked(t, {[x.id]: 2});
    });

    // -- the network
    await check("N01", "cut in the middle of a receipt: counted, says how many wait, sent when it is back", async () => {
        const [x, y] = [await w.product("Oak"), await w.product("Elm")];
        const t = await w.transfer("in", [[x, 10], [y, 5]]);
        await open(t);
        await scan(page, x.barcode, x.barcode, x.barcode);
        await booked(t, {[x.id]: 3});
        await context.setOffline(true);
        await scan(page, ...Array(4).fill(x.barcode), y.barcode, y.barcode);
        await page.waitForSelector(".o_pan_offline");
        await u.settle(300);
        const text = await waiting();
        const shown = await page.locator(`[data-product="${x.id}"] .o_pan_qty`).innerText();
        await shot("offline");
        const before = await w.booked(t);
        await context.setOffline(false);
        const after = await booked(t, {[x.id]: 7, [y.id]: 2});
        await page.waitForSelector(".o_pan_offline", {state: "detached"});
        await press("validate");
        await page.click(".o_pan_panel .btn-primary");
        await page.waitForSelector("button[name=home]");
        return same([/6 scans kept/.test(text), shown, before, after, await w.total(x), await w.total(y)], [true, "7", {[x.id]: 3}, true, 7, 2]);
    });
    await check("N02", "the answer is lost after booking: sent again, counted once", async () => {
        const x = await w.product("Ash");
        const t = await w.transfer("in", [[x, 10]]);
        await open(t);
        let lost = 0;
        await page.route(SAVE, async (route) => {
            if (lost < 2) {
                lost++;
                await route.fetch(); // the server books it
                return route.abort("connectionreset");
            }
            return route.continue();
        });
        await scan(page, x.barcode, x.barcode, x.barcode);
        await page.waitForTimeout(4500);
        await page.unroute(SAVE);
        const shown = await page.locator(`[data-product="${x.id}"] .o_pan_qty`).innerText();
        return same([lost, await w.booked(t), shown], [2, {[x.id]: 3}, "3"]);
    });
    await check("N03", "browser closed while offline: sent when it opens again, on any screen of Odoo", async () => {
        const x = await w.product("Yew");
        const t = await w.transfer("in", [[x, 10]]);
        await open(t);
        await page.route(SAVE, (route) => route.abort("internetdisconnected"));
        await scan(page, x.barcode, x.barcode);
        await page.waitForSelector(".o_pan_offline");
        await page.goto("about:blank");
        const before = await w.booked(t);
        await page.unroute(SAVE);
        await u.go("odoo/discuss");
        return same([before, await booked(t, {[x.id]: 2})], [{}, true]);
    });
    await check("N04", "Validate while offline: not possible, nothing half", async () => {
        const x = await w.product("Fir");
        const t = await w.transfer("in", [[x, 1]]);
        await open(t);
        await context.setOffline(true);
        await scanned(page, x.barcode);
        await scan(page, "OBTVALI");
        await page.waitForFunction(() => /validate when/.test(document.querySelector(".o_pan_message").innerText));
        await context.setOffline(false);
        await booked(t, {[x.id]: 1});
        const state = await w.state(t);
        await page.waitForSelector(".o_pan_offline", {state: "detached"});
        await finish();
        return same([state, await w.total(x)], ["assigned", 1]);
    });
    await check("T25", "Validate while the screen looks whether somebody else changed something: that was not somebody else", async () => {
        const x = await w.product("Elm");
        const t = await w.transfer("in", [[x, 1]]);
        await open(t);
        await scanned(page, x.barcode);
        let looked, finished;
        const looking = new Promise((resolve) => (looked = resolve));
        const done = new Promise((resolve) => (finished = resolve));
        await page.route("**/pan.barcode/check", async (route) => {
            looked();
            await done;
            return route.continue();
        });
        await looking;
        await press("validate");
        await page.waitForSelector("button[name=home]");
        const answer = page.waitForResponse("**/pan.barcode/check");
        finished();
        await answer;
        await page.waitForTimeout(300);
        await page.unroute("**/pan.barcode/check");
        return same(await said(page), `${t.name} is done`);
    });
    await check("N04b", "Validate while the answer is lost: pressed again, booked once", async () => {
        const x = await w.product("Box Tree");
        const t = await w.transfer("in", [[x, 1]]);
        await open(t);
        await scanned(page, x.barcode);
        let lost = 0;
        await page.route("**/pan.barcode/validate", async (route) => {
            if (!lost++) {
                await route.fetch();
                return route.abort("connectionreset");
            }
            return route.continue();
        });
        await press("validate");
        await page.waitForFunction(() => /Press again/.test(document.querySelector(".o_pan_message").innerText));
        await finish();
        await page.unroute("**/pan.barcode/validate");
        return same([await w.total(x), await w.state(t)], [1, "done"]);
    });
    await check("N05", "session ended: scans stay, and go after signing in again", async () => {
        const x = await w.product("Teak");
        const t = await w.transfer("in", [[x, 5]]);
        await open(t);
        const cookies = await context.cookies();
        await context.clearCookies();
        await scan(page, x.barcode, x.barcode);
        await page.locator(".o_pan_offline", {hasText: "2 scans kept"}).waitFor();
        const text = await waiting();
        await context.addCookies(cookies);
        await page.click(".o_pan_offline button");
        const after = await booked(t, {[x.id]: 2});
        return same([/2 scans kept/.test(text), after], [true, true]) === true || `${text} ${after}`;
    });
    await check("N05b", "a server that does not answer is not waited for forever", async () => {
        const x = await w.product("Cork");
        const t = await w.transfer("in", [[x, 5]]);
        await open(t);
        let first = true;
        await page.route(SAVE, (route) => {
            if (first) {
                first = false;
                return; // no answer, ever
            }
            return route.continue();
        });
        await scan(page, x.barcode);
        await page.waitForSelector(".o_pan_offline", {timeout: 25000});
        const after = await booked(t, {[x.id]: 1});
        await page.unroute(SAVE);
        return after;
    });

    // -- two people
    const second = await w.person("second");
    const v = await browser(second.login, {phone: true});
    await check("N06", "two people at once: both count, each sees the other", async () => {
        const x = await w.product("Reed");
        const t = await w.transfer("in", [[x, 40]]);
        await open(t);
        await start(v.page, t);
        await Promise.all([scan(page, ...Array(15).fill(x.barcode)), scan(v.page, ...Array(15).fill(x.barcode))]);
        const all = await booked(t, {[x.id]: 30});
        await page.waitForTimeout(6500);
        const shown = await Promise.all([page, v.page].map((tab) => tab.locator(".o_pan_row .o_pan_qty").innerText()));
        return same([all, shown], [true, ["30", "30"]]);
    });
    await check("N07", "both take the last piece: the second is told, not counted", async () => {
        const x = await w.product("Moss");
        const t = await w.transfer("in", [[x, 1]]);
        await open(t);
        await start(v.page, t);
        await scan(v.page, x.barcode);
        await booked(t, {[x.id]: 1});
        await scan(page, x.barcode);
        await page.waitForSelector(".o_pan_problems");
        const text = await page.locator(".o_pan_problems").innerText();
        await shot("conflict");
        const shown = await page.locator(".o_pan_row .o_pan_qty").innerText();
        await page.click(".o_pan_problems button");
        return same([/Not more than 1/.test(text), shown, await w.booked(t)], [true, "1", {[x.id]: 1}]);
    });
    await check("N08", "typing over what the other just changed: told, not overwritten", async () => {
        const x = await w.product("Fern");
        const t = await w.transfer("in", [[x, 50]]);
        await open(t);
        await scanned(page, x.barcode);
        await booked(t, {[x.id]: 1});
        await page.click(".o_pan_count");
        await start(v.page, t);
        await scan(v.page, x.barcode, x.barcode);
        await booked(t, {[x.id]: 3});
        await page.click('[data-key="9"]');
        await page.click(".o_pan_panel button[name=ok]");
        await u.settle(800);
        const got = await w.booked(t);
        const problem = await page.locator(".o_pan_problems").count();
        if (problem) {
            await page.click(".o_pan_problems button");
        }
        return same([got, problem], [{[x.id]: 3}, 1]);
    });
    await check("N09", "validated by somebody else: told, the scan is not booked and stays readable", async () => {
        const [x, y] = [await w.product("Lily"), await w.product("Rose")];
        const t = await w.transfer("in", [[x, 1], [y, 1]]);
        await open(t);
        await w.admin.call("stock.picking", "button_validate", [[t.id]]);
        await scan(page, x.barcode);
        await page.waitForSelector(".o_pan_problems");
        const text = await page.locator(".o_pan_problems").innerText();
        await page.reload();
        await page.waitForSelector(".o_pan_problems");
        await page.click(".o_pan_problems button");
        return same([text.includes(t.name) && /already done/.test(text), await w.total(x)], [true, 1]) === true || text;
    });
    await v.close();

    // -- rights
    await check("A01", "an employee without Inventory: no menu, and refused", async () => {
        const office = await w.person("office", []);
        const s = await new Session().login(office.login);
        const x = await w.product("Safe");
        const t = await w.transfer("in", [[x, 1]]);
        const menus = JSON.stringify(await (await s.fetch("/web/webclient/load_menus")).json());
        const op = {uid: `a01-${RUN}`, kind: "add", product: x.id, qty: 1};
        const calls = [["home", []], ["open_document", ["stock.picking", t.id]], ["save", ["stock.picking", t.id, [op]]], ["validate", ["stock.picking", t.id, {all: true}]], ["apply_count", [w.stock, {}]]];
        const got = [];
        for (const [method, args] of calls) {
            got.push(await s.call("pan.barcode", method, args).then(() => `${method} worked`, (error) => /for users of Inventory/.test(error.message) || error.message));
        }
        return same([menus.includes("pan_barcode"), got, await w.booked(t)], [false, [true, true, true, true, true], {}]);
    });
    await check("A02", "a portal user: refused", async () => {
        const portal = await w.person("portal", ["base.group_portal"]);
        const s = await new Session().login(portal.login);
        const got = await s.call("pan.barcode", "home", []).then(() => "worked", (error) => error.message);
        return got !== "worked" || got;
    });
    // The browser reports every request that we cut ourselves.
    u.errors.splice(0, Infinity, ...u.errors.filter((line) => !/net::ERR_|40[0-9]/.test(line)));
};
