// Copyright 2026 Pantalytics
// License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
// A warehouse of its own for every run, with products, people and transfers. Made over RPC as admin.
const {RUN, Session} = require("./lib.cjs");

let next = Number(String(Date.now()).slice(-9)) * 100;
// A number with 13 digits and the right check digit.
function ean() {
    const digits = String(next++).padStart(12, "2").slice(0, 12);
    const sum = [...digits].reduce((total, digit, at) => total + Number(digit) * (at % 2 ? 3 : 1), 0);
    return digits + ((10 - (sum % 10)) % 10);
}

class Warehouse {
    async setup() {
        const a = (this.admin = await new Session().login("admin"));
        const settings = {group_stock_multi_locations: true, group_stock_production_lot: true, group_stock_tracking_lot: true, group_stock_tracking_owner: true, group_uom: true};
        await a.call("res.config.settings", "execute", [[await a.create("res.config.settings", settings)]]);
        this.code = RUN.slice(-4).toUpperCase();
        this.id = await a.create("stock.warehouse", {name: `Warehouse ${this.code}`, code: this.code});
        const fields = ["lot_stock_id", "in_type_id", "out_type_id", "int_type_id", "pick_type_id", "pack_type_id"];
        const [w] = await a.call("stock.warehouse", "read", [[this.id], fields]);
        Object.assign(this, {stock: w.lot_stock_id[0], in: w.in_type_id[0], out: w.out_type_id[0], int: w.int_type_id[0], pick: w.pick_type_id[0], pack: w.pack_type_id[0]});
        this.vendors = await a.ref("stock.stock_location_suppliers");
        this.customers = await a.ref("stock.stock_location_customers");
        await a.call("stock.picking.type", "write", [[this.int], {active: true}]);
        this.shelves = {};
        for (const name of ["A", "B", "C"]) {
            const barcode = `${this.code}-LOC-${name}`;
            this.shelves[name] = {id: await a.create("stock.location", {name: `Shelf ${name}`, location_id: this.stock, barcode}), barcode};
        }
        this.unit = await a.ref("uom.product_uom_unit");
        this.dozen = await a.ref("uom.product_uom_dozen");
        return this;
    }
    async person(name, groups = ["stock.group_stock_user"], more = {}) {
        const login = `${name}-${RUN}`;
        const ids = await Promise.all(groups.map((group) => this.admin.ref(group)));
        const extra = groups.includes("base.group_portal") ? [] : ["base.group_user"];
        const group_ids = [[6, 0, [...ids, ...(await Promise.all(extra.map((group) => this.admin.ref(group))))]]];
        const id = await this.admin.create("res.users", {name: `${name} ${RUN}`, login, password: login, group_ids, ...more});
        return {id, login};
    }
    async product(name, vals = {}) {
        const barcode = vals.barcode ?? ean();
        const full = `${name} ${RUN}`;
        const id = await this.admin.create("product.product", {name: full, is_storable: true, ...vals, barcode});
        return {id, name: full, barcode};
    }
    box(product, uom, barcode = ean()) {
        return this.admin.create("product.uom", {product_id: product.id, uom_id: uom, barcode}).then(() => barcode);
    }
    lot(product, name) {
        return this.admin.create("stock.lot", {product_id: product.id, name});
    }
    async put(product, qty, {at = this.stock, lot = false, pack = false, owner = false} = {}) {
        const vals = {product_id: product.id, location_id: at, inventory_quantity: qty, lot_id: lot, package_id: pack, owner_id: owner};
        const id = (await this.admin.call("stock.quant", "create", [[vals]], {context: {inventory_mode: true}}))[0];
        await this.admin.call("stock.quant", "action_apply_inventory", [[id]]);
    }
    // As Physical Inventory does it: Request a Count on what is there of these products.
    async request(products, at, {user = false, show = false} = {}) {
        const domain = [["product_id", "in", products.map((product) => product.id)], ["location_id", "=", at]];
        const quants = await this.admin.call("stock.quant", "search", [domain]);
        const id = await this.admin.create("stock.request.count", {quant_ids: [[6, 0, quants]], user_id: user, show_expected_quantity: show});
        await this.admin.call("stock.request.count", "action_request_count", [[id]]);
    }
    // lines: [[product, qty, uom?], ...]
    async transfer(kind, lines, vals = {}) {
        const from = {in: this.vendors, out: this.stock, int: this.stock}[kind];
        const to = {in: this.stock, out: this.customers, int: this.stock}[kind];
        const move = ([product, qty, uom]) => [0, 0, {product_id: product.id, product_uom_qty: qty, product_uom: uom || this.unit, location_id: from, location_dest_id: to}];
        const id = await this.admin.create("stock.picking", {picking_type_id: this[kind], location_id: from, location_dest_id: to, move_ids: lines.map(move), ...vals});
        await this.admin.call("stock.picking", "action_confirm", [[id]]);
        await this.admin.call("stock.picking", "action_assign", [[id]]);
        return {id, name: await this.admin.get("stock.picking", id, "name"), path: `odoo/barcode?screen=stock.picking-${id}`};
    }
    // What is in stock: {"Shelf A lot pack owner": qty}, only the parts that are there.
    async stockOf(product) {
        const domain = [["product_id", "=", product.id], ["location_id", "child_of", this.stock], ["quantity", "!=", 0]];
        const quants = await this.admin.call("stock.quant", "search_read", [domain, ["location_id", "lot_id", "package_id", "owner_id", "quantity"]]);
        const all = {};
        for (const quant of quants) {
            const place = quant.location_id[1].split("/").at(-1);
            const key = [place, ...["lot_id", "package_id", "owner_id"].map((name) => quant[name] && quant[name][1])].filter(Boolean).join(" ");
            all[key] = (all[key] || 0) + quant.quantity;
        }
        return all;
    }
    async total(product) {
        return Object.values(await this.stockOf(product)).reduce((sum, qty) => sum + qty, 0);
    }
    state(transfer) {
        return this.admin.get("stock.picking", transfer.id, "state");
    }
    // Scanned pieces of a transfer: {"product lot": qty} in the unit of the product.
    async booked(transfer) {
        const lines = await this.admin.call("stock.move.line", "search_read", [[["picking_id", "=", transfer.id], ["picked", "=", true]], ["product_id", "lot_id", "lot_name", "quantity_product_uom"]]);
        const all = {};
        for (const line of lines) {
            const key = [line.product_id[0], line.lot_id ? line.lot_id[1] : line.lot_name].filter(Boolean).join(" ");
            all[key] = (all[key] || 0) + line.quantity_product_uom;
        }
        return all;
    }
    backorders(transfer) {
        return this.admin.count("stock.picking", [["backorder_id", "=", transfer.id]]);
    }
}

// The same, whatever the order of the keys.
function same(got, expected) {
    const deep = (value) => {
        if (!value || typeof value !== "object") {
            return value;
        }
        return Array.isArray(value) ? value.map(deep) : Object.keys(value).sort().map((key) => [key, deep(value[key])]);
    };
    const sorted = (value) => JSON.stringify(deep(value));
    return sorted(got) === sorted(expected) || `got ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`;
}

module.exports = {Warehouse, same, ean};
