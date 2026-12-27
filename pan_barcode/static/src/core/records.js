/** Everything the screen knows by its barcode: products, packagings, lots, packages, locations. */

const KINDS = ["products", "lots", "packages", "locations", "owners"];

/** A number with 8, 12, 13 or 14 digits is the same article with other leading zeros. */
function sameArticle(code) {
    return /^\d{8,14}$/.test(code) ? code.replace(/^0+/, "") : null;
}

export class Records {
    constructor() {
        for (const kind of KINDS) {
            this[kind] = new Map();
        }
        this.uoms = new Map();
        this.serials = {}; // lot id: why this serial number cannot come in again
        this.noLots = {}; // codes of something else, that cannot be the number of a new lot
        this.separator = ""; // between the codes in one barcode
        this.stock = new Map(); // what is where, per product
        this._codes = new Map();
        this._articles = new Map();
        this._lots = new Map();
        this._packages = new Map();
        this._locations = new Map();
    }

    /** Take in what the server sent; the last answer wins. */
    add({ records = {}, stock, serials, uoms, no_lots, separator } = {}) {
        this.separator = separator ?? this.separator;
        for (const kind of KINDS) {
            for (const record of records[kind] || []) {
                this[kind].set(record.id, record);
            }
        }
        for (const uom of uoms || []) {
            this.uoms.set(uom.id, uom);
        }
        for (const product of records.products || []) {
            this._addCode(product.barcode, { product, uom: product.uom });
            for (const packaging of product.packagings || []) {
                this._addCode(packaging.barcode, { product, uom: packaging.uom });
            }
        }
        for (const lot of records.lots || []) {
            const same = (this._lots.get(lot.name) || []).filter((other) => other.id !== lot.id);
            this._lots.set(lot.name, [...same, lot]);
        }
        for (const pack of records.packages || []) {
            this._packages.set(pack.name, pack);
        }
        for (const location of records.locations || []) {
            if (location.barcode) {
                this._locations.set(location.barcode, location);
            }
        }
        if (stock) {
            const products = new Set([
                ...stock.map((quant) => quant.product),
                ...(records.products || []).map((product) => product.id),
            ]);
            for (const product of products) {
                this.stock.set(
                    product,
                    stock.filter((quant) => quant.product === product)
                );
            }
        }
        Object.assign(this.serials, serials);
        Object.assign(this.noLots, no_lots);
    }

    _addCode(code, found) {
        if (code) {
            this._codes.set(code, found);
            const article = sameArticle(code);
            if (article) {
                this._articles.set(article, found);
            }
        }
    }

    /** {product, uom}: the packaging's unit when the code is of a packaging. */
    product(code) {
        return this._codes.get(code) || this._articles.get(sameArticle(code));
    }

    lotsNamed(name) {
        return this._lots.get(name) || [];
    }

    /** Not one with products in it that are not here: then the server has to say what is in it. */
    package(name) {
        const pack = this._packages.get(name);
        return pack?.more?.some((id) => !this.products.has(id)) ? undefined : pack;
    }

    location(code) {
        return this._locations.get(code);
    }

    /** Whether a package is this one, or is in it. */
    isIn(id, pack) {
        const path = this.packages.get(id)?.path;
        return id === pack.id || Boolean(path && pack.path && path.startsWith(pack.path));
    }

    /** What is in a package, packages in it included. */
    contents(pack) {
        return [...this.stock.values()].flat().filter((quant) => quant.package && this.isIn(quant.package, pack));
    }

    /** `qty` of one unit in another, or null when they do not measure the same. */
    convert(qty, from, to) {
        if (from === to) {
            return qty;
        }
        const [source, target] = [this.uoms.get(from), this.uoms.get(to)];
        if (!source || !target || source.root !== target.root) {
            return null;
        }
        return (qty * source.factor) / target.factor;
    }

    /** Whether a location is another one or in it. */
    within(id, parent) {
        const [path, above] = [this.locations.get(id)?.path, this.locations.get(parent)?.path];
        return id === parent || Boolean(path && above && path.startsWith(above));
    }

    name(kind, id) {
        return this[kind].get(id)?.name || "";
    }
}
