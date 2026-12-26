/** The list on the screen: one row per product, and per location when goods are taken from several. */

function detail(work, line, counting) {
    const parts = {
        id: line.id,
        lot: line.lot_name || "",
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
    const dest = line.dest !== work.document.dest ? work.records.name("locations", line.dest) : "";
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
    const byLocation = work.takesFromStock && work.settings.locations;
    const total = new Map();
    for (const line of work.lines) {
        const row = addRow(rows, byLocation ? `${line.product}-${line.location}` : `${line.product}`, line.product, byLocation && line.location);
        row.lines.push(line);
        row.done += line.picked ? line.base : 0;
        row.asked += line.base;
        total.set(line.product, (total.get(line.product) || 0) + line.base);
    }
    // What is asked and has no line: nothing in stock for it, or never reserved.
    for (const product of new Set(work.moves.map((move) => move.product))) {
        const missing = work.round(work.demand(product) - (total.get(product) || 0));
        if (missing > 0 || !total.has(product)) {
            const own = [...rows.values()].find((row) => row.product === product);
            const row = own || addRow(rows, `${product}-`, product, false);
            row.asked += Math.max(missing, 0);
        }
    }
    for (const row of rows.values()) {
        const asked = work.demand(row.product);
        const more = work.round(work.picked(row.product) - asked);
        row.asked = work.document.planned ? work.round(row.asked) : 0;
        if (work.document.planned && more > 0) {
            row.asked = work.round(Math.max(row.asked - more, 0));
        }
    }
    return rows;
}

function countRows(work) {
    const rows = new Map();
    for (const line of work.lines) {
        const row = addRow(rows, `${line.product}`, line.product, false);
        row.lines.push(line);
        row.done += line.picked ? line.base : 0;
        row.asked += line.expected;
        row.counted = row.counted || line.picked;
    }
    return rows;
}

function status(row, work, counting) {
    if (counting) {
        if (!row.counted) {
            return "open";
        }
        if (row.lines.some((line) => line.expected && !line.picked)) {
            return "part";
        }
        return work.settings.blind || row.done === row.asked ? "done" : "over";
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
    const rows = [...built.values()].map((row) => {
        const product = work.product(row.product);
        const values = {
            key: row.key,
            product: row.product,
            name: product.name,
            code: product.code,
            barcode: product.barcode,
            tracked: work.isTracked(product),
            unit: work.unit(product.uom),
            place: row.location || false,
            location: work.records.name("locations", row.location),
            done: work.round(row.done),
            asked: work.round(row.asked),
            showAsked: counting ? !work.settings.blind : work.document.planned,
            status: status(row, work, counting),
            details: row.lines.map((line) => detail(work, line, counting)),
        };
        const stamp = JSON.stringify(values);
        const old = before.get(row.key);
        return old?.stamp === stamp ? old : { ...values, stamp };
    });
    rows.sort((one, two) => ORDER[one.status] - ORDER[two.status] || one.location.localeCompare(two.location));
    return rows;
}
