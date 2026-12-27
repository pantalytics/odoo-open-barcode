import { _t } from "@web/core/l10n/translation";

/** What is chosen or typed instead of scanned: the names the server knows too, and the setting that can forbid it. */
const SETTINGS = { product: "product", lot: "tracking", source: "source", dest: "destination" };

/** Why this cannot be entered by hand on this operation type, or nothing. */
export function refusedByHand(hand, type) {
    const name = hand.find((one) => (one === "quantity" ? type.typing === false : type[SETTINGS[one]] === "required"));
    const texts = {
        product: _t("Products cannot be entered by hand here."),
        lot: _t("Lots and serial numbers cannot be entered by hand here."),
        source: _t("Locations cannot be entered by hand here."),
        dest: _t("Locations cannot be entered by hand here."),
        quantity: _t("Quantities cannot be typed here."),
    };
    return texts[name] || "";
}

/**
 * What of a scan nobody scanned. `scan.typed`: the whole code was typed; `scan.hand`: these parts were chosen.
 * `before`: what was by hand of the product in hand. A lot that was scanned and is known says which product it is.
 */
export function enteredByHand(scan, lotName, before, isKnown) {
    const hand = new Set(scan.hand);
    scan.typed && scan.product && hand.add("product");
    scan.typed && lotName && hand.add("lot");
    if (!scan.product) {
        const says = lotName && isKnown && !hand.has("lot");
        before.filter((name) => name !== "product" || !says).forEach((name) => hand.add(name));
    }
    return [...hand];
}

const words = (text) => text.toLowerCase().split(/\s+/).filter(Boolean);
const has = (text, ...values) => words(text).every((word) => values.some((value) => (value || "").toLowerCase().includes(word)));

/** Whether a product that is not on the document can be added. */
export function takesExtra(work) {
    const { document, settings } = work;
    return !document.planned || (!document.pickings && (work.rule ? work.rule("extra", 0) : settings.type.extra) !== "refuse");
}

/** The products that the screen knows already: also without a connection. */
export function knownProducts(work, text) {
    const all = takesExtra(work);
    const fits = (product) => has(text, product.name, product.code, product.barcode, ...product.packagings.map((one) => one.barcode));
    return [...work.records.products.values()].filter((product) => (all || work.isOnDocument(product.id)) && fits(product)).slice(0, 40);
}

/** Where a location can be chosen by hand: to take from, to put in. */
export function sidesOf(work) {
    const { document, settings } = work;
    if (!settings.locations || !document.dest) {
        return [];
    }
    const sides = [
        { name: "source", label: _t("From"), parent: document.location, can: work.takesFromStock },
        { name: "dest", label: _t("To"), parent: document.dest, can: work.putsInStock },
    ];
    return sides.filter((side) => side.can && !refusedByHand([side.name], settings.type));
}

export function knownLocations(work, parent, text) {
    const fits = (place) => ["internal", "transit"].includes(place.usage) && work.records.within(place.id, parent) && has(text, place.name, place.barcode);
    return [...work.records.locations.values()].filter(fits).slice(0, 40);
}

/** Lots of a product that are in stock where it is taken; when nothing is taken, all that are known. */
export function knownLots(work, product, text) {
    const { records } = work;
    if (!work.takes?.(product)) {
        const lots = [...records.lots.values()].filter((lot) => lot.product === product && !records.serials[lot.id]);
        const wanted = work.settings.type.existing_lots ? lots : [];
        return wanted.filter((lot) => has(text, lot.name)).map((lot) => ({ ...lot, qty: false }));
    }
    const quants = (records.stock.get(product) || []).filter((quant) => quant.lot && (!work.here || records.within(quant.location, work.here)));
    return [...new Set(quants.map((quant) => quant.lot))]
        .map((id) => {
            const qty = quants.filter((quant) => quant.lot === id).reduce((total, quant) => total + quant.qty, 0);
            return { id, name: records.name("lots", id), qty: work.round(qty) };
        })
        .filter((lot) => has(text, lot.name));
}

/** The packagings of a product for the number pad: [{name, qty}]. */
export function packsOf(work, id) {
    const product = work.product(id);
    if (!product || (product.tracking === "serial" && work.isTracked(product))) {
        return [];
    }
    return (product.packs || [])
        .map((uom) => ({ id: uom, name: work.unit(uom), qty: work.round(work.records.convert(1, uom, product.uom) || 0) }))
        .filter((pack) => pack.name && pack.qty > 0);
}
