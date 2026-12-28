import { _t } from "@web/core/l10n/translation";

/**
 * What can be taken of an answer, and what is ticked: only what the product does not have yet, and
 * never a price or a weight without packing. `now` is the product as the form shows it: empty
 * values are false, `fields` are the ones the form has.
 */
export function rowsOf(answer, now) {
    const values = answer.values || {};
    const rows = [];
    const add = (field, label, value, more = {}) => {
        const current = now[field] || false;
        if (value && now.fields.includes(field) && (more.id || value) !== current) {
            const allowed = !more.refused;
            rows.push({
                field,
                label,
                value,
                shown: more.shown || value,
                current,
                allowed,
                take: allowed && !current && !more.unsure,
                note: more.refused || more.note || "",
            });
        }
    };
    add("image_1920", _t("Image"), values.image_1920);
    add("name", _t("Name"), values.name);
    add("barcode", _t("Barcode"), answer.barcode);
    add("description", _t("Internal Notes"), values.description);
    const category = values.category;
    add("categ_id", _t("Category"), category, category && { id: category.id, shown: category.display_name });
    add("weight", _t("Weight"), values.weight, {
        shown: `${values.weight} ${values.weight_unit}`,
        unsure: values.net,
        note: values.net ? _t("without packaging") : "",
    });
    add("volume", _t("Volume"), values.volume, { shown: `${values.volume} ${values.volume_unit}` });
    const prices = values.prices || [];
    const price = prices.find((one) => one.currency_id && one.currency_id === now.currency) || prices[0];
    if (price) {
        let refused = "";
        if (!price.currency_id || price.currency_id !== now.currency) {
            refused = _t("other currency");
        } else if (now.uom && price.uom_id !== now.uom) {
            refused = _t("price is per unit");
        }
        const shown = `${price.amount.toFixed(2)} ${price.currency}`;
        add("list_price", _t("Sales Price"), price.amount, { shown, note: price.store, unsure: true, refused });
    }
    return rows;
}

/** The ticked rows, for the form. */
export function valuesOf(answer, rows) {
    const values = {};
    for (const { field, value, allowed, take } of rows) {
        if (allowed && take) {
            values[field] = value;
        }
    }
    if (answer.source && Object.keys(values).some((field) => field !== "barcode")) {
        values.pan_lookup_source = answer.source.id;
    }
    return values;
}
