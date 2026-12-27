import { Component } from "@odoo/owl";

/** One product in the list. Drawn again only when its row changed. */
export class Row extends Component {
    static template = "pan_barcode.Row";
    static props = { row: Object, current: Boolean, onClick: Function };

    onClick() {
        this.props.onClick(this.props.row.product, this.props.row.place);
    }

    get details() {
        return this.props.row.details.filter(
            (line) => line.picking || line.lot || line.expires || line.result || line.dest || line.package || line.owner || line.user
        );
    }
}
