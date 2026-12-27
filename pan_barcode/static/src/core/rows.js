import { isThere } from "./count";

/** The list on the screen: one row per product, and per location when goods are taken from several. */

function detail(work, line, counting) {
    const dated = line.expires ? line : work.records.lotsNamed(line.lot_name).find((lot) => lot.product === line.product);
    const parts = {
        id: line.id,
        lot: line.lot_name || "",
        expires: dated?.expires || "",
        expired: Boolean(dated?.expired),
        package: work.records.name("packages", line.package),
        owner: work.records.name("owners", line.owner),
        qty: line.picked ? line.base : 0,
        asked: line.picked ? 0 : line.base,
        picked: line.picked,
    };
    if (counting) {
        return { ...parts, user: line.user || "", expected: line.expected, asked: 0 };
    }
    const result = typeof line.result === "string" ? line.result : work.records.name("packages", line.result);
    const dest = line.dest !== work.endOf(line.product) ? work.records.name("locations", line.dest) : "";
    const picking = work.document.pickings?.find((other) => other.id === line.picking)?.name || "";
    return { ...parts, picking, result: result || (line.result ? "…" : ""), dest };
}

function addRow(rows, key, product, location) {
    if (!rows.has(key)) {
        rows.set(key, { key, product, location, done: 0, asked: 0, lines: [] });
    }
    return rows.get(key);
}

function transferRows(work) {
    const rows = new Map();
    const byLocation = (line) => work.takes(line.product) && work.settings.locations;
    // Per product in one go: asking the work for each row looks at every line again, three hundred times.
    const [demand, picked, total] = [new Map(), new Map(), new Map()];
    const count = (sums, product, qty) => sums.set(product, (sums.get(product) || 0) + qty);
    work.moves.forEach((move) => count(demand, move.product, move.demand));
    for (const line of work.lines) {
        const apart = byLocation(line);
        const row = addRow(rows, apart ? `${line.product}-${line.location}` : `${line.product}`, line.product, apart && line.location);
        row.lines.push(line);
        row.done += line.picked ? line.base : 0;
        row.asked += line.base;
        count(total, line.product, line.base);
        line.picked && count(picked, line.product, line.base);
    }
    // What is asked and has no line: nothing in stock for it, or never reserved.
    const first = new Map([...rows.values()].reverse().map((row) => [row.product, row]));
    for (const product of demand.keys()) {
        const missing = work.round(demand.get(product) - (total.get(product) || 0));
        if (missing > 0 || !total.has(product)) {
            const row = first.get(product) || addRow(rows, `${product}-`, product, false);
            row.asked += Math.max(missing, 0);
        }
    }
    for (const row of rows.values()) {
        const more = work.round((picked.get(row.product) || 0) - (demand.get(row.product) || 0));
        row.asked = work.document.planned ? work.round(row.asked) : 0;
        if (work.document.planned && more > 0) {
            row.asked = work.round(Math.max(row.asked - more, 0));
        }
    }
    return rows;
}

function countRows(work) {
    const rows = new Map();
    for (const line of work.lines.filter((other) => work.isShown(other))) {
        const row = addRow(rows, `${line.product}`, line.product, false);
        row.lines.push(line);
        row.done += line.picked ? line.base : 0;
        row.blind = row.blind || work.settings.blind || Boolean(line.seen);
        row.asked += line.expected || 0;
        row.counted = row.counted || line.picked;
    }
    return rows;
}

function status(row, work, counting) {
    if (counting) {
        if (!row.counted) {
            return "open";
        }
        if (row.lines.some((line) => isThere(line) && !line.picked)) {
            return "part";
        }
        return row.blind || row.done === row.asked ? "done" : "over";
    }
    if (!work.document.planned) {
        return "part";
    }
    if (row.done > row.asked) {
        return "over";
    }
    return row.done >= row.asked ? "done" : row.done ? "part" : "open";
}

const ORDER = { over: 1, part: 0, open: 0, done: 2 };

/**
 * The rows, those with work left first. Rows that did not change are the same objects as in `before`,
 * so a scan draws one row again and not three hundred.
 */
export function buildRows(work, before = new Map()) {
    const counting = work.document.model === "stock.location";
    const built = counting ? countRows(work) : transferRows(work);
    const texts = new Map(); // what a move says more than its product
    for (const { product, text } of work.moves) {
        text && texts.set(product, [...new Set([...(texts.get(product) || []), text])]);
    }
    const rows = [...built.values()].map((row) => {
        const product = work.product(row.product);
        const values = {
            key: row.key,
            product: row.product,
            name: product.name,
            code: product.code,
            text: (texts.get(row.product) || []).join("\n"),
            barcode: product.barcode,
            tracked: work.isTracked(product),
            unit: work.unit(product.uom),
            place: row.location || false,
            location: work.records.name("locations", row.location),
            done: work.round(row.done),
            asked: row.blind ? 0 : work.round(row.asked),
            showAsked: counting ? !row.blind : work.document.planned,
            status: status(row, work, counting),
            part: counting ? "" : work.partOf(row.product),
            details: row.lines.map((line) => detail(work, line, counting)),
        };
        const stamp = JSON.stringify(values);
        const old = before.get(row.key);
        return old?.stamp === stamp ? old : { ...values, stamp };
    });
    const parts = [...new Set(rows.map((row) => row.part))].sort((one, two) => work.parts.indexOf(one) - work.parts.indexOf(two));
    const rank = (row) => parts.indexOf(row.part);
    rows.sort((one, two) => rank(one) - rank(two) || ORDER[one.status] - ORDER[two.status] || one.location.localeCompare(two.location));
    return rows;
}
