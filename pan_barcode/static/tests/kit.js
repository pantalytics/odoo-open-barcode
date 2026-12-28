import { BarcodeParser } from "@barcodes/js/barcode_parser";
import { Count } from "@pan_barcode/core/count";
import { meaning } from "@pan_barcode/core/meaning";
import { Transfer } from "@pan_barcode/core/transfer";

export const UNIT = 1;
export const DOZEN = 2;
export const KILO = 3;
export const GRAM = 4;
// Locations: a vendor, a customer, the stock with two shelves, and one of another warehouse.
export const VENDOR = 10;
export const CUSTOMER = 11;
export const STOCK = 20;
export const A = 21;
export const B = 22;
export const ELSEWHERE = 30;
// Products.
export const BOLT = 1;
export const NUT = 2;
export const GLUE = 3;
export const DRILL = 4;
export const FLOUR = 5;
export const SPICE = 6;

const location = (id, name, path, usage = "internal") => ({ id, name, path, usage, barcode: `LOC-${name}` });
const product = (id, name, barcode, more = {}) => ({
    id,
    name,
    barcode,
    code: "",
    uom: UNIT,
    tracking: "none",
    storable: true,
    image: false,
    packagings: [],
    ...more,
});

export const RECORDS = {
    products: [
        product(BOLT, "Bolt", "4006381333931", { packagings: [{ barcode: "BOX-BOLT", uom: DOZEN }] }),
        product(NUT, "Nut", "NUT"),
        product(GLUE, "Glue", "GLUE", { tracking: "lot" }),
        product(DRILL, "Drill", "DRILL", { tracking: "serial" }),
        product(FLOUR, "Flour", "2112345000008", { uom: KILO }),
        product(SPICE, "Spice", "8717163994306", { uom: GRAM }),
    ],
    lots: [
        { id: 1, name: "L1", product: GLUE },
        { id: 2, name: "L2", product: GLUE },
        { id: 3, name: "S1", product: DRILL },
    ],
    // A box, and a pallet in the stock with two boxes on it.
    packages: [
        { id: 1, name: "PACK1", location: STOCK, path: "1/" },
        { id: 5, name: "PALLET", location: A, path: "5/" },
        { id: 6, name: "PACK6", location: A, path: "5/6/" },
        { id: 7, name: "PACK7", location: A, path: "5/7/" },
    ],
    locations: [
        location(VENDOR, "Vendors", "10/", "supplier"),
        location(CUSTOMER, "Customers", "11/", "customer"),
        location(STOCK, "Stock", "20/"),
        location(A, "A", "20/21/"),
        location(B, "B", "20/22/"),
        location(ELSEWHERE, "Elsewhere", "30/"),
    ],
    owners: [{ id: 9, name: "Owner" }],
};

export const SETTINGS = {
    lots: true,
    packages: true,
    locations: true,
    owners: false,
    blind: false,
    digits: 2,
    package_types: [],
    type: {
        source: "optional",
        destination: "optional",
        pack: "optional",
        extra: "ask",
        over: "ask",
        lot: "ask",
        typing: true,
        create_lots: true,
        existing_lots: true,
    },
    uoms: [
        { id: UNIT, name: "Units", factor: 1, root: "1" },
        { id: DOZEN, name: "Dozens", factor: 12, root: "1" },
        { id: KILO, name: "kg", factor: 1, root: "3" },
        { id: GRAM, name: "g", factor: 0.001, root: "3" },
    ],
};

/** What the server sends. asked: [[product, qty, picking?], ...]; type: settings of the operation type. */
export function payload(kind, asked = [], { type = {}, stock = [], lines, ...more } = {}) {
    const [from, dest] = { receipt: [VENDOR, STOCK], delivery: [STOCK, CUSTOMER], move: [STOCK, STOCK] }[kind];
    return {
        document: {
            model: "stock.picking",
            id: 7,
            name: "WH/7",
            company: 1,
            state: "assigned",
            open: true,
            planned: asked.length > 0,
            location: from,
            dest,
            ...more,
        },
        sig: "1",
        only: false,
        settings: { ...SETTINGS, type: { ...SETTINGS.type, ...type } },
        records: RECORDS,
        moves: asked.map(([id, demand, picking = 7], at) => ({ id: at + 1, picking, product: id, demand, location: from, state: "assigned" })),
        lines: lines || asked.map(([id, qty, picking = 7], at) => line({ id: at + 1, product: id, qty, picking, location: from, dest })),
        stock,
    };
}

export function line(values) {
    const base = { uom: UNIT, picked: false, lot: false, lot_name: "", package: false, result: false, owner: false, placed: false, picking: 7 };
    return { ...base, base: values.qty, ...values };
}

export const quant = (id, where, qty, more = {}) => ({ product: id, location: where, qty, lot: false, package: false, owner: false, ...more });

const RULE = { alias: "0", encoding: "any" };
export const plain = new BarcodeParser({
    nomenclature: {
        name: "Default",
        upc_ean_conv: "always",
        rules: [
            { ...RULE, id: 1, name: "Weight", type: "weight", encoding: "ean13", pattern: "21.....{NNDDD}" },
            { ...RULE, id: 2, name: "Package", type: "package", pattern: "PACK" },
            { ...RULE, id: 3, name: "Product", type: "product", pattern: ".*" },
        ],
    },
});

const AI = { encoding: "gs1-128", alias: "0" };
export const gs1 = new BarcodeParser({
    nomenclature: {
        name: "GS1",
        is_gs1_nomenclature: true,
        gs1_separator_fnc1: String.raw`(Alt029|#|\x1D)`,
        rules: [
            { ...AI, id: 1, type: "package", pattern: "(00)(\\d{18})", gs1_content_type: "identifier" },
            { ...AI, id: 2, type: "product", pattern: "(01)(\\d{14})", gs1_content_type: "identifier" },
            { ...AI, id: 3, type: "lot", pattern: "(10)([!\"%-/0-9:-?A-Z_a-z]{0,20})", gs1_content_type: "alpha" },
            { ...AI, id: 4, type: "expiration_date", pattern: "(17)(\\d{6})", gs1_content_type: "date" },
            { ...AI, id: 5, type: "lot", pattern: "(21)([!\"%-/0-9:-?A-Z_a-z]{0,20})", gs1_content_type: "alpha" },
            { ...AI, id: 6, type: "quantity", pattern: "(37)(\\d{0,8})", gs1_content_type: "measure" },
            { ...AI, id: 7, type: "quantity", pattern: "(310[0-5])(\\d{6})", gs1_content_type: "measure", gs1_decimal_usage: true, associated_uom_id: KILO },
            { ...AI, id: 8, type: "location_dest", pattern: "(410)(\\d{13})", gs1_content_type: "identifier" },
        ],
    },
});

export const receipt = (asked, more) => new Transfer(payload("receipt", asked, more));
export const delivery = (asked, more) => new Transfer(payload("delivery", asked, more));
export const move = (asked, more) => new Transfer(payload("move", asked, more));
export const count = (lines = [], settings = {}) =>
    new Count({
        document: { model: "stock.location", id: A, name: "A", open: true, planned: false, location: A },
        sig: "1",
        only: false,
        settings: { ...SETTINGS, ...settings },
        records: RECORDS,
        moves: [],
        lines,
    });

/** Scan codes one after the other; the last answer. */
export function scan(work, ...codes) {
    let result;
    for (const code of codes) {
        result = work.scan(meaning(code, work.records, work.parser || plain, work.waiting?.product));
    }
    return result;
}
/** What was scanned: ["product lot from>to package qty", ...] */
export const picked = (work) =>
    work.lines
        .filter((item) => item.picked)
        .map((item) => {
            const where = `${work.records.name("locations", item.location)}>${work.records.name("locations", item.dest)}`;
            const parts = [work.product(item.product).name, item.lot_name, where, item.result && `in ${work.records.name("packages", item.result) || item.result}`, item.qty, work.unit(item.uom)];
            return parts.filter(Boolean).join(" ");
        });
export const waiting = (work, id) => work.lines.filter((item) => !item.picked && item.product === id).reduce((sum, item) => sum + item.base, 0);

let booked = 100;
/** The server says yes to everything that waits, with what the screen thought was booked, or `other` pieces. */
export function confirm(work, other = {}) {
    booked++;
    const results = work.pending.map((op) => ({ uid: op.uid, ok: true, booked: other[op.uid] || work.now.get(op.uid) || [] }));
    return work.confirm({ results, part: { document: work.document, sig: String(booked), only: [-1], lines: [], moves: [], records: {} } });
}
export const refuse = (work, op, message = "No") =>
    work.confirm({ results: [{ uid: op.uid, ok: false, message }], part: { document: work.document, sig: "r", only: [-1], lines: [], moves: [], records: {} } });
