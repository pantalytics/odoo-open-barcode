import { Component } from "@odoo/owl";
import { registry } from "@web/core/registry";
import { useService } from "@web/core/utils/hooks";
import { standardWidgetProps } from "@web/views/widgets/standard_widget_props";
import { LookupDialog } from "./lookup_dialog";

/** Under the barcode of a product. What is taken goes in the form, and is saved with it. */
export class LookupButton extends Component {
    static template = "pan_product_lookup.LookupButton";
    static props = { ...standardWidgetProps };

    setup() {
        this.dialog = useService("dialog");
    }

    onClick() {
        const { record } = this.props;
        const { data } = record;
        const now = {
            fields: Object.keys(record.activeFields),
            name: data.name,
            barcode: data.barcode,
            image_1920: Boolean(data.image_1920),
            description: Boolean(data.description && String(data.description).replace(/<[^>]*>/g, "").trim()),
            categ_id: data.categ_id && data.categ_id.id,
            weight: data.weight,
            volume: data.volume,
            list_price: data.list_price,
            currency: data.currency_id && data.currency_id.id,
            uom: data.uom_id && data.uom_id.id,
        };
        const apply = (values) => record.update(values);
        this.dialog.add(LookupDialog, { now, productId: record.resId || false, apply });
    }
}

registry.category("view_widgets").add("pan_product_lookup", { component: LookupButton });
