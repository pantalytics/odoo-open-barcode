// Copyright 2026 Pantalytics
// License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
// Manufacturing orders with a scanner, next to the shop floor tablets and quality checks of Open Manufacturing.
// That app is not in this repository: without it there is nothing to do here.
const {check, open: browser, scanned, said} = require("./lib.cjs");
const {same} = require("./data.cjs");
const {Making, MAKER} = require("./making.cjs");
const NEEDS = ["pan_barcode_mrp", "pan_quality_mrp", "pan_shop_floor_quality"];

module.exports = async ({w, shot: shoot}) => {
    const a = w.admin;
    if ((await a.count("ir.module.module", [["name", "in", NEEDS], ["state", "=", "installed"]])) < NEEDS.length) {
        return console.log(`floor: not done, needs ${NEEDS.join(", ")}`);
    }
    const m = await new Making(w).setup();
    const maker = await w.person("floormaker", MAKER);
    const [ann, bob] = [await a.create("hr.employee", {name: "Ann", user_id: maker.id}), await a.create("hr.employee", {name: "Bob"})];
    const center = await a.create("mrp.workcenter", {name: `Lathe ${w.code}`});
    const u = await browser(maker.login, {phone: true});
    const {page} = u;
    const open = async (order) => {
        await page.goto("about:blank");
        await u.go(order.path);
        await page.waitForSelector(".o_pan_footer");
    };
    const validate = () => page.click(".o_pan_footer button[name=validate]");
    const done = () =>
        page.waitForSelector("button[name=home]").catch(async () => {
            throw new Error(`not done: ${await said(page)}`);
        });
    const make = async (names, qty, steps) => {
        const [table, leg] = [await w.product(names[0]), await w.product(names[1])];
        await w.put(leg, 40);
        const bom = await m.bom(table, [[leg, 4]], steps ? {operation_ids: [[0, 0, {name: "Turn", workcenter_id: center}]]} : {});
        return {table, leg, bom, order: await m.order(table, qty)};
    };
    // The tablet itself, tapped by a colleague.
    const mate = await w.person("floormate", MAKER);
    const t = await browser(mate.login);
    await t.page.setViewportSize({width: 1024, height: 768});
    const tap = (name, within = "") => t.page.click(`${within} button[name=${name}]:not([disabled])`);
    const booked = async () => {
        await t.page.waitForTimeout(50);
        await t.page.waitForFunction(() => !document.querySelector(".o_pan_floor_waiting"));
        await t.page.waitForTimeout(300);
    };
    const tablet = {
        open: async (order) => {
            const [workorder] = await a.call("mrp.workorder", "search", [[["production_id", "=", order.id]]]);
            await t.page.goto("about:blank");
            await t.go(`odoo/shop-floor?screen=order-${workorder}`);
            await t.page.waitForSelector(".o_pan_floor_foot");
        },
        made: async (qty) => {
            await tap("done");
            for (const key of String(qty)) {
                await t.page.click(`.o_pan_floor_sheet .o_pan_floor_keys [data-key="${key}"]`);
            }
            await tap("confirm", ".o_pan_floor_sheet");
            await booked();
        },
        // Answers with the buttons of these names. What it refused.
        close: async (...answers) => {
            await tap("close");
            for (const answer of answers) {
                await tap(answer);
            }
            await booked();
            return t.page.locator(".o_pan_floor_refused").allInnerTexts();
        },
    };
    const point = (table) => a.create("pan.quality.point", {title: "Look", test_type: "pass_fail", picking_type_ids: [[6, 0, [m.type]]], product_ids: [[6, 0, [table.id]]]});

    await check("W18", "an open quality check comes up; answered: done", async () => {
        const [table, leg] = [await w.product("Table"), await w.product("Leg")];
        await w.put(leg, 40);
        await m.bom(table, [[leg, 4]]);
        await point(table);
        const order = await m.order(table, 1);
        await open(order);
        await scanned(page, leg.barcode);
        await page.click(".o_pan_count");
        await page.click('.o_pan_panel [data-key="4"]');
        await page.click(".o_pan_panel [name=ok]");
        await scanned(page, table.barcode);
        await validate();
        await page.locator(".modal-dialog button[name=action_pass]").waitFor();
        await shoot("mrp-check", page);
        const before = [await m.state(order), await w.total(table), await w.total(leg)];
        await page.click(".modal-dialog button[name=action_pass]");
        await page.locator(".modal-dialog").waitFor({state: "detached"});
        if (!(await page.locator("button[name=home]").count())) {
            await validate();
        }
        await done();
        return same([before[0] !== "done", ...before.slice(1), await m.state(order), await w.total(table), await w.total(leg)], [true, 0, 40, "done", 1, 36]);
    });

    await check("W18b", "a failed quality check: not done, however often", async () => {
        const [table, leg] = [await w.product("Bench"), await w.product("Foot")];
        await w.put(leg, 40);
        await m.bom(table, [[leg, 4]]);
        await point(table);
        const order = await m.order(table, 1);
        await open(order);
        await scanned(page, table.barcode);
        await validate();
        await page.locator(".o_pan_panel button", {hasText: "As Planned"}).click();
        await page.locator(".modal-dialog button[name=action_fail]").click();
        for (let i = 0; i < 2; i++) {
            await page.waitForTimeout(1200);
            if (await page.locator(".modal-dialog").count()) {
                await page.keyboard.press("Escape");
                await page.locator(".modal-dialog").waitFor({state: "detached"});
            }
            await validate();
            const planned = page.locator(".o_pan_panel button", {hasText: "As Planned"});
            await planned.waitFor({timeout: 1500}).then(() => planned.click(), () => {});
        }
        await page.waitForTimeout(1200);
        return same([(await m.state(order)) !== "done", await page.locator("button[name=home]").count(), await w.total(table), await w.total(leg)], [true, 0, 0, 40]);
    });

    await check("W19", "a work order that is open is named; a component of a work center where the worker may not work is refused", async () => {
        const {table, leg, order} = await make(["Stool", "Peg"], 1, true);
        await open(order);
        await scanned(page, table.barcode);
        await validate();
        await page.locator(".o_pan_panel button", {hasText: "As Planned"}).or(page.locator(".o_pan_message", {hasText: "Turn"})).waitFor();
        const text = await said(page);
        await shoot("mrp-work-orders", page);
        const [company] = await a.get("res.users", maker.id, "company_id");
        await a.call("res.company", "write", [[company], {pan_shop_floor_sign_in: true}]);
        await a.call("mrp.workcenter", "write", [[center], {pan_employee_ids: [[6, 0, [bob]]]}]);
        try {
            const next = await make(["Rack", "Rail"], 1, true);
            await open(next.order);
            await scanned(page, next.leg.barcode);
            await page.locator(".o_pan_problems").waitFor();
            const refused = await page.locator(".o_pan_problems").innerText();
            await a.call("mrp.workcenter", "write", [[center], {pan_employee_ids: [[6, 0, [ann, bob]]]}]);
            await page.click(".o_pan_problems button");
            const good = await scanned(page, next.leg.barcode);
            await u.settle(500);
            return same([text, refused.includes("Lathe"), good.startsWith("wrong"), (await m.state(order)) !== "done", await w.total(leg)], [`wrong: Work orders to do: Turn`, true, false, true, 40]);
        } finally {
            await a.call("mrp.workcenter", "write", [[center], {pan_employee_ids: [[5, 0, 0]]}]);
            await a.call("res.company", "write", [[company], {pan_shop_floor_sign_in: false}]);
        }
    });

    await check("W20", "scanner and tablet on one order: each sees the other, closed from either one", async () => {
        const first = await make(["Chair", "Spar"], 2, true);
        await open(first.order);
        for (let i = 0; i < 8; i++) {
            await scanned(page, first.leg.barcode);
        }
        await u.settle(500);
        await tablet.open(first.order);
        await tablet.made(2);
        await page.waitForFunction(() => [...document.querySelectorAll(".o_pan_qty")].at(-1).innerText.startsWith("2"), null, {timeout: 12000});
        await validate();
        await done();
        const second = await make(["Couch", "Coil"], 1, true);
        await open(second.order);
        for (let i = 0; i < 4; i++) {
            await scanned(page, second.leg.barcode);
        }
        await scanned(page, second.table.barcode);
        await u.settle(500);
        await tablet.open(second.order);
        await tablet.made(1);
        await shoot("mrp-tablet", t.page);
        await t.page.setViewportSize({width: 1024, height: 768});
        const refused = await tablet.close();
        await page.locator(".o_pan_message", {hasText: "Somebody else finished this"}).waitFor();
        const stock = [first, second].map(async ({table, leg}) => [await w.total(table), await w.total(leg)]);
        return same([refused, ...(await Promise.all(stock))], [[], [2, 32], [1, 36]]);
    });

    await check("W20b", "half on the scanner, a backorder on the tablet; the rest on the scanner: used once", async () => {
        const {table, leg, order} = await make(["Settle", "Slat"], 5, true);
        await open(order);
        await scanned(page, leg.barcode);
        await page.click(".o_pan_count");
        await page.click('.o_pan_panel [data-key="8"]');
        await page.click(".o_pan_panel [name=ok]");
        await scanned(page, table.barcode);
        await scanned(page, table.barcode);
        await u.settle(500);
        await tablet.open(order);
        await tablet.made(2);
        const refused = await tablet.close("backorder");
        await page.locator(".o_pan_message", {hasText: "Somebody else finished this"}).waitFor();
        const half = [await m.orders(table), await w.total(table), await w.total(leg)];
        const [rest] = await a.call("mrp.production", "search", [[["product_id", "=", table.id], ["state", "!=", "done"]]]);
        const next = await m.named(rest);
        await open(next);
        for (let i = 0; i < 12; i++) {
            await scanned(page, leg.barcode);
        }
        await u.settle(500);
        await tablet.open(next);
        await tablet.made(3);
        await page.waitForFunction(() => [...document.querySelectorAll(".o_pan_qty")].at(-1).innerText.startsWith("3"), null, {timeout: 12000});
        await validate();
        await done();
        return same([refused, half, await m.state(next), await w.total(table), await w.total(leg)], [[], [[[2, "done"], [3, "confirmed"]], 2, 32], "done", 5, 20]);
    });

    await check("floor", "no error in the browser", () => [...u.errors.splice(0), ...t.errors.splice(0)].join(" | ") || true);
    await t.close();
    await u.close();
};
