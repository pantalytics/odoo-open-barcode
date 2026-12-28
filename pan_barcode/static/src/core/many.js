/** Several barcodes in one code, apart by the character of Odoo's settings: a product and its serial numbers. */

/** The elements of a GS1 code, or none. */
function elementsOf(code, parser) {
    try {
        const parsed = parser.parse_barcode(code);
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

/**
 * Odoo prints what is in a package as GS1, also for a company that does not scan GS1: product, quantity, lot. Only
 * with the product in it: `21A` by itself can be a serial number.
 */
function ofOdoo(code, records) {
    const [, article, count, kind, name] = code.match(/^01(\d{14})(?:30(\d{8}))?(?:(10|21)(.{1,20}))?$/) || [];
    const found = article && records.product(article);
    if (!found) {
        return { unknown: article ? [article] : [] };
    }
    const scan = { product: found.product.id, uom: found.uom, unit: found.uom !== found.product.uom };
    if (count) {
        Object.assign(scan, { qty: Number(count), qtyUom: false });
    }
    if (name) {
        scan[kind === "21" ? "serialName" : "lotName"] = name;
    }
    return { scan };
}

/**
 * The codes in `code`, each with its meaning: {code, many, unknown}, or nothing when it is one code. A lot number
 * can have that character in it too, and so can a GS1 code: then it stays one, unless all of it is understood in
 * parts. `read(code, product)` gives the meaning of one; `doubt` are codes to ask the server about first.
 */
export function several(code, records, parser, waiting, read) {
    const { separator } = records;
    const codes = separator && code.includes(separator) ? code.split(separator).map((part) => part.trim()).filter(Boolean) : [];
    if (codes.length < 2) {
        return {};
    }
    const isGs1 = parser.nomenclature?.is_gs1_nomenclature;
    const unknown = new Set([code]);
    let product = waiting;
    const many = codes.map((part) => {
        let scan = read(part, product);
        const plain = scan.unknown?.length && !scan.gs1;
        const label = plain && !isGs1 && ofOdoo(part, records);
        if (label?.scan) {
            scan = { ...label.scan, gs1: true };
        }
        const name = scan.lotName || scan.serialName;
        const names = name && !records.lotsNamed(name).length ? [name] : [];
        [...(scan.unknown || []), ...(label?.unknown || []), ...names].forEach((one) => unknown.add(one));
        product = scan.product || product;
        return { ...scan, code: part, sure: Boolean(scan.gs1 || !scan.unknown) };
    });
    const whole = elementsOf(code, parser);
    const kinds = whole.map((element) => element.ai);
    const isOne = whole.length && new Set(kinds).size === kinds.length;
    if (isOne && !(many[0].product && !many[0].gs1)) {
        const ends = separator.search(parser.gs1SeparatorRegex) >= 0;
        if (ends || !many.every((part) => part.sure)) {
            return { doubt: whole.some((element) => element.type === "product") ? [] : [...unknown] };
        }
    }
    return { code, many, unknown: [...unknown] };
}
