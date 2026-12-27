import { GS1BarcodeError } from "@barcodes_gs1_nomenclature/js/barcode_parser";
import { several } from "./many";

/** The codes on the command sheet. The ones that Community knows already keep their name. */
export const COMMANDS = {
    OBTVALI: "validate",
    OBTPACK: "pack",
    OBTUNDO: "undo",
    OBTPRIN: "print",
    OBTSLIP: "slip",
    OBTSCRA: "scrap",
    OBTSIGN: "sign",
    OBTYESS: "yes",
    OBTNOOO: "no",
    OBTCANC: "cancel",
    OBTRETU: "return",
    OBTHOME: "home",
    OCDNEXT: "next",
    OCDPREV: "previous",
    OCDDISC: "close",
};

function isoDate(date) {
    const pad = (number) => String(number).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} 12:00:00`;
}

/** One code as it is, without rules. */
function known(code, records, waiting) {
    const lots = records.lotsNamed(code);
    if (waiting && lots.some((lot) => lot.product === waiting)) {
        return { lotName: code };
    }
    const found = records.product(code);
    if (found) {
        return { product: found.product.id, uom: found.uom, unit: found.uom !== found.product.uom };
    }
    if (records.location(code)) {
        return { location: records.location(code).id };
    }
    if (records.package(code)) {
        return { package: records.package(code).id };
    }
    return lots.length ? { lotName: code } : null;
}

/** The parts of a GS1 code or an EPC address. `unknown`: codes the screen has no record of. */
function parts(elements, records) {
    const scan = { unknown: [] };
    for (const element of elements) {
        const { type, value } = element;
        const rule = element.rule || {};
        if (type === "product") {
            const found = records.product(String(value));
            if (found) {
                Object.assign(scan, { product: found.product.id, uom: found.uom, unit: found.uom !== found.product.uom });
            } else {
                scan.unknown.push(String(value));
                scan.missing = String(value);
            }
        } else if (type === "lot") {
            // (10) is a lot and (21) a serial number: which one counts depends on the product.
            scan[element.ai === "21" ? "serialName" : "lotName"] = value;
        } else if (type === "package") {
            const found = records.package(value);
            if (found) {
                scan.package = found.id;
            } else {
                scan.packageName = value;
                scan.unknown.push(value);
            }
        } else if (type === "location" || type === "location_dest") {
            const found = records.location(value);
            if (found) {
                scan[type === "location" ? "location" : "dest"] = found.id;
            } else {
                scan.unknown.push(value);
                scan.missing = value;
            }
        } else if (type === "expiration_date") {
            scan.expiry = isoDate(value);
        } else if (rule.gs1_content_type === "measure" || type === "quantity") {
            scan.qty = value;
            scan.qtyUom = rule.associated_uom_id || false;
        }
    }
    return scan;
}

/**
 * What a scanned code means, from what the screen knows:
 * {command}, or any of {product, uom, unit, lotName, serialName, qty, qtyUom, package, packageName, location, dest, expiry}.
 * With `unknown` there are codes in it that only the server can know; `missing` is a product or location
 * in a GS1 code that nobody knows, and then nothing of that code counts. A code with several in it has `many`:
 * the meaning of each, and `whole`: what it is as one code.
 *
 * @param {string} code
 * @param {Records} records
 * @param {BarcodeParser} parser of the company's nomenclature
 * @param {number} [waiting] the product that waits for its lot
 */
export function meaning(code, records, parser, waiting) {
    code = code.trim();
    if (COMMANDS[code]) {
        return { command: COMMANDS[code] };
    }
    const found = known(code, records, waiting);
    if (found) {
        return found;
    }
    const whole = one(code, records, parser, waiting);
    const { many, unknown, doubt = [] } = several(code, records, parser, waiting, (part, product) => known(part, records, product) || one(part, records, parser, product));
    if (many) {
        return { code, many, unknown, whole };
    }
    return doubt.length ? { ...whole, unknown: [...new Set([...(whole.unknown || []), ...doubt])] } : whole;
}

/** A code that is not one of a record, by the rules of the company. */
function one(code, records, parser, waiting) {
    let parsed;
    try {
        parsed = parser.parse_barcode(code);
    } catch (error) {
        // Not a GS1 code: a plain one then. A wrong check digit is told.
        return { code, unknown: [code], message: error instanceof GS1BarcodeError ? undefined : error.message };
    }
    if (Array.isArray(parsed) && parsed.length) {
        const scan = parts(parsed, records);
        if (!scan.product && !scan.unknown.includes(code)) {
            // A lone number can also be an ordinary barcode that happens to look like GS1.
            scan.unknown.push(code);
        }
        return { code, gs1: true, ...scan };
    }
    if (parsed?.type === "alias" || (parsed?.code && parsed.code !== code && parsed.type !== "error")) {
        const alias = known(parsed.code, records, waiting);
        if (alias) {
            return alias;
        }
    }
    if (parsed?.type === "weight" || (parsed?.type === "product" && parsed.value)) {
        const weighed = records.product(parsed.base_code);
        if (weighed) {
            return { product: weighed.product.id, uom: weighed.product.uom, qty: parsed.value, qtyUom: false };
        }
        return { code, unknown: [code, parsed.base_code] };
    }
    const hint = ["package", "lot", "location"].includes(parsed?.type) ? parsed.type : undefined;
    return { code, unknown: [code], hint };
}

/**
 * The meaning, with one question to the server when the screen does not know the code. `ask(codes)`
 * adds the answer to the records, and throws when there is no connection.
 */
export async function lookUp(code, records, parser, waiting, ask) {
    const scan = meaning(code, records, parser, waiting);
    if (!scan.unknown?.length) {
        return scan;
    }
    try {
        await ask(scan.unknown);
    } catch {
        return { ...scan, offline: true };
    }
    return meaning(code, records, parser, waiting);
}
