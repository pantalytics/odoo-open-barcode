// Copyright 2026 Pantalytics
// License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
// Shared by the end-to-end checks: sessions over HTTP, a browser, pass/fail lines.
const {chromium} = require("playwright");
const BASE = process.env.BASE || "http://127.0.0.1:8069";
const DB = process.env.DB || "barcode";
const RUN = process.env.RUN || Date.now().toString(36);

class Session {
    constructor() {
        this.cookies = {};
        this.context = {};
    }
    async fetch(path, options = {}) {
        const cookie = Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join("; ");
        const url = path.startsWith("http") ? path : BASE + path;
        const headers = {cookie, ...(options.headers || {})};
        const res = await fetch(url, {redirect: "manual", ...options, headers});
        for (const line of res.headers.getSetCookie()) {
            const [pair] = line.split(";");
            const at = pair.indexOf("=");
            this.cookies[pair.slice(0, at)] = pair.slice(at + 1);
        }
        return res;
    }
    async json(path, params) {
        const res = await this.fetch(path, {
            method: "POST",
            headers: {"content-type": "application/json"},
            body: JSON.stringify({jsonrpc: "2.0", method: "call", params}),
        });
        const body = await res.json();
        if (body.error) {
            throw new Error(body.error.data?.message || body.error.message);
        }
        return body.result;
    }
    call(model, method, args = [], kwargs = {}) {
        return this.json(`/web/dataset/call_kw/${model}/${method}`, {model, method, args, kwargs: {...kwargs, context: {...this.context, ...kwargs.context}}});
    }
    async create(model, vals) {
        return (await this.call(model, "create", [[vals]]))[0];
    }
    async get(model, id, field) {
        return (await this.call(model, "read", [[id], [field]]))[0][field];
    }
    count(model, domain) {
        return this.call(model, "search_count", [domain]);
    }
    // The id behind an xml id.
    async ref(xmlid) {
        const [module, name] = xmlid.split(".");
        const domain = [["module", "=", module], ["name", "=", name]];
        const found = await this.call("ir.model.data", "search_read", [domain, ["res_id"]]);
        return found[0].res_id;
    }
    async login(login, password = login) {
        await this.fetch("/web/login");
        await this.json("/web/session/authenticate", {db: DB, login, password});
        return this;
    }
}

const results = [];
// ONLY="R01 R02": just those, to look at one.
const only = process.env.ONLY?.split(" ");
async function check(id, what, test) {
    if (only && !only.includes(id)) {
        return;
    }
    let said = false;
    try {
        said = await test();
    } catch (error) {
        said = String(error.message || error).split("\n")[0];
    }
    const ok = said === true || said === undefined;
    results.push(ok);
    const why = ok ? "" : ` | ${JSON.stringify(said)?.slice(0, Number(process.env.LONG || 300))}`;
    console.log(`${ok ? "PASS" : "FAIL"} ${id} ${what}${why}`);
}
function done() {
    const failed = results.filter((ok) => !ok).length;
    console.log(`${results.length - failed} passed, ${failed} failed`);
    process.exitCode = failed ? 1 : 0;
}

// Somebody sees what a tap did before the next one. A tap on the same spot at once is the second of a double tap, and
// the app does not take that: X19. The keys of the number pad are next to each other, not under it.
const LOOK = 450;
function atEase(page) {
    let last = 0;
    const calm = (click, isKey) => async (...args) => {
        await page.waitForTimeout(isKey(args) ? 0 : Math.max(0, last + LOOK - Date.now()));
        await click(...args);
        last = Date.now();
    };
    page.click = calm(page.click.bind(page), ([selector]) => selector.includes("[data-key="));
    const {prototype} = page.locator("body").constructor;
    prototype.pan_click ||= prototype.click;
    prototype.click = async function (...args) {
        const own = this.page();
        return own.calm ? own.calm(() => this.pan_click(...args)) : this.pan_click(...args);
    };
    page.calm = (click) => calm(click, () => false)();
}

// One browser, a clean session per person. phone: 390 pixels wide.
let browser = null;
async function open(login, {password = login, phone = false} = {}) {
    browser ||= await chromium.launch();
    const size = phone ? {width: 390, height: 844} : {width: 1440, height: 900};
    const context = await browser.newContext({viewport: size, hasTouch: phone, isMobile: phone});
    const page = await context.newPage();
    atEase(page);
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error).slice(0, 200)));
    page.on("console", (line) => line.type() === "error" && errors.push(line.text().slice(0, 200)));
    page.on("response", (r) => r.status() >= 500 && errors.push(`${r.status()} ${r.url()}`));
    page.setDefaultTimeout(15000);
    if (login) {
        await page.goto(`${BASE}/web/login`);
        await page.fill("#login", login);
        await page.fill("#password", password);
        await page.click("button[type=submit]");
        await page.waitForURL((url) => !url.pathname.startsWith("/web/login"));
    }
    const settle = async (ms = 300) => {
        await page.waitForLoadState("networkidle", {timeout: 2500}).catch(() => {});
        await page.waitForTimeout(ms);
    };
    const go = async (path) => {
        await page.goto(`${BASE}/${path}`);
        await settle();
    };
    const dialog = () => page.locator(".modal-dialog").last();
    return {context, page, errors, settle, go, dialog, close: () => context.close()};
}
// Keys as fast as a scanner in keyboard mode: a code and Enter, 2 ms a key.
async function scan(page, ...codes) {
    for (const code of codes) {
        await page.keyboard.type(code, {delay: 2});
        await page.keyboard.press("Enter");
    }
}
// Scan one code and wait for what the screen says about it: its text, and whether it was good.
async function scanned(page, code) {
    const line = page.locator(".o_pan_message");
    // Scans before this one can still wait to be drawn, or for the server.
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    await page.waitForSelector('.o_pan_message[data-waiting="0"]');
    const before = await line.getAttribute("data-count");
    await scan(page, code);
    await page.waitForFunction((count) => document.querySelector(".o_pan_message")?.dataset.count !== count, before);
    return said(page);
}
async function said(page) {
    const line = page.locator(".o_pan_message");
    const good = await line.evaluate((el) => (el.classList.contains("text-bg-danger") ? "wrong: " : ""));
    return good + (await line.innerText()).trim();
}
const quit = async () => browser && browser.close();

module.exports = {BASE, RUN, Session, check, done, open, scan, scanned, said, quit};
