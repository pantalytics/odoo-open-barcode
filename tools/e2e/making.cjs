// Copyright 2026 Pantalytics
// License LGPL-3.0 or later (https://www.gnu.org/licenses/lgpl).
// What it takes to manufacture in the warehouse of data.cjs: bills of materials, orders, somebody who may.
const MAKER = ["stock.group_stock_user", "mrp.group_mrp_user"];

class Making {
    constructor(w) {
        this.w = w;
        this.a = w.admin;
    }
    async setup() {
        [this.type] = await this.a.get("stock.warehouse", this.w.id, "manu_type_id");
        await this.a.create("mrp.workcenter", {name: `Bench ${this.w.code}`});
        return this;
    }
    // used and made (by-products): [[product, qty, uom?], ...] for one of the product.
    async bom(product, used, {made = [], ...vals} = {}) {
        const line = ([part, qty, uom]) => [0, 0, {product_id: part.id, product_qty: qty, product_uom_id: uom || this.w.unit}];
        const [template] = await this.a.get("product.product", product.id, "product_tmpl_id");
        return this.a.create("mrp.bom", {product_tmpl_id: template, product_qty: 1, bom_line_ids: used.map(line), byproduct_ids: made.map(line), ...vals});
    }
    async order(product, qty, vals = {}) {
        const id = await this.a.create("mrp.production", {product_id: product.id, product_qty: qty, picking_type_id: this.type, ...vals});
        await this.a.call("mrp.production", "action_confirm", [[id]]);
        await this.a.call("mrp.production", "action_assign", [[id]]);
        return this.named(id);
    }
    async named(id) {
        return {id, name: await this.a.get("mrp.production", id, "name"), path: `odoo/barcode?screen=mrp.production-${id}`};
    }
    state(order) {
        return this.a.get("mrp.production", order.id, "state");
    }
    // The orders of one product: [quantity, state], the oldest first.
    async orders(product) {
        const found = await this.a.call("mrp.production", "search_read", [[["product_id", "=", product.id]], ["product_qty", "state"]], {order: "id"});
        return found.map((one) => [one.product_qty, one.state]);
    }
}

module.exports = {Making, MAKER};
