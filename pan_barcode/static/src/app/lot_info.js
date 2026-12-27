import { Component } from "@odoo/owl";
import { _t } from "@web/core/l10n/translation";
import { useService } from "@web/core/utils/hooks";
import { FormViewDialog } from "@web/views/view_dialogs/form_view_dialog";

/** What is known of a lot: its date and its properties. */
export class LotInfo extends Component {
    static template = "pan_barcode.LotInfo";
    static props = { lot: Object, onPrint: Function, onSaved: Function };

    setup() {
        this.dialog = useService("dialog");
    }

    edit() {
        this.dialog.add(FormViewDialog, {
            resModel: "stock.lot",
            resId: this.props.lot.id,
            title: _t("Properties"),
            context: { form_view_ref: "pan_barcode.lot_properties_form" },
            canExpand: false,
            onRecordSaved: () => this.props.onSaved(),
        });
    }
}
